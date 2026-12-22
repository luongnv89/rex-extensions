#!/usr/bin/env node
// Adds the sidebar extension to Rex's init.lua: loads rex-sidebar.lua, which
// starts the watcher that puts each tab's machine and folder before its title, and
// binds a key to its sidebar_labels action, then reloads the config. Rex has no
// plugin manager, so this is the install step. It never rebinds a key the config
// already uses, and leaves a config alone when it already fails `rex config check`.
//
//   node install.js            bind cmd+shift+l, or the first free fallback
//   node install.js ctrl+alt+p bind this key
//   node install.js --host devbox      label the tabs of this Rex host too (see rex hosts)
//   node install.js --no-host devbox   stop, and put that host's names back
//   node install.js --no-host devbox --force   the same, even when its names can't be put back
//   node install.js --remove   stop the watcher, put the names back, take it out of init.lua
//   node install.js --remove --force   the same, even when a host's names can't be put back, or its hosts can't be read
"use strict";
// oxlint-disable no-control-regex -- matching terminal escapes and control characters is on purpose here
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REX = process.env.REX_SIDEBAR_REX || "rex";
const ACTION = "sidebar_labels";
const MODULE = path.join(__dirname, "rex-sidebar.lua");
const CANDIDATES = ["cmd+shift+l", "cmd+alt+l", "ctrl+shift+l", "ctrl+alt+l"];
const MARKER = "-- rex-sidebar: changes to the left sidebar";
const WATCHER = path.join(__dirname, "watcher.lua");
// Where rex-sidebar.lua keeps the watcher's files. Not under XDG_STATE_HOME, which
// the Rex app's server may not see: both have to find the same folder.
const stateDir = (env = process.env) => env.REX_SIDEBAR_STATE || path.join(os.homedir(), ".local", "state", "rex-sidebar");

// The config file Rex reads: REX_CONFIG when it's set, else the XDG one.
const configPath = (env = process.env) =>
  env.REX_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "rex", "init.lua");

