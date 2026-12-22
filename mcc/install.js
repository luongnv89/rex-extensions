#!/usr/bin/env node
// Adds the mcc usage panel to Rex's init.lua: loads rex-mcc.lua and binds a key to its
// mcc_usage action, then reloads the config. Rex has no plugin manager, so this
// is the install step. It never rebinds a key the config already uses, and leaves
// a config alone when it already fails `rex config check`.
//
//   node install.js            bind cmd+shift+u, or the first free fallback
//   node install.js ctrl+alt+p bind this key
//   node install.js --remove   take the panel out of init.lua again
"use strict";
// oxlint-disable no-control-regex -- matching terminal escapes and control characters is on purpose here
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REX = process.env.REX_MCC_REX || "rex";
const ACTION = "mcc_usage";
const MODULE = path.join(__dirname, "rex-mcc.lua");
const CANDIDATES = ["cmd+shift+u", "cmd+alt+u", "ctrl+shift+u", "cmd+shift+m", "ctrl+alt+u"];
const MARKER = "-- rex-mcc: the mcc usage panel";

// The config file Rex reads: REX_CONFIG when it's set, else the XDG one.
const configPath = (env = process.env) =>
  env.REX_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "rex", "init.lua");

// A Lua string literal. A path with control characters is refused, not escaped.
function luaString(text) {
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error(`can't write ${JSON.stringify(text)} into init.lua`);
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const block = (key, module = MODULE) =>
  `\n${MARKER} (https://github.com/luongnv89/rex-extensions/tree/main/mcc)\ndofile(${luaString(module)})\nrex.bind(${luaString(key)}, "${ACTION}")\n`;

// Whether a config already loads rex-mcc.lua.
const loadsModule = (config) => /^\s*dofile\s*\(?\s*["'][^"'\n]*rex-mcc\.lua["']/m.test(config);

// How many lines the assignment at the top of `text` takes: through the brace that closes
// its table, when it has one. Braces in strings and comments don't count. 0 when a brace
// is never closed.
function assignmentLines(text) {
  const tokens = /--\[(=*)\[[\s\S]*?\]\1\]|--.*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\n|\S/g;
  let lines = 1, depth = 0, value = false;
  for (const [token] of text.slice(text.indexOf("=") + 1).matchAll(tokens)) {
    if (token === "\n" && value && depth === 0) return lines;
    lines += token.split("\n").length - 1;
    if (token === "{") depth++;
    if (token === "}") depth--;
    if (token !== "\n" && !token.startsWith("--")) value = true;
  }
  return depth === 0 ? lines : 0;
}

// The config without the lines block() added: the marker, the dofile and the bind, and
// the panel's options (`rex_mcc = …`, on one line or more) when they were put between them.
// A table that is never closed has no end to cut at, so the config comes back as it was.
function removeBlock(config) {
  const lines = config.split(/(?<=\n)/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith(MARKER)) {
      if (out.length && out[out.length - 1].trim() === "") out.pop();
      while (i + 1 < lines.length) {
        if (/^\s*rex_mcc\s*=/.test(lines[i + 1])) {
          const taken = assignmentLines(lines.slice(i + 1).join(""));
          if (!taken) return config;
          i += taken;
        } else if (/^\s*(dofile\s*\(.*rex-mcc\.lua|rex\.bind\s*\(.*"mcc_usage")/.test(lines[i + 1])) i++;
        else break;
      }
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
// Rex reads "cmd+shift+u" as "shift+cmd+u", so the strings can't be compared as given.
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
  // REX_MCC_NO_RELOAD=1 (the tests) leaves the running server alone.
  if (process.env.REX_MCC_NO_RELOAD) return;
  try { rex(["config", "reload"]); } catch {}
}

function fail(message) {
  process.stdout.write(`${message}\n`);
  process.exitCode = 1;
}

function remove(file) {
  const config = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!config.includes(MARKER)) return console.log(`The panel isn't in ${file}`);
  const without = removeBlock(config);
  if (without === config) return fail(`Not removed: can't tell where the panel's lines in ${file} end: is the rex_mcc table closed?`);
  fs.writeFileSync(`${file}.bak-rex-mcc`, config);
  fs.writeFileSync(file, without);
  reload();
  console.log(`Took the panel out of ${file} (backup: ${path.basename(file)}.bak-rex-mcc)`);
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

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const backup = `${file}.bak-rex-mcc`;
  if (config) fs.writeFileSync(backup, config);
  fs.writeFileSync(file, config ? config + block(key) : block(key).trimStart());

  // The config passed the check before the edit, so a failure now is ours: undo it.
  const after = checkConfig(file);
  if (!after.ok) {
    if (config) fs.writeFileSync(file, config); else fs.rmSync(file, { force: true });
    return fail(`Not installed: Rex rejected it: ${after.text}`);
  }
  reload();
  console.log(`mcc usage panel on ${key}: added to ${file}${config ? ` (backup: ${path.basename(backup)})` : ""}`);
}

if (require.main === module) main();
else module.exports = { configPath, luaString, block, loadsModule, removeBlock, pickKey, checkConfig, inspectKeys, main, MARKER, CANDIDATES };
