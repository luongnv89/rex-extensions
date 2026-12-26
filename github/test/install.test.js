"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { configPath, luaString, block, loadsModule, removeBlock, pickKey, MARKER, CANDIDATES } = require("../install.js");

const INSTALL = path.join(__dirname, "..", "install.js");
const MODULE = path.join(__dirname, "..", "rex-github.lua");

// A stand-in for rex: `config check FILE` fails on a file holding BROKEN, or
// holding github_panel when FAKE_REX_REJECT is set, after which FAKE_REX_LOCK can't be
// written; `do` answers the key query
// install.js sends, writing keys as Rex does (modifiers sorted, so "cmd+shift+g"
// and "shift+cmd+g" match); `config reload` is logged.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_REX_LOG, args.slice(0, 2).join(" ") + "\\n");
// Takes write permission from the file or folder in FAKE_REX_LOCK.
const lock = () => {
  const at = process.env.FAKE_REX_LOCK;
  if (at) fs.chmodSync(at, fs.statSync(at).isDirectory() ? 0o555 : 0o444);
};
const norm = (k) => { const p = k.split("+"); return [...p.slice(0, -1).sort(), p.at(-1)].join("+"); };
if (args[0] === "config" && args[1] === "check") {
  const text = fs.readFileSync(args[2], "utf8");
  if (text.includes("BROKEN") || (process.env.FAKE_REX_REJECT && text.includes("github_panel"))) {
    lock();
    process.stdout.write("path: " + args[2] + "\\n");
    process.stderr.write("error: " + args[2] + " at EOF: syntax error\\nError: the configuration has errors\\n");
    process.exit(1);
  }
  process.stdout.write("path: " + args[2] + "\\n");
} else if (args[0] === "do") {
  const { file, keys } = JSON.parse(args[args.indexOf("--args") + 1]);
  const used = file ? [...fs.readFileSync(file, "utf8").matchAll(/rex\\.bind\\("([^"]+)"/g)].map((m) => norm(m[1])) : [];
  const out = {};
  for (const k of keys.split(" ")) {
    if (!/^((cmd|ctrl|alt|shift)\\+)*[a-z0-9]$/.test(k)) { process.stderr.write('error -e:9: unknown key "' + k + '"\\n'); process.exit(1); }
    out[k] = norm(k);
  }
  process.stdout.write(JSON.stringify({ used: used.length ? used : {}, keys: out }));
}
`;

// A temp folder with the stand-in rex, and a run of install.js against `config`.
function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-github-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rex = path.join(dir, "rex");
  fs.writeFileSync(rex, FAKE, { mode: 0o755 });
  const file = path.join(dir, "config", "init.lua");
  const log = path.join(dir, "rex.log");
  fs.writeFileSync(log, "");
  const run = (args = [], env = {}, script = INSTALL) => spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, REX_GITHUB_REX: rex, REX_CONFIG: file, FAKE_REX_LOG: log, REX_GITHUB_NO_RELOAD: "", ...env },
  });
  const read = () => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const write = (text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  return { dir, file, run, read, write, calls };
}

// A disk that fills up while install.js writes init.lua: the first half gets there, then the
// write fails. The one text it takes whole is the config from before, so the backup works.
// The stand-in rex inherits NODE_OPTIONS, so this acts in install.js only.
const FULL_DISK = `
const fs = require("node:fs");
const write = fs.writeFileSync;
if (process.argv[1].endsWith("install.js")) fs.writeFileSync = (to, text, ...rest) => {
  const other = typeof to !== "number" && to !== process.env.REX_CONFIG;
  if (other || text === process.env.FULL_DISK_TAKES) return write(to, text, ...rest);
  write(to, text.slice(0, text.length / 2), ...rest);
  throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" });
};
`;
function fullDisk(s, config) {
  const preload = path.join(s.dir, "full-disk.js");
  fs.writeFileSync(preload, FULL_DISK);
  return { NODE_OPTIONS: `--require ${JSON.stringify(preload)}`, FULL_DISK_TAKES: config };
}

// What is in init.lua's folder.
const files = (s) => fs.readdirSync(path.dirname(s.file)).sort();

// init.lua as a relative link to a file in another folder, as in a dotfiles repo. Without a
// text, that file isn't there.
function linked(s, text) {
  const target = path.join(s.dir, "dotfiles", "init.lua");
  for (const file of [target, s.file]) fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text !== undefined) {
    fs.writeFileSync(target, text);
    fs.chmodSync(target, 0o640);
  }
  fs.symlinkSync(path.join("..", "dotfiles", "init.lua"), s.file);
  return target;
}
const isLink = (file) => fs.lstatSync(file).isSymbolicLink();
const mode = (file) => (fs.statSync(file).mode & 0o7777).toString(8);

// What the stand-in rex says of a config it rejects.
const rejected = (s) => `error: ${s.file} at EOF: syntax error`;
const NOT_AS_ROOT = { skip: process.getuid?.() === 0 && "root writes a read-only file anyway" };

test("configPath: REX_CONFIG, else XDG_CONFIG_HOME, else ~/.config", () => {
  assert.equal(configPath({ REX_CONFIG: "/x/init.lua", XDG_CONFIG_HOME: "/y" }), "/x/init.lua");
  assert.equal(configPath({ XDG_CONFIG_HOME: "/y" }), "/y/rex/init.lua");
  assert.equal(configPath({}), path.join(os.homedir(), ".config", "rex", "init.lua"));
});

test("luaString escapes quotes and backslashes and refuses control characters", () => {
  assert.equal(luaString('/a "b"\\c'), '"/a \\"b\\"\\\\c"');
  assert.throws(() => luaString("/a\nb"));
  assert.throws(() => luaString("/a\x1bb"));
});

test("block loads the module and binds the key; removeBlock takes exactly it out", () => {
  const text = block("cmd+shift+g", "/p/rex-github.lua");
  assert.ok(text.includes(MARKER));
  assert.ok(text.includes('dofile("/p/rex-github.lua")'));
  assert.ok(text.includes('rex.bind("cmd+shift+g", "github_panel")'));
  for (const config of ['rex.bind("cmd+k", "pane.split.right")\n', "-- mine\n\nlocal x = 1\n", ""]) {
    const installed = config ? config + text : text.trimStart();
    assert.ok(loadsModule(installed));
    assert.ok(!loadsModule(config));
    assert.equal(removeBlock(installed), config);
  }
  // Lines of yours around it stay.
  assert.equal(removeBlock(`a\n${text}b\n`), "a\nb\n");
  // The panel's options go with it, wherever they sit above the dofile.
  const [marker, ...rest] = text.trimStart().split("\n");
  assert.equal(removeBlock(`a\n\n${marker}\nrex_github = { block = true }\n${rest.join("\n")}b\n`), "a\nb\n");
  // On several lines too, however its braces fall; the ones in strings and comments don't count.
  for (const options of [
    "rex_github = {\n  block = true,\n}",
    "rex_github =\n{\n  block = true, -- not the end: }\n  a = { b = { 1 } },\n  c = \"}\\\"}\", d = '}',\n  --[[ }\n  } ]]\n  e = [=[ }\n ]] } ]=],\n}",
    "rex_github = { block = true, -- {\n}",
    "rex_github = mine",
  ]) assert.equal(removeBlock(`a\n\n${marker}\n${options}\n${rest.join("\n")}b = {\n}\n`), "a\nb = {\n}\n", options);
  // One that is never closed has no end to cut at: nothing goes.
  const open = `a\n\n${marker}\nrex_github = {\n  block = true,\n${rest.join("\n")}b\n`;
  assert.equal(removeBlock(open), open);
  assert.ok(loadsModule("dofile('/elsewhere/rex-github.lua')"));
  assert.ok(!loadsModule('-- dofile("/p/rex-github.lua")'));
});

test("loadsModule sees the panel however its path is written, and not in a comment or a string", () => {
  for (const config of [
    'local dir = "/p"\ndofile(dir .. "/rex-github.lua")\n',
    'dofile(os.getenv("HOME") .. "/p/rex-github.lua") -- mine\n',
    "dofile(\n  dir ..\n  '/rex-github.lua'\n)\n",
    "dofile [[/p/rex-github.lua]]\n",
    'pcall(dofile, "/p/rex-github.lua")\n',
    'if work then dofile(dir .. "/rex-github.lua") end\n',
    // \z skips the line breaks and spaces after it.
    'local s = "one \\z\n  two"\ndofile("/p/rex-github.lua")\n',
    "local s = 'it\\'s \\z\r\n\r\n\t\"café\"'\r\ndofile('/p/rex-github.lua')\r\n",
    'local s = "one\\z"\ndofile("/p/rex-github.lua")\n',
    'dofile("/p/\\z\n  rex-github.lua")\n',
    // Lua skips a first line that starts with #. Further down it's the length operator.
    "#!/Users/o'brien/bin/lua\ndofile(\"/p/rex-github.lua\")\n",
    '# say "hi\r\ndofile("/p/rex-github.lua")\r\n',
    'local n =\n#dofile("/p/rex-github.lua")\n',
  ]) assert.ok(loadsModule(config), config);
  for (const config of [
    '-- dofile(dir .. "/rex-github.lua")\n',
    'dofile("/p/other.lua") -- not "/p/rex-github.lua"\n',
    '--[[\ndofile("/p/rex-github.lua")\n]]\n',
    'notes = [[\ndofile("/p/rex-github.lua")\n]]\n',
    'dofile("/p/other.lua")\nprint("rex-github.lua")\n',
    'dofile(dir .. "/rex-github.lua.bak")\n',
    '#!/bin/lua dofile("/p/rex-github.lua")\n',
    's = "one \\z\n  dofile(\'/p/rex-github.lua\')"\n',
    // Here the backslash is escaped, so the string is never closed.
    's = "one \\\\z\ndofile(\'/p/rex-github.lua\')\n',
  ]) assert.ok(!loadsModule(config), config);
});

test("pickKey: the asked key when free, else the first free candidate", () => {
  assert.equal(pickKey(new Set(), undefined), CANDIDATES[0]);
  assert.equal(pickKey(new Set([CANDIDATES[0]]), undefined), CANDIDATES[1]);
  assert.equal(pickKey(new Set(CANDIDATES), undefined), null);
  assert.equal(pickKey(new Set(["cmd+k"]), "cmd+k"), null);
  assert.equal(pickKey(new Set(), "cmd+k"), "cmd+k");
});

test("a fresh install writes init.lua, checks it and reloads the config", (t) => {
  const s = sandbox(t);
  const r = s.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PR and issue panel on cmd\+shift\+g: added to /);
  assert.equal(s.read(), block("cmd+shift+g", MODULE).trimStart());
  assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`), "nothing to back up");
  assert.deepEqual(s.calls(), ["do -e", "config check", "config reload"]);
  // A second run changes nothing.
  const again = s.run();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already in/);
  assert.equal(s.read(), block("cmd+shift+g", MODULE).trimStart());
});

