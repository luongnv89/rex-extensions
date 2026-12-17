#!/usr/bin/env node
// Adds the sidebar extension to Rex's init.lua: loads rex-sidebar.lua, which
// starts the watcher that puts each tab's machine and folder before its title, and
// binds a key to its sidebar_labels action, then reloads the config. Rex has no
// plugin manager, so this is the install step. It never rebinds a key the config
// already uses, and leaves a config alone when it already fails `rex config check`.
//
//   node install.js            bind cmd+shift+l, or the first free fallback
//   node install.js ctrl+alt+p bind this key
//   node install.js --remove   stop the watcher, put the names back, take it out of init.lua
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

// A Lua string literal. A path with control characters is refused, not escaped.
function luaString(text) {
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error(`can't write ${JSON.stringify(text)} into init.lua`);
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const block = (key, module = MODULE) =>
  `\n${MARKER} (https://github.com/luongnv89/rex-extensions/tree/main/sidebar)\ndofile(${luaString(module)})\nrex.bind(${luaString(key)}, "${ACTION}")\n`;

// Whether a config still loads the retired tabs extension, which names the same tabs.
const loadsTabs = (config) => /^\s*dofile\s*\(?\s*["'][^"'\n]*rex-tabs\.lua["']/m.test(config);

// Whether a config already loads rex-sidebar.lua.
const loadsModule = (config) => /^\s*dofile\s*\(?\s*["'][^"'\n]*rex-sidebar\.lua["']/m.test(config);

// The config without the lines block() added: the marker, the dofile and the bind.
function removeBlock(config) {
  const lines = config.split(/(?<=\n)/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith(MARKER)) {
      if (out.length && out[out.length - 1].trim() === "") out.pop();
      while (i + 1 < lines.length && /^\s*(dofile\s*\(.*rex-sidebar\.lua|rex\.bind\s*\(.*"sidebar_labels")/.test(lines[i + 1])) i++;
      continue;
    }
    out.push(lines[i]);
  }
  return out.join("");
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

function fail(message) {
  process.stdout.write(`${message}\n`);
  process.exitCode = 1;
}

// Stop the watcher and put every tab's name back. A new owner token makes the
// running watcher exit, and the restore run then works from what it recorded; the
// off file keeps a reload from starting another. The next install clears it.
// Returns what went wrong, or null.
function stopWatcher() {
  if (process.env.REX_SIDEBAR_NO_RELOAD) return null;
  const dir = stateDir();
  const owner = `r${Date.now()}${process.pid}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "off"), "");
    fs.writeFileSync(path.join(dir, "owner"), owner);
    rex(["do", WATCHER, "--all", `state=${dir}`, `owner=${owner}`, "mode=restore"], { timeout: 30000 });
    return null;
  } catch (e) {
    return `${e.stderr || e.message || ""}`.trim().split("\n")[0] || "the restore run failed";
  }
}

function remove(file) {
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!config.includes(MARKER)) return console.log(`The sidebar extension isn't in ${file}`);
  // Without the extension nothing could put the names back later, so keep it until they are.
  const problem = stopWatcher();
  if (problem) return fail(`Not removed: can't put the tabs' names back: ${problem}\nCheck that Rex is running, then run this again.`);
  fs.writeFileSync(`${file}.bak-rex-sidebar`, config);
  fs.writeFileSync(file, removeBlock(config));
  reload();
  console.log(`Took the sidebar extension out of ${file} (backup: ${path.basename(file)}.bak-rex-sidebar)`);
}

function main(argv = process.argv.slice(2)) {
  const file = configPath();
  if (argv[0] === "--remove") return remove(file);
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (loadsModule(config)) return console.log(`The sidebar extension is already in ${file}`);
  if (loadsTabs(config)) return fail(`Not installed: ${file} still loads the retired tabs extension, which names the same tabs. Remove it first: https://github.com/luongnv89/rex-extensions#retired-extensions`);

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

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = `${file}.bak-rex-sidebar`;
  if (config) fs.writeFileSync(backup, config);
  fs.writeFileSync(file, config ? config + block(key) : block(key).trimStart());

  // The config passed the check before the edit, so a failure now is ours: undo it.
  const after = checkConfig(file);
  if (!after.ok) {
    if (config) fs.writeFileSync(file, config); else fs.rmSync(file, { force: true });
    return fail(`Not installed: Rex rejected it: ${after.text}`);
  }
  // A watcher turned off before (or by --remove) would stay off: clear that.
  try { fs.rmSync(path.join(stateDir(), "off"), { force: true }); } catch {}
  reload();
  console.log(`Sidebar labels on, turned off and on with ${key}: added to ${file}${config ? ` (backup: ${path.basename(backup)})` : ""}`);
}

if (require.main === module) main();
else module.exports = { stateDir, configPath, luaString, block, loadsModule, loadsTabs, removeBlock, pickKey, checkConfig, inspectKeys, main, MARKER, CANDIDATES };