// A Lua string literal. A path with control characters is refused, not escaped. The error
// shows them escaped; JSON leaves DEL as it is.
function luaString(text) {
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error(`can't write ${JSON.stringify(text).replaceAll("\x7f", "\\u007f")} into init.lua: it has a control character`);
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// The line that names the hosts to label too, which rex-sidebar.lua reads.
const hostsLine = (hosts) => (hosts.length ? `rex_sidebar = { hosts = { ${hosts.map(luaString).join(", ")} } }\n` : "");

const block = (key, module = MODULE, hosts = []) =>
  `\n${MARKER} (https://github.com/luongnv89/rex-extensions/tree/main/sidebar)\n${hostsLine(hosts)}dofile(${luaString(module)})\nrex.bind(${luaString(key)}, "${ACTION}")\n`;

// Whether a config still loads the retired tabs extension, which names the same tabs.
const loadsTabs = (config) => /^\s*dofile\s*\(?\s*["'][^"'\n]*rex-tabs\.lua["']/m.test(config);

// Whether a statement loads rex-sidebar.lua: it has both a dofile and a string ending in the
// file's name, so a path put together in Lua counts and a comment doesn't.
const isLoad = ({ code }) => code.includes("dofile") && code.some((t) => /^["'[].*rex-sidebar\.lua["'\]]/s.test(t));

// Whether a config already loads rex-sidebar.lua.
const loadsModule = (config) => statements(config).some(isLoad);

// Lua's tokens, as far as cutting a config into statements needs them. "open" is a string
// that is never closed: it takes the rest of the file, as an unclosed long comment does.
// Lua also skips a first line that starts with #, and the white space after a \z in a string.
const TOKEN = /(?<comment>--\[(?<c>=*)\[[\s\S]*?\]\k<c>\]|--\[=*\[[\s\S]*|--[^\n]*|^#[^\n]*)|(?<string>\[(?<s>=*)\[[\s\S]*?\]\k<s>\]|"(?:\\(?:\r\n|z\s*(?!\s)|[^z])|[^"\\\n])*"|'(?:\\(?:\r\n|z\s*(?!\s)|[^z])|[^'\\\n])*')|(?<open>(?:["']|\[=*\[)[\s\S]*)|\n|\w+|\S/g;
// The tokens a statement can't end with, and those it can't start with: a line break there
// is inside a statement.
const UNFINISHED = /^(?:[-+*/%^.,:=<>~#]|and|or|not|in|local|function|return|if|elseif|while|until|for)$/;
const CONTINUES = /^(?:[-+*/%^.,:;=<>~([{"'].*|and|or)$/s;

// The config cut at the line breaks between statements; joined, the texts give it back.
// "code" is a text's tokens without its comments. "shape" is the same on one line, with every
// string as "" and every bracket emptied, or "" when a bracket or a string is never closed.
function statements(config) {
  const tokens = [...config.matchAll(TOKEN)];
  const out = [];
  let start = 0, depth = 0, code = [], shape = "";
  const cut = (end) => {
    out.push({ text: config.slice(start, end), code, shape: depth === 0 ? shape.trim() : "" });
    start = end; code = []; shape = "";
  };
  tokens.forEach(({ 0: token, index, groups }, i) => {
    if (groups.comment) return;
    if (token === "\n") {
      if (depth !== 0) return;
      let next = i + 1;
      while (tokens[next] && (tokens[next].groups.comment || tokens[next][0] === "\n")) next++;
      if (code.length && (UNFINISHED.test(code.at(-1)) || CONTINUES.test(tokens[next]?.[0] ?? ""))) return;
      return cut(index + 1);
    }
    code.push(token);
    const closes = /^[)\]}]$/.test(token);
    if (closes) depth--;
    if (depth === 0) shape += closes ? token : ` ${groups.string ? '""' : token}`;
    if (groups.open || /^[([{]$/.test(token)) depth++;
  });
  if (start < config.length) cut(config.length);
  return out;
}

// Whether a statement is the extension's and nothing else: the marker, the dofile, a bind of its
// action, or an option (rex_sidebar = …, rex_sidebar.hosts = …). Lua needs no ";" between two
// statements on a line, so an option's value also ends where a word follows a finished one,
// or a "(" follows something that can't be called. A function outside brackets runs on past
// its first line, which is all the statement holds, so that option isn't taken either.
function isSidebar({ text, code, shape }) {
  if (!code.length) return text.trimStart().startsWith(MARKER);
  if (/^dofile (?:\(\)|"")(?: ;)?$/.test(shape)) return /^["'[].*rex-sidebar\.lua["'\]]/s.test(code.filter((t) => !/^[);]$/.test(t)).at(-1) ?? "");
  if (/^rex \. bind \(\)(?: ;)?$/.test(shape)) return code.some((t) => t.slice(1, -1) === ACTION) && !code.includes("function");
  return /^rex_sidebar(?: \. \w+| \[\])* = /.test(shape)
    && !/\bfunction\b|; .|(?<=[\w)\]}"])(?<!\b(?:and|or|not)) (?!(?:and|or)\b)\w|(?:[}"\d]|\b(?:true|false|nil)) \(/.test(shape);
}

const namesSidebar = ({ code }) => code.some((t) => t === "rex_sidebar" || (/^["'[]/.test(t) && /rex-sidebar\.lua|sidebar_labels/.test(t)));

// The fields of a table literal, each as its tokens, or null when the tokens are anything else.
function tableFields(tokens) {
  if (tokens[0] !== "{") return null;
  const fields = [[]];
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (/^[)\]}]$/.test(token) && --depth === 0) return i === tokens.length - 1 ? fields.filter((f) => f.length) : null;
    if (depth === 1 && /^[,;]$/.test(token)) fields.push([]);
    else if (depth > 0) fields.at(-1).push(token);
    if (/^[([{]$/.test(token)) depth++;
  }
  return null;
}

// The hosts that setting a field of rex_sidebar names, or null when that can't be read: the
// field may be hosts and its value isn't a plain list of strings. An escape other than a
// quote's or a backslash's isn't read either.
function fieldHosts(key, value) {
  const name = key.join(" ").replace(/^\. /, "");
  if (!/^(?:hosts|\[ (["'])hosts\1 \])$/.test(name)) return /^(?!hosts\b)[A-Za-z_]|^\[ (?:\d+|(["'])(?!hosts\1)(?:(?!\1)[^\\])*\1) \]/.test(name) ? [] : null;
  if (value.join(" ") === "nil") return [];
  const items = tableFields(value);
  if (!items?.every((item) => item.length === 1 && /^(["'])(?:[^\\]|\\[\\"'])*\1$/.test(item[0]))) return null;
  return items.map(([item]) => item.slice(1, -1).replace(/\\(.)/g, "$1"));
}

// The hosts one of the extension's statements names, or null when they can't be read.
function statementHosts({ code }) {
  if (code[0] !== "rex_sidebar") return [];
  const tokens = code.at(-1) === ";" ? code.slice(0, -1) : code;
  const at = tokens.indexOf("=");
  const value = tokens.slice(at + 1);
  if (at > 1) return fieldHosts(tokens.slice(1, at), value);
  // rex_sidebar = rex_sidebar or { … } sets what the table says, or nothing.
  const fields = tableFields(value[0] === "rex_sidebar" && value[1] === "or" ? value.slice(2) : value);
  const hosts = fields?.filter((f) => f.includes("=")).map((f) => fieldHosts(f.slice(0, f.indexOf("=")), f.slice(f.indexOf("=") + 1)));
  return !hosts || hosts.includes(null) ? null : hosts.flat();
}

// The config without the extension's statements, wherever they are, and without the blank line
// block() puts above the marker, and the hosts those statements name. "unread" is the line of
// the first one whose hosts can't be read. When what is left still names the extension, taking
// out the rest could keep it loaded or break the config: "text" is then the config as it was,
// and "line" where the first such statement starts.
function takeOut(config) {
  const out = [], hosts = new Set();
  let line = 1, unread;
  for (const statement of statements(config)) {
    if (isSidebar(statement)) {
      if (!statement.code.length && out.at(-1)?.trim() === "") out.pop();
      const named = statementHosts(statement);
      if (named) named.forEach((h) => hosts.add(h));
      else unread ??= line;
    } else if (namesSidebar(statement)) return { text: config, line };
    else out.push(statement.text);
    line += statement.text.split("\n").length - 1;
  }
  return { text: out.join(""), hosts: [...hosts], unread };
}

const removeBlock = (config) => takeOut(config).text;

// Whether a statement is the hosts line install.js writes, on one line or several: a table with
// no other field, and no comment that writing it again would lose.
function isHostsLine(statement) {
  const { text, code } = statement;
  if (!isSidebar(statement) || code[1] !== "=" || !statementHosts(statement)) return false;
  const fields = tableFields(code.at(-1) === ";" ? code.slice(2, -1) : code.slice(2));
  return !!fields && (!fields.length || (fields.length === 1 && fields[0][0] === "hosts")) && ![...text.matchAll(TOKEN)].some((m) => m.groups.comment);
}

// Where the config sets the hosts rex-sidebar.lua reads, which it does once, at its dofile.
// "at" is the statement to write them in, "insert" the one to add them after when nothing sets
// them yet. "line" is the line of a statement that may set them in a way this can't change, or
// that has no effect: below the dofile, or in a block the dofile isn't in.
function findHosts(config) {
  const all = statements(config);
  const load = all.findLastIndex(isLoad);
  if (load < 0) return { all, hosts: [] };
  // The blocks each statement is in, outermost first.
  const open = [];
  let id = 0;
  const blocks = all.map(({ code }) => {
    const path = [...open];
    for (const token of code) {
      if (/^(?:end|until|else|elseif)$/.test(token)) open.pop();
      if (/^(?:function|do|if|repeat|else|elseif)$/.test(token)) open.push(id++);
    }
    return path;
  });
  const runsFirst = (i) => i < load && blocks[i].every((block, depth) => blocks[load][depth] === block);
  // An option that can't be the hosts, such as rex_sidebar.block = true, says nothing about them,
  // nor does code of yours below the dofile.
  const sets = all.flatMap((s, i) => {
    if (!s.code.includes("rex_sidebar")) return [];
    if (!isSidebar(s)) return i <= load ? [i] : [];
    return s.code[1] !== "=" && fieldHosts(s.code.slice(1, s.code.indexOf("=")), []) ? [] : [i];
  });
  const wrong = sets.find((i) => !isHostsLine(all[i]) || !runsFirst(i)) ?? (sets.length > 1 ? sets.at(-1) : undefined);
  if (wrong !== undefined) return { all, hosts: [], line: all.slice(0, wrong).reduce((n, s) => n + s.text.split("\n").length - 1, 1) };
  if (sets.length) return { all, hosts: statementHosts(all[sets[0]]), at: sets[0] };
  const insert = all.findIndex((s, i) => !s.code.length && isSidebar(s) && runsFirst(i));
  return { all, hosts: [], insert: insert < 0 ? undefined : insert };
}

// The hosts the config names where install.js can change them.
const configHosts = (config) => findHosts(config).hosts;

// The config with those hosts instead. Null when it has no line of ours to put them in or after.
function withHosts(config, hosts) {
  const { all, hosts: now, at, insert } = findHosts(config);
  if (JSON.stringify(hosts) === JSON.stringify(now)) return config;
  const texts = all.map((s) => s.text);
  if (at !== undefined) {
    // Without the table, a line such as rex_sidebar.block = true would be an error.
    const needed = all.some((s, i) => i !== at && s.code.includes("rex_sidebar"));
    const line = hosts.length ? hostsLine(hosts).trim() : needed ? "rex_sidebar = {}" : "";
    texts[at] = line && texts[at].replace(/\S[\s\S]*\S/, () => line);
  } else if (insert !== undefined) texts[insert] += hostsLine(hosts);
  else return null;
  return texts.join("");
}

// The first free key: `asked` when given and free, else the first free candidate.
function pickKey(used, asked) {
  if (asked) return used.has(asked) ? null : asked;
  return CANDIDATES.find((k) => !used.has(k)) ?? null;
}

const rex = (args, opts = {}) => execFileSync(REX, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

// `rex config check FILE`: ok, or the first problem it found. A rex that can't
// run counts as a failure here: without it the watcher can't run either. The check
// runs init.lua, so the watcher is told not to start from it.
function checkConfig(file) {
  try { rex(["config", "check", file], { env: { ...process.env, REX_SIDEBAR_NO_START: "1" } }); return { ok: true }; } catch (e) {
    if (e.code === "ENOENT") return { ok: false, text: "rex isn't installed" };
    const text = `${e.stdout || ""}${e.stderr || ""}`;
    // "error FILE:2: …" names the problem; "Error: the configuration has errors" only says there is one.
    const lines = text.split(/\r?\n/);
    const line = lines.find((l) => /^\s*error\b/.test(l)) ?? lines.find((l) => /^\s*Error:/.test(l)) ?? lines.find((l) => l.trim()) ?? "";
    return { ok: false, text: line.trim() };
  }
}

// The keys the config binds, written as Rex writes them, and `keys` in that form:
// Rex reads "cmd+shift+u" as "shift+cmd+u", so the strings can't be compared as given.
// A script that registers an event handler or timer keeps running after its last
// line, so init.lua's are stubbed out: only its bindings are wanted here.
const NORMALIZE = `
rex.on = function() end
rex.every = function() end
rex.after = function() end
local used = {}
if rex.args.file ~= "" then
  dofile(rex.args.file)
  for _, b in ipairs(rex.bindings()) do used[#used + 1] = b.key end
end
local keys = {}
for k in string.gmatch(rex.args.keys, "[^ ]+") do
  rex.bind(k, "${ACTION}")
  local all = rex.bindings()
  keys[k] = all[#all].key
end
return { used = used, keys = keys }`;

// The subset of `keys` that `file` already binds. The arguments go as JSON: rex do
// takes a KEY=VALUE pair holding a slash for a script path.
function inspectKeys(file, keys) {
  const out = JSON.parse(rex(["do", "-e", NORMALIZE, "--args", JSON.stringify({ file, keys: keys.join(" ") }), "--json"], { timeout: 15000 }));
  // An empty Lua table comes back as {}, not [].
  const used = new Set(Array.isArray(out?.used) ? out.used : []);
  return new Set(keys.filter((k) => used.has(out?.keys?.[k] ?? k)));
}

function reload() {
  // REX_SIDEBAR_NO_RELOAD=1 (the tests) leaves the running server alone.
  if (process.env.REX_SIDEBAR_NO_RELOAD) return;
  try { rex(["config", "reload"]); } catch {}
}

// Let the watcher start: without the off file, the reload starts one.
function startWatcher() {
  try { fs.rmSync(path.join(stateDir(), "off"), { force: true }); } catch {}
  reload();
}

// Write `file` whole or not at all: the text goes to a new file beside it, which then takes
// its place, so a write that fails partway, as on a full disk, leaves `file` as it was.
function save(file, text) {
  const isNew = !fs.existsSync(file);
  // The rename below would replace even a read-only file, so opening it says whether it can be
  // written. It also makes a file that isn't there, where a link to one points.
  const old = fs.openSync(file, "a");
  let was;
  try { was = fs.fstatSync(old); } finally { fs.closeSync(old); }
  // init.lua may be a link, as in a dotfiles repo: what it points to is replaced, not the link.
  const real = fs.realpathSync(file);
  const temp = `${real}.tmp-${process.pid}`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, text);
      // Run as root, the new file would be root's. Others may not be allowed to give it away,
      // and then it's theirs, which still beats not writing it.
      const { uid, gid } = fs.fstatSync(fd);
      if (uid !== was.uid || gid !== was.gid) try { fs.fchownSync(fd, was.uid, was.gid); } catch {}
      // After the owner, as changing that can clear bits of the mode.
      fs.fchmodSync(fd, was.mode & 0o7777);
      // On the disk before the rename, or a power cut could leave an empty file.
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temp, real);
  } catch (e) {
    // The first error is the one to report, whatever this can't delete.
    for (const left of isNew ? [temp, real] : [temp]) try { fs.unlinkSync(left); } catch {}
    // The user knows neither name.
    e.message = e.message.replace(`'${temp}'`, () => `a new file beside '${file}'`).replace(`'${real}'`, () => `'${file}'`);
    throw e;
  }
}

function fail(message) {
  process.stdout.write(`${message}\n`);
  process.exitCode = 1;
}

// What a failed rex call said, in a line.
const reason = (e) => `${e.stderr || e.message || ""}`.trim().split("\n")[0].replace(/^Error:\s*|:$/g, "") || "rex failed";

// Put `file` back as it was before an edit Rex rejected: with `config` in it, or gone when
// `isNew`. Returns what to say when that fails, as the edit is then still there, or null.
function putBack(file, config, isNew, rejection, backup) {
  try {
    if (!isNew) save(file, config);
    else {
      // What a link points to goes, not the link.
      const real = fs.realpathSync(file);
      try { fs.unlinkSync(real); } catch (e) {
        e.message = e.message.replace(`'${real}'`, () => `'${file}'`);
        throw e;
      }
    }
    return null;
  } catch (e) {
    return `Rex rejected the edit to ${file}: ${rejection}. The file still has the edit, as it can't be put back as it was: ${reason(e)}${backup ? ` (backup: ${path.basename(backup)})` : ""}`;
  }
}

// Put the tab names back on this machine's server, or on a host's, from what its
// watcher recorded. Returns what went wrong, or null.
function restoreNames(host) {
  const args = { state: stateDir(), mode: "restore", ...(host ? { host } : {}) };
  try {
    rex([...(host ? ["-S", host] : []), "do", WATCHER, "--all", "--args", JSON.stringify(args)], { timeout: 30000 });
    return null;
  } catch (e) { return `${host ? `${host}: ` : ""}${reason(e)}`; }
}

// Stop the watchers and put every tab's name back. A new owner token makes the
// running ones exit, and the restore runs then work from what they recorded; the
// off file keeps a reload from starting another, until startWatcher() or the action
// takes it away. The token goes first: when it can't be written, the old watcher still
// runs, and an off file would end it.
// Returns what went wrong, if anything.
function stopWatcher(hosts) {
  if (process.env.REX_SIDEBAR_NO_RELOAD) return [];
  const dir = stateDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "owner"), `r${Date.now()}${process.pid}`);
    fs.writeFileSync(path.join(dir, "off"), "");
  } catch (e) { return [reason(e)]; }
  return [null, ...hosts].map(restoreNames).filter(Boolean);
}

function remove(file, force) {
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const { text, line, hosts, unread } = takeOut(config);
  if (line) return fail(`Not removed: can't tell where the extension's lines in ${file} start and end: see line ${line}, then take it out by hand`);
  if (text === config) return console.log(`The sidebar extension isn't in ${file}`);
  if (unread && !force) {
    return fail(`Not removed: can't read the hosts that line ${unread} of ${file} names, so their tabs' names can't be put back\nWrite them there as a list, such as { "devbox" }, then run this again, or add --force to leave those names as they are.`);
  }
  // When the extension stays after all, so do its labels, unless they were off before.
  const wasOff = fs.existsSync(path.join(stateDir(), "off"));
  const keep = (message) => {
    if (!wasOff) startWatcher();
    return fail(message);
  };
  // Without the extension nothing could put the names back later, so keep it until they are.
  const problems = stopWatcher(hosts);
  if (unread) problems.push(`can't read the hosts that line ${unread} names`);
  if (problems.length && !force) {
    return keep(`Not removed: can't put the tabs' names back: ${problems.join("; ")}\nCheck that Rex is running there, then run this again, or add --force to leave those names as they are.`);
  }
  try {
    save(`${file}.bak-rex-sidebar`, config);
    save(file, text);
  } catch (e) { return keep(`Not removed: can't write ${file}: ${reason(e)}`); }
  // With --force, a watcher whose token couldn't be replaced still runs, and the action
  // that turns it off is gone: the off file ends it. Not before init.lua is written, as
  // keep() leaves that watcher running.
  if (problems.length && !process.env.REX_SIDEBAR_NO_RELOAD) {
    try { fs.writeFileSync(path.join(stateDir(), "off"), ""); } catch {}
  }
  reload();
  console.log(`Took the sidebar extension out of ${file} (backup: ${path.basename(file)}.bak-rex-sidebar)`);
  if (problems.length) console.log(`Some tabs keep their labels: ${problems.join("; ")}`);
}

// The hosts in `rex hosts`: label, which is what rex -S takes, to endpoints.
function knownHosts() {
  const out = JSON.parse(rex(["hosts", "--json"], { timeout: 15000 }));
  return new Map((out.hosts ?? []).map((h) => h.host ?? h).filter((h) => h.label).map((h) => [h.label, h.endpoints ?? []]));
}

// What's wrong with labelling these hosts, or null. One server can be in rex hosts
// under two labels, and two watchers on it would each rename the other's tabs.
function hostProblem(hosts, known) {
  const unknown = hosts.filter((h) => !known.has(h));
  if (unknown.length) return `No host named ${unknown.join(", ")} in rex hosts. It has: ${[...known.keys()].join(", ") || "none"}`;
  const seen = new Map();
  for (const h of new Set(hosts)) {
    for (const endpoint of known.get(h)) {
      if (seen.has(endpoint) && seen.get(endpoint) !== h) return `${h} and ${seen.get(endpoint)} are the same server (${endpoint}): label it under one name`;
      seen.set(endpoint, h);
    }
  }
  return null;
}

// Write a hosts change Rex accepts and reload, or put `config` back. Returns what to say when
// it couldn't, or null.
function writeHosts(file, config, next, backup) {
  if (next === config) return null;
  try { save(file, next); } catch (e) { return `Not changed: can't write ${file}: ${reason(e)}`; }
  const check = checkConfig(file);
  if (!check.ok) return putBack(file, config, false, check.text, backup) ?? `Not changed: Rex rejected it: ${check.text}`;
  reload();
  return null;
}

// Add and drop hosts of an installed extension. A host whose names can't be put
// back stays in init.lua, as --remove keeps the extension: that line is all that
// says its names are still to put back, so a later run, or --remove, can do it.
function changeHosts(file, config, opts) {
  const before = configHosts(config);
  const wanted = [...new Set([...before, ...opts.hosts])];
  const after = wanted.filter((h) => !opts.noHosts.includes(h));
  let next;
  // A label already in init.lua can hold a tab, which can't be written there again.
  try {
    next = withHosts(config, after);
    if (next === null) return fail(`Not changed: ${file} loads the extension without install.js's comment line. Add this before its dofile: ${hostsLine(after).trim()}`);
  } catch (e) { return fail(`Not changed: ${e.message}`); }
  const backup = `${file}.bak-rex-sidebar`;
  if (next !== config) {
    try { save(backup, config); } catch (e) { return fail(`Not changed: can't write ${file}: ${reason(e)}`); }
  }
  const refused = writeHosts(file, config, next, backup);
  if (refused) return fail(refused);
  const labelling = (hosts) => console.log(hosts.length ? `Labelling this machine's tabs and those of ${hosts.join(", ")}` : "Labelling this machine's tabs only");
  if (process.env.REX_SIDEBAR_NO_RELOAD) return labelling(after);
  // The reload has stopped the dropped hosts' watchers, so the names can go back now.
  const failed = before.filter((h) => !after.includes(h)).map((h) => [h, restoreNames(h)]).filter(([, problem]) => problem);
  const problems = failed.map(([, problem]) => problem).join("; ");
  if (failed.length && !opts.force) {
    const kept = wanted.filter((h) => after.includes(h) || failed.some(([f]) => f === h));
    let again = null;
    // It throws when a label can't be written again beside a new one.
    try { again = withHosts(config, kept); } catch {}
    // If that or Rex won't take them now, the config it was running before still has them.
    if (again === null || writeHosts(file, next, again, backup)) {
      try { save(file, config); } catch (e) {
        // It holds the new hosts, or the ones Rex refused when those couldn't be taken out.
        const now = configHosts(fs.readFileSync(file, "utf8")).join(", ") || "no hosts";
        return fail(`Not stopped for ${failed.map(([h]) => h).join(", ")}: can't put the tabs' names back: ${problems}\n${file} can't be put back as it was either: ${reason(e)}. It now names ${now} (backup: ${path.basename(backup)})`);
      }
      reload();
    }
    labelling(configHosts(fs.readFileSync(file, "utf8")));
    return fail(`Not stopped for ${failed.map(([h]) => h).join(", ")}: can't put the tabs' names back: ${problems}\nCheck that Rex is running there, then run this again, or add --force to leave those names as they are.`);
  }
  labelling(after);
  if (failed.length) console.log(`Some tabs keep their labels: ${problems}`);
}

const USAGE = `usage: node install.js [KEY] [--host LABEL]...
       node install.js --no-host LABEL [--force]
       node install.js --remove [--force]`;

function parseArgs(argv) {
  const opts = { key: undefined, hosts: [], noHosts: [], remove: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host" || a === "--no-host") {
      if (!argv[i + 1] || argv[i + 1].startsWith("-")) throw new Error(`${a} needs a host's label`);
      (a === "--host" ? opts.hosts : opts.noHosts).push(argv[++i]);
    } else if (a === "--remove") opts.remove = true;
    else if (a === "--force") opts.force = true;
    else if (a.startsWith("-")) throw new Error(`unknown option ${a}`);
    else if (opts.key === undefined) opts.key = a;
    else throw new Error(`unexpected ${a}`);
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const file = configPath();
  let opts;
  try { opts = parseArgs(argv); } catch (e) { return fail(`${e.message}\n${USAGE}`); }
  if (opts.remove) return remove(file, opts.force);
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  // Before anything is asked of Rex: a change that would have no effect isn't reported as made.
  const { line } = opts.hosts.length || opts.noHosts.length ? findHosts(config) : {};
  if (line && loadsModule(config)) return fail(`Not changed: can't change the hosts at line ${line} of ${file}\nName them all in one line above the extension's dofile, such as rex_sidebar = { hosts = { "devbox" } }, with no other option or comment in it, then run this again.`);
  if (opts.hosts.length) {
    let known;
    try { known = knownHosts(); } catch (e) { return fail(`Not installed: can't read rex hosts: ${e.code === "ENOENT" ? "rex isn't installed" : reason(e)}`); }
    const kept = configHosts(config).filter((h) => known.has(h) && !opts.noHosts.includes(h));
    const problem = hostProblem([...kept, ...opts.hosts], known);
    if (problem) return fail(problem);
  }
  if (loadsModule(config)) {
    if (opts.hosts.length || opts.noHosts.length) return changeHosts(file, config, opts);
    return console.log(`The sidebar extension is already in ${file}`);
  }
  if (opts.noHosts.length) return fail(`The sidebar extension isn't in ${file}`);
  if (loadsTabs(config)) return fail(`Not installed: ${file} still loads the retired tabs extension, which names the same tabs. Remove it first: https://github.com/luongnv89/rex-extensions#retired-extensions`);

  // Rex may not load a config that already fails the check, so a key added to it
  // could do nothing. Leave it alone and say what's wrong.
  if (config) {
    const before = checkConfig(file);
    if (!before.ok) return fail(`Not installed: ${file} already has problems: ${before.text}`);
  }

  const asked = opts.key;
  let taken;
  try { taken = inspectKeys(config ? file : "", asked ? [asked] : CANDIDATES); } catch (e) {
    const why = (e.code === "ENOENT" ? "rex isn't installed" : `${e.stderr || e.message || ""}`).trim().split("\n")[0].replace(/^error -e:\d+:\s*/, "");
    return fail(`Not installed: ${/unknown key/.test(why) ? `Rex doesn't know the key ${asked}` : `can't read the keys ${file} binds: ${why}`}`);
  }
  const key = pickKey(taken, asked);
  if (!key) return fail(asked ? `${asked} is already bound in ${file}: pick another key` : `No free key: run node install.js KEY`);

  const backup = `${file}.bak-rex-sidebar`;
  const isNew = !fs.existsSync(file);
  let text;
  // block() refuses a path or a label that can't go into init.lua, which isn't a failed write.
  try { text = config ? config + block(key, MODULE, opts.hosts) : block(key, MODULE, opts.hosts).trimStart(); } catch (e) { return fail(`Not installed: ${e.message}`); }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (config) save(backup, config);
    save(file, text);
  } catch (e) { return fail(`Not installed: can't write ${file}: ${reason(e)}`); }

  // The config passed the check before the edit, so a failure now is ours: undo it.
  const after = checkConfig(file);
  if (!after.ok) {
    return fail(putBack(file, config, isNew, after.text, config && backup) ?? `Not installed: Rex rejected it: ${after.text}`);
  }
  // A watcher turned off before (or by --remove) would stay off.
  startWatcher();
  console.log(`Sidebar labels on, turned off and on with ${key}: added to ${file}${config ? ` (backup: ${path.basename(backup)})` : ""}`);
}

if (require.main === module) main();
else module.exports = { stateDir, configPath, luaString, block, loadsModule, loadsTabs, configHosts, withHosts, parseArgs, removeBlock, pickKey, checkConfig, inspectKeys, main, MARKER, CANDIDATES };