test("a config that loads the panel through a path built in Lua is left alone", (t) => {
  const s = sandbox(t);
  const mine = 'local dir = "/p"\ndofile(dir .. "/rex-github.lua")\nrex.bind("cmd+j", "github_panel")\n';
  s.write(mine);
  const r = s.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), mine);
  assert.equal(r.stdout, `The panel is already in ${s.file}\n`);
  assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`), "nothing changed, so nothing to back up");
  assert.deepEqual(s.calls(), []);
});

test("a config that only mentions the panel in a comment gets it installed", (t) => {
  const s = sandbox(t);
  for (const mine of [
    '-- dofile(dir .. "/rex-github.lua")\n',
    '--[[\ndofile("/p/rex-github.lua")\n]]\n',
  ]) {
    s.write(mine);
    const r = s.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PR and issue panel on cmd\+shift\+g: added to /);
    assert.equal(s.read(), mine + block("cmd+shift+g", MODULE));
  }
});

test("a key the config already binds, in any modifier order, is skipped for the next one", (t) => {
  const s = sandbox(t);
  const mine = 'rex.bind("shift+cmd+g", "pane.split.right")\n';
  s.write(mine);
  const r = s.run([], { REX_GITHUB_NO_RELOAD: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /on cmd\+alt\+g: added to .*\(backup: init\.lua\.bak-rex-github\)/);
  assert.equal(s.read(), mine + block("cmd+alt+g", MODULE));
  assert.equal(fs.readFileSync(`${s.file}.bak-rex-github`, "utf8"), mine);
  assert.ok(!s.calls().includes("config reload"), "REX_GITHUB_NO_RELOAD reloaded");
});

test("an asked key is used as given, and refused when it's taken or unknown", (t) => {
  const s = sandbox(t);
  const mine = 'rex.bind("cmd+k", "pane.split.right")\n';
  s.write(mine);
  let r = s.run(["cmd+k"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /cmd\+k is already bound in .*: pick another key/);
  assert.equal(s.read(), mine);
  r = s.run(["not+a+key!"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Rex doesn't know the key not\+a\+key!/);
  assert.equal(s.read(), mine);
  r = s.run(["ctrl+alt+p"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), mine + block("ctrl+alt+p", MODULE));
});

test("a config that already fails the check is left alone", (t) => {
  const s = sandbox(t);
  s.write("BROKEN\n");
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /already has problems: error: .* syntax error/);
  assert.equal(s.read(), "BROKEN\n");
  assert.deepEqual(s.calls(), ["config check"]);
});

test("when Rex rejects the edited config, it goes back as it was", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  let r = s.run([], { FAKE_REX_REJECT: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not installed: Rex rejected it: error: .* syntax error/);
  assert.equal(s.read(), "-- mine\n");
  assert.ok(!s.calls().includes("config reload"));
  // With no config before, none after.
  fs.rmSync(s.file);
  r = s.run([], { FAKE_REX_REJECT: "1" });
  assert.equal(r.status, 1);
  assert.equal(s.read(), null);
});

test("--remove takes the panel out again and keeps the rest", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run().status, 0);
  const r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Took the panel out of/);
  assert.equal(s.read(), "-- mine\n");
  assert.match(s.run(["--remove"]).stdout, /isn't in/);
});

// The lines install.js writes, in one place so each case below only says what was added to them.
const MARK = `${MARKER} (https://example.test)\n`;
const LOAD = 'dofile("/p/rex-github.lua")\n';
const BIND = 'rex.bind("cmd+shift+g", "github_panel")\n';

test("--remove takes a rex_github table on several lines out, and says so when it can't", (t) => {
  const s = sandbox(t);
  const installed = (options) => `-- mine\n${block("cmd+shift+g", MODULE).replace("\ndofile", () => `\n${options}\ndofile`)}local x = 1\n`;
  s.write(installed("rex_github = {\n  block = true,\n}"));
  let r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), "-- mine\nlocal x = 1\n");
  fs.rmSync(`${s.file}.bak-rex-github`);
  fs.writeFileSync(path.join(s.dir, "rex.log"), "");
  const broken = installed("rex_github = {\n  block = true,");
  s.write(broken);
  r = s.run(["--remove"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not removed: can't tell where the panel's lines in .* end/);
  assert.equal(s.read(), broken);
  assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`), "nothing changed, so nothing to back up");
  assert.deepEqual(s.calls(), []);
});

test("removeBlock takes the panel out whole, whatever was added around its lines", () => {
  for (const [name, config, expected] of [
    ["a blank line", `a()\n\n${MARK}\n${LOAD}\n${BIND}b()\n`, "a()\n\n\nb()\n"],
    ["a comment", `a()\n\n${MARK}-- café: "my" panel\n${LOAD}${BIND}b()\n`, "a()\n-- café: \"my\" panel\nb()\n"],
    ["a comment on several lines", `a()\n\n${MARK}--[[ mine:\n${LOAD}]]\n${LOAD}${BIND}b()\n`, `a()\n--[[ mine:\n${LOAD}]]\nb()\n`],
    ["your lines between them", `a()\n\n${MARK}local x = 1\n${LOAD}order = {\n  2, -- }\n}\n${BIND}rex.bind("cmd+k", "pane.split.right")\n`, 'a()\nlocal x = 1\norder = {\n  2, -- }\n}\nrex.bind("cmd+k", "pane.split.right")\n'],
    ["a variable of yours with a similar name", `${MARK}rex_github_notes = { 1 }\n${LOAD}${BIND}b()\n`, "rex_github_notes = { 1 }\nb()\n"],
    ["a field", `a()\n\n${MARK}rex_github.block = true\n${LOAD}${BIND}b()\n`, "a()\nb()\n"],
    ["a table, then its fields", `${MARK}rex_github = {}\nrex_github.block = true\nrex_github["a b"] = 1; -- why\n${LOAD}${BIND}b()\n`, "b()\n"],
    ["a field below the bind", `${MARK}${LOAD}${BIND}rex_github.block = true\nb()\n`, "b()\n"],
    ["a field's value on several lines", `${MARK}rex_github.sizes = {\n  1, -- }\n  "}",\n}\nrex_github.wide = one\n  -- or else\n  or two and\n  three\n${LOAD}${BIND}b()\n`, "b()\n"],
    ["options above the marker", `rex_github = { block = true }\n\n${MARK}${LOAD}${BIND}b()\n`, "b()\n"],
    ["comments and strings of yours that hold its lines", `--[[\n${MARK}${LOAD}${BIND}]]\n-- ${LOAD}notes = [==[\n${MARK}]==]\n${MARK}${LOAD}${BIND}b()\n`, `--[[\n${MARK}${LOAD}${BIND}]]\n-- ${LOAD}notes = [==[\n${MARK}]==]\nb()\n`],
    ["a call on several lines", `${MARK}dofile(\n  "/p/rex-github.lua" -- )\n)\nrex.bind(\n  "cmd+shift+g",\n  "github_panel"\n)\nb()\n`, "b()\n"],
    ["CRLF", `a()\n\n${MARK}-- mine\n\n${LOAD}${BIND}s = "x\\\ny"\n`.replace(/\n/g, "\r\n"), 'a()\r\n-- mine\r\n\r\ns = "x\\\r\ny"\r\n'],
    ["no newline at the end", `a()\n${MARK}${LOAD}\n${BIND.trimEnd()}`, "a()\n\n"],
    ["a path put together", `${MARK}\ndofile(os.getenv("HOME") .. "/x/rex-github.lua")\n${BIND}b()\n`, "\nb()\n"],
    ["a call without parentheses", `${MARK}\ndofile '/x/rex-github.lua'\n${BIND}b()\n`, "\nb()\n"],
    ["a path with Lua's own characters", `${MARK}\ndofile(${luaString("/a--b;'c\"d)/rex-github.lua")})\n${BIND}b()\n`, "\nb()\n"],
    ["no marker", `a()\n${LOAD}${BIND}b()\n`, "a()\nb()\n"],
  ]) assert.equal(removeBlock(config), expected, name);
});

test("removeBlock changes nothing when the panel shares a statement with something else", () => {
  for (const lines of [
    'if work then dofile("/p/rex-github.lua") end\n',
    'pcall(dofile, "/p/rex-github.lua")\n',
    'pcall(function()\n  dofile("/p/rex-github.lua")\nend)\n',
    'local ok =\n  dofile("/p/rex-github.lua")\n',
    'dofile("/p/rex-github.lua"); other()\n',
    'dofile("/p/rex-github.lua") other()\n',
    `${LOAD}rex_github = {}; other()\n`,
    `${LOAD}rex_github = {} other()\n`,
    `${LOAD}rex_github = {} (other or print)()\n`,
    `${LOAD}rex_github, x = {}, 1\n`,
    `${LOAD}rex_github.name = function(n)\n  return n\nend\n`,
    `${LOAD}local rex_github = {}\n`,
    `${LOAD}print(rex_github.block)\n`,
    `${LOAD}mine = {\n  rex_github = 1,\n}\n`,
    `${LOAD}rex.bind("cmd+j", function() other() rex.run("github_panel") end)\n`,
    `${LOAD}s = "never closed\n`,
    `${LOAD}s = [[never closed\n`,
  ]) {
    const config = `a()\n\n${MARK}${lines}${BIND}b()\n`;
    assert.equal(removeBlock(config), config, lines);
  }
});

