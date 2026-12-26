#!/usr/bin/env node
// Adds the panel to Rex's init.lua: loads rex-github.lua and binds a key to its
// github_panel action, then reloads the config. Rex has no plugin manager, so this
// is the install step. It never rebinds a key the config already uses, and leaves
// a config alone when it already fails `rex config check`.
//
//   node install.js            bind cmd+shift+g, or the first free fallback
//   node install.js ctrl+alt+p bind this key
//   node install.js --remove   take the panel out of init.lua again
"use strict";
// oxlint-disable no-control-regex -- matching terminal escapes and control characters is on purpose here
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REX = process.env.REX_GITHUB_REX || "rex";
const ACTION = "github_panel";
const MODULE = path.join(__dirname, "rex-github.lua");
const CANDIDATES = ["cmd+shift+g", "cmd+alt+g", "ctrl+shift+g", "cmd+shift+i", "ctrl+alt+g"];
const MARKER = "-- rex-github: the PR and issue panel";

// The config file Rex reads: REX_CONFIG when it's set, else the XDG one.
const configPath = (env = process.env) =>
  env.REX_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "rex", "init.lua");

// A Lua string literal. A path with control characters is refused, not escaped. The error
// shows them escaped; JSON leaves DEL as it is.
function luaString(text) {
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error(`can't write ${JSON.stringify(text).replaceAll("\x7f", "\\u007f")} into init.lua: it has a control character`);
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const block = (key, module = MODULE) =>
  `\n${MARKER} (https://github.com/luongnv89/rex-extensions/tree/main/github)\ndofile(${luaString(module)})\nrex.bind(${luaString(key)}, "${ACTION}")\n`;

// Whether a config already loads rex-github.lua: a statement has both a dofile and a string ending
// in the file's name, so a path put together in Lua counts and a comment doesn't.
const loadsModule = (config) => statements(config).some(({ code }) =>
  code.includes("dofile") && code.some((t) => /^["'[].*rex-github\.lua["'\]]/s.test(t)));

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

// Whether a statement is the panel's and nothing else: the marker, the dofile, a bind of its
// action, or an option (rex_github = …, rex_github.block = …). Lua needs no ";" between two
// statements on a line, so an option's value also ends where a word follows a finished one,
// or a "(" follows something that can't be called. A function outside brackets runs on past
// its first line, which is all the statement holds, so that option isn't taken either.
function isPanel({ text, code, shape }) {
  if (!code.length) return text.trimStart().startsWith(MARKER);
  if (/^dofile (?:\(\)|"")(?: ;)?$/.test(shape)) return /^["'[].*rex-github\.lua["'\]]/s.test(code.filter((t) => !/^[);]$/.test(t)).at(-1) ?? "");
  if (/^rex \. bind \(\)(?: ;)?$/.test(shape)) return code.some((t) => t.slice(1, -1) === ACTION) && !code.includes("function");
  return /^rex_github(?: \. \w+| \[\])* = /.test(shape)
    && !/\bfunction\b|; .|(?<=[\w)\]}"])(?<!\b(?:and|or|not)) (?!(?:and|or)\b)\w|(?:[}"\d]|\b(?:true|false|nil)) \(/.test(shape);
}

const namesPanel = ({ code }) => code.some((t) => t === "rex_github" || (/^["'[]/.test(t) && /rex-github\.lua|github_panel/.test(t)));

// The config without the panel's statements, wherever they are, and without the blank line
// block() puts above the marker. When what is left still names the panel, taking out the rest
// could keep it loaded or break the config: "text" is then the config as it was, and "line"
// where the first such statement starts.
function takeOut(config) {
  const out = [];
  let line = 1;
  for (const statement of statements(config)) {
    if (isPanel(statement)) {
      if (!statement.code.length && out.at(-1)?.trim() === "") out.pop();
    } else if (namesPanel(statement)) return { text: config, line };
    else out.push(statement.text);
    line += statement.text.split("\n").length - 1;
  }
  return { text: out.join("") };
}

const removeBlock = (config) => takeOut(config).text;

// The first free key: `asked` when given and free, else the first free candidate.
function pickKey(used, asked) {
  if (asked) return used.has(asked) ? null : asked;
  return CANDIDATES.find((k) => !used.has(k)) ?? null;
}

const rex = (args, opts = {}) => execFileSync(REX, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

// `rex config check FILE`: ok, or the first problem it found. A rex that can't
// run counts as a failure here: without it the panel can't run either.
function checkConfig(file) {
  try { rex(["config", "check", file]); return { ok: true }; } catch (e) {
    if (e.code === "ENOENT") return { ok: false, text: "rex isn't installed" };
    const text = `${e.stdout || ""}${e.stderr || ""}`;
    // "error FILE:2: …" names the problem; "Error: the configuration has errors" only says there is one.
    const lines = text.split(/\r?\n/);
    const line = lines.find((l) => /^\s*error\b/.test(l)) ?? lines.find((l) => /^\s*Error:/.test(l)) ?? lines.find((l) => l.trim()) ?? "";
    return { ok: false, text: line.trim() };
  }
}

// The keys the config binds, written as Rex writes them, and `keys` in that form:
// Rex reads "cmd+shift+g" as "shift+cmd+g", so the strings can't be compared as given.
// A script that registers an event handler or timer keeps running after its last
// line, so init.lua's are stubbed out: only its bindings are wanted here.
const NORMALIZE = `
rex.on = function() end
rex.every = function() end
rex.after = function() end
rex.plugin = function() end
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
  // REX_GITHUB_NO_RELOAD=1 (the tests) leaves the running server alone.
  if (process.env.REX_GITHUB_NO_RELOAD) return;
  try { rex(["config", "reload"]); } catch {}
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
    return `Rex rejected the edit to ${file}: ${rejection}. The file still has the edit, as it can't be put back as it was: ${e.message}${backup ? ` (backup: ${path.basename(backup)})` : ""}`;
  }
}

function remove(file) {
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const { text, line } = takeOut(config);
  if (line) return fail(`Not removed: can't tell where the panel's lines in ${file} start and end: see line ${line}, then take it out by hand`);
  if (text === config) return console.log(`The panel isn't in ${file}`);
  try {
    save(`${file}.bak-rex-github`, config);
    save(file, text);
  } catch (e) { return fail(`Not removed: can't write ${file}: ${e.message}`); }
  reload();
  console.log(`Took the panel out of ${file} (backup: ${path.basename(file)}.bak-rex-github)`);
}

function main(argv = process.argv.slice(2)) {
  const file = configPath();
  if (argv[0] === "--remove") return remove(file);
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (loadsModule(config)) return console.log(`The panel is already in ${file}`);

  // Rex may not load a config that already fails the check, so a key added to it
  // could do nothing. Leave it alone and say what's wrong.
  if (config) {
    const before = checkConfig(file);
    if (!before.ok) return fail(`Not installed: ${file} already has problems: ${before.text}`);
  }

  const asked = argv[0];
  let taken;
  try { taken = inspectKeys(config ? file : "", asked ? [asked] : CANDIDATES); } catch (e) {
    const why = (e.code === "ENOENT" ? "rex isn't installed" : `${e.stderr || e.message || ""}`).trim().split("\n")[0].replace(/^error -e:\d+:\s*/, "");
    return fail(`Not installed: ${/unknown key/.test(why) ? `Rex doesn't know the key ${asked}` : `can't read the keys ${file} binds: ${why}`}`);
  }
  const key = pickKey(taken, asked);
  if (!key) return fail(asked ? `${asked} is already bound in ${file}: pick another key` : `No free key: run node install.js KEY`);

  const backup = `${file}.bak-rex-github`;
  const isNew = !fs.existsSync(file);
  let text;
  // block() refuses a path that can't go into init.lua, which isn't a failed write.
  try { text = config ? config + block(key) : block(key).trimStart(); } catch (e) { return fail(`Not installed: ${e.message}`); }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (config) save(backup, config);
    save(file, text);
  } catch (e) { return fail(`Not installed: can't write ${file}: ${e.message}`); }

  // The config passed the check before the edit, so a failure now is ours: undo it.
  const after = checkConfig(file);
  if (!after.ok) {
    return fail(putBack(file, config, isNew, after.text, config && backup) ?? `Not installed: Rex rejected it: ${after.text}`);
  }
  reload();
  console.log(`PR and issue panel on ${key}: added to ${file}${config ? ` (backup: ${path.basename(backup)})` : ""}`);
}

if (require.main === module) main();
else module.exports = { configPath, luaString, block, loadsModule, removeBlock, pickKey, checkConfig, inspectKeys, main, MARKER, CANDIDATES };