test("--remove leaves nothing of the panel when lines were added to its block", (t) => {
  const s = sandbox(t);
  const [, marker, load, bind] = block("cmd+shift+g", MODULE).split("\n");
  for (const added of ["", "-- my panel", "local y = 2"]) {
    const config = `-- mine\n\n${marker}\n${added}\n${load}\n${added}\n${bind}\nlocal x = 1\n`;
    s.write(config);
    const r = s.run(["--remove"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Took the panel out of/);
    assert.equal(s.read(), `-- mine\n${added}\n${added}\nlocal x = 1\n`, added);
    assert.equal(fs.readFileSync(`${s.file}.bak-rex-github`, "utf8"), config);
    assert.match(s.run(["--remove"]).stdout, /isn't in/);
  }
});

test("--remove changes nothing and names the line when it can't take the panel out", (t) => {
  const s = sandbox(t);
  for (const [config, line] of [
    [`-- mine\n\n${MARK}if work then dofile("/p/rex-github.lua") end\n${BIND}`, 4],
    [`-- mine\n\n${MARK}${LOAD}\n${BIND.trimEnd()}; other()\n`, 6],
    [`${MARK}order = {\n  1,\n}\npcall(function()\n  dofile("/p/rex-github.lua")\nend)\n${BIND}`, 5],
    [`${MARK}${LOAD}${BIND}rex.run("github_panel")\n`.replace(/\n/g, "\r\n"), 4],
  ]) {
    s.write(config);
    const r = s.run(["--remove"]);
    assert.equal(r.status, 1, config);
    assert.equal(r.stdout, `Not removed: can't tell where the panel's lines in ${s.file} start and end: see line ${line}, then take it out by hand\n`);
    assert.equal(s.read(), config);
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`), "nothing changed, so nothing to back up");
    assert.deepEqual(s.calls(), []);
  }
});

test("--remove takes out what an earlier one left behind, and says when there's nothing", (t) => {
  const s = sandbox(t);
  s.write(`-- mine\n\n${LOAD}${BIND}`);
  const r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Took the panel out of/);
  assert.equal(s.read(), "-- mine\n\n");
  fs.rmSync(`${s.file}.bak-rex-github`);
  for (const config of ["-- mine\n", '-- dofile("/p/rex-github.lua") was here\nlocal x = 1\n']) {
    s.write(config);
    const none = s.run(["--remove"]);
    assert.equal(none.status, 0);
    assert.match(none.stdout, /The panel isn't in /);
    assert.equal(s.read(), config);
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`));
  }
});

test("a \\z string or a first line starting with # doesn't hide the panel below it", (t) => {
  for (const above of ['local s = "one \\z\n  two"\n', "#!/Users/o'brien/bin/lua\n"]) {
    const s = sandbox(t);
    const mine = `${above}${LOAD}rex.bind("cmd+j", "github_panel")\n`;
    s.write(mine);
    for (const args of [[], ["ctrl+alt+p"]]) {
      const r = s.run(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.stdout, `The panel is already in ${s.file}\n`);
      assert.equal(s.read(), mine, args.join(" "));
      assert.ok(!fs.existsSync(`${s.file}.bak-rex-github`), "nothing changed, so nothing to back up");
      assert.deepEqual(s.calls(), []);
    }
    // --remove leaves only your lines.
    s.write(`${above}\n${MARK}${LOAD}${BIND}`);
    const r = s.run(["--remove"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Took the panel out of /);
    assert.equal(s.read(), above);
  }
});

// Each way a write can fail with init.lua there: what to break, and the reason given.
const UNWRITABLE = [
  ["init.lua can't be backed up", (s) => fs.mkdirSync(`${s.file}.bak-rex-github`), (s) => `EISDIR: illegal operation on a directory, open '${s.file}.bak-rex-github'`],
  // Root writes a read-only file anyway; then there's nothing to check.
  ...(process.getuid?.() === 0 ? [] : [
    ["init.lua is read-only", (s) => fs.chmodSync(s.file, 0o444), (s) => `EACCES: permission denied, open '${s.file}'`],
  ]),
];

test("installing says why when init.lua can't be written, and leaves it as it was", (t) => {
  const mine = "-- mine\n";
  for (const [name, breakIt, why] of UNWRITABLE) {
    const s = sandbox(t);
    s.write(mine);
    breakIt(s);
    const r = s.run();
    assert.equal(r.stdout, `Not installed: can't write ${s.file}: ${why(s)}\n`, name);
    assert.equal(r.stderr, "", name);
    assert.equal(r.status, 1, name);
    assert.equal(s.read(), mine, name);
    assert.deepEqual(s.calls(), ["config check", "do -e"], name);
  }
});

test("--remove says why when init.lua can't be written, and leaves it as it was", (t) => {
  const mine = `-- mine\n\n${MARK}${LOAD}${BIND}`;
  for (const [name, breakIt, why] of UNWRITABLE) {
    const s = sandbox(t);
    s.write(mine);
    breakIt(s);
    const r = s.run(["--remove"]);
    assert.equal(r.stdout, `Not removed: can't write ${s.file}: ${why(s)}\n`, name);
    assert.equal(r.stderr, "", name);
    assert.equal(r.status, 1, name);
    assert.equal(s.read(), mine, name);
    assert.deepEqual(s.calls(), [], name);
  }
});

test("a config folder that can't be created is a reason not to install, not a crash", (t) => {
  const s = sandbox(t);
  const folder = path.dirname(s.file);
  fs.writeFileSync(folder, "a file");
  const r = s.run();
  assert.equal(r.stdout, `Not installed: can't write ${s.file}: EEXIST: file already exists, mkdir '${folder}'\n`);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 1);
  assert.equal(fs.readFileSync(folder, "utf8"), "a file");
  assert.ok(!s.calls().includes("config reload"));
});

test("installing leaves init.lua as it was when the disk fills up partway", (t) => {
  for (const mine of ["-- mine\n", `-- "café"\n${"x()\n".repeat(300)}`, "", null]) {
    const s = sandbox(t);
    if (mine === null) fs.mkdirSync(path.dirname(s.file)); else s.write(mine);
    const r = s.run([], fullDisk(s, mine ?? ""));
    assert.equal(r.stdout, `Not installed: can't write ${s.file}: ENOSPC: no space left on device, write\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    assert.equal(s.read(), mine);
    assert.deepEqual(files(s), mine === null ? [] : mine ? ["init.lua", "init.lua.bak-rex-github"] : ["init.lua"]);
    assert.ok(!s.calls().includes("config reload"));
  }
});

test("--remove leaves init.lua as it was when the disk fills up partway", (t) => {
  const s = sandbox(t);
  const mine = `-- mine\n\n${MARK}${LOAD}${BIND}`;
  s.write(mine);
  const r = s.run(["--remove"], fullDisk(s, mine));
  assert.equal(r.stdout, `Not removed: can't write ${s.file}: ENOSPC: no space left on device, write\n`);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 1);
  assert.equal(s.read(), mine);
  assert.deepEqual(files(s), ["init.lua", "init.lua.bak-rex-github"]);
});

test("a linked init.lua stays a link, and the file it points to keeps its permissions", (t) => {
  const s = sandbox(t);
  const target = linked(s, "-- mine\n");
  for (const [args, expected] of [
    [[], "-- mine\n" + block("cmd+shift+g", MODULE)],
    [["--remove"], "-- mine\n"],
  ]) {
    const r = s.run(args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(isLink(s.file), "the link was replaced");
    assert.equal(fs.readFileSync(target, "utf8"), expected);
    assert.equal(mode(target), "640");
    assert.deepEqual(fs.readdirSync(path.dirname(target)), ["init.lua"]);
  }
});

test("a link to a file that isn't there gets that file, or stays as it is when Rex rejects it", (t) => {
  const s = sandbox(t);
  const target = linked(s);
  let r = s.run([], { FAKE_REX_REJECT: "1" });
  assert.equal(r.stdout, `Not installed: Rex rejected it: ${rejected(s)}\n`);
  assert.equal(r.status, 1);
  assert.deepEqual(files(s), ["init.lua"], "the link was removed");
  assert.deepEqual(fs.readdirSync(path.dirname(target)), []);
  r = s.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(isLink(s.file), "the link was replaced");
  assert.equal(fs.readFileSync(target, "utf8"), block("cmd+shift+g", MODULE).trimStart());
});

test("installing says why when no file can be added beside the one init.lua points to", NOT_AS_ROOT, (t) => {
  const s = sandbox(t);
  const target = linked(s, "-- mine\n");
  fs.chmodSync(path.dirname(target), 0o555);
  const r = s.run();
  // Before any check: the sandbox can't be deleted otherwise.
  fs.chmodSync(path.dirname(target), 0o755);
  assert.equal(r.stdout, `Not installed: can't write ${s.file}: EACCES: permission denied, open a new file beside '${s.file}'\n`);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 1);
  assert.equal(s.read(), "-- mine\n");
});

test("an empty init.lua is put back empty when Rex rejects the edit", (t) => {
  const s = sandbox(t);
  s.write("");
  const r = s.run([], { FAKE_REX_REJECT: "1" });
  assert.equal(r.stdout, `Not installed: Rex rejected it: ${rejected(s)}\n`);
  assert.equal(r.status, 1);
  assert.equal(s.read(), "");
});

test("installing says so when Rex rejects the edit and init.lua can't be put back", NOT_AS_ROOT, (t) => {
  for (const mine of ["-- mine\n", "", null]) {
    const s = sandbox(t);
    const folder = path.dirname(s.file);
    if (mine === null) fs.mkdirSync(folder); else s.write(mine);
    const r = s.run([], { FAKE_REX_REJECT: "1", FAKE_REX_LOCK: mine === null ? folder : s.file });
    // Before any check: the sandbox can't be deleted otherwise.
    fs.chmodSync(folder, 0o755);
    const why = `EACCES: permission denied, ${mine === null ? "unlink" : "open"} '${s.file}'`;
    const backup = mine ? " (backup: init.lua.bak-rex-github)" : "";
    assert.equal(r.stdout, `Rex rejected the edit to ${s.file}: ${rejected(s)}. The file still has the edit, as it can't be put back as it was: ${why}${backup}\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    const added = block("cmd+shift+g", MODULE);
    assert.equal(s.read(), mine ? mine + added : added.trimStart());
    assert.equal(fs.existsSync(`${s.file}.bak-rex-github`), !!mine);
    assert.ok(!s.calls().includes("config reload"));
  }
});

test("a folder whose path can't go into init.lua is a reason not to install, not a crash", (t) => {
  for (const [name, shown] of [["a\tb", "a\\tb"], ["a\x7fb", "a\\u007fb"], ["a\x1b[1mb", "a\\u001b[1mb"]]) {
    const s = sandbox(t);
    s.write("-- mine\n");
    const script = path.join(s.dir, name, "install.js");
    fs.mkdirSync(path.dirname(script));
    fs.copyFileSync(INSTALL, script);
    const r = s.run([], {}, script);
    // Node follows the links in a script's path, and macOS's temp folder has one.
    assert.equal(r.stdout, `Not installed: can't write "${fs.realpathSync(s.dir)}/${shown}/rex-github.lua" into init.lua: it has a control character\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    assert.equal(s.read(), "-- mine\n");
    assert.deepEqual(files(s), ["init.lua"]);
  }
});

test("without rex, nothing is written", (t) => {
  const s = sandbox(t);
  const r = s.run([], { REX_GITHUB_REX: path.join(s.dir, "no-such-rex") });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /rex isn't installed/);
  assert.equal(s.read(), null);
});
