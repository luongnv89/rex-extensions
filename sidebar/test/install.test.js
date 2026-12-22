"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stateDir, configHosts, withHosts, configPath, luaString, block, loadsModule, removeBlock, pickKey, MARKER, CANDIDATES } = require("../install.js");

const INSTALL = path.join(__dirname, "..", "install.js");
const MODULE = path.join(__dirname, "..", "rex-sidebar.lua");

// A stand-in for rex: `config check FILE` fails on a file holding BROKEN, or
// holding sidebar_labels when FAKE_REX_REJECT is set, or holding the text in
// FAKE_REX_REJECT_IF when that is set. After that, or after an unreachable host unless
// FAKE_REX_LOCK_LATE is set, FAKE_REX_LOCK can't be written. `do` answers the key query
// install.js sends, writing keys as Rex does (modifiers sorted, so "cmd+shift+l"
// and "shift+cmd+l" match), and does nothing for the watcher's restore run;
// `config reload` is logged, and whether the labels were off then goes to FAKE_REX_LOG.reloads.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
let args = process.argv.slice(2);
const host = args[0] === "-S" ? args[1] : "";
if (host) args = args.slice(2);
fs.appendFileSync(process.env.FAKE_REX_LOG, (host ? "-S " + host + " " : "") + args.slice(0, 2).join(" ") + "\\n");
if (args[0] === "hosts") { process.stdout.write(JSON.stringify({ home: {}, hosts: [{ host: { label: "devbox", endpoints: ["ssh://devbox"] } }, { host: { label: 'g"pu', endpoints: ["unix:gpu"] } }, { host: { label: "devbox2", endpoints: ["unix:x", "ssh://devbox"] } }] })); process.exit(0); }
if (args[1] === "check" && !process.env.REX_SIDEBAR_NO_START) { process.stderr.write("error: the check would start the watcher\\n"); process.exit(1); }
// Takes write permission from the file or folder in FAKE_REX_LOCK.
const lock = () => {
  const at = process.env.FAKE_REX_LOCK;
  if (at) fs.chmodSync(at, fs.statSync(at).isDirectory() ? 0o555 : 0o444);
};
if (args[0] === "do" && args[1].endsWith("watcher.lua")) {
  const a = JSON.parse(args[args.indexOf("--args") + 1]);
  if (a.mode !== "restore" || (a.host || "") !== host) { process.stderr.write("Error: bad restore run\\n"); process.exit(1); }
  if (process.env.FAKE_REX_DOWN === (host || "here")) { if (!process.env.FAKE_REX_LOCK_LATE) lock(); process.stderr.write("Error: no server\\n"); process.exit(1); }
  process.exit(0);
}
if (args[0] === "config" && args[1] === "reload") fs.appendFileSync(process.env.FAKE_REX_LOG + ".reloads", fs.existsSync(process.env.REX_SIDEBAR_STATE + "/off") ? "off\\n" : "on\\n");
const norm = (k) => { const p = k.split("+"); return [...p.slice(0, -1).sort(), p.at(-1)].join("+"); };
if (args[0] === "config" && args[1] === "check") {
  const text = fs.readFileSync(args[2], "utf8");
  const rejectIf = process.env.FAKE_REX_REJECT_IF;
  if (text.includes("BROKEN") || (process.env.FAKE_REX_REJECT && text.includes("sidebar_labels")) || (rejectIf && text.includes(rejectIf))) {
    lock();
    process.stdout.write("path: " + args[2] + "\\n");
    process.stderr.write("error: " + args[2] + " at EOF: syntax error\\nError: the configuration has errors\\n");
    process.exit(1);
  }
  process.stdout.write("path: " + args[2] + "\\n");
} else if (args[0] === "do" && args.includes("--args")) {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-sidebar-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rex = path.join(dir, "rex");
  fs.writeFileSync(rex, FAKE, { mode: 0o755 });
  const file = path.join(dir, "config", "init.lua");
  const log = path.join(dir, "rex.log");
  const state = path.join(dir, "state");
  fs.writeFileSync(log, "");
  const run = (args = [], env = {}, script = INSTALL) => spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, REX_SIDEBAR_REX: rex, REX_CONFIG: file, REX_SIDEBAR_STATE: state, FAKE_REX_LOG: log, REX_SIDEBAR_NO_RELOAD: "", ...env },
  });
  const read = () => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const write = (text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  const isOff = () => fs.existsSync(path.join(state, "off"));
  // For each config reload, "off" or "on": what a watcher started by it would find.
  const reloads = () => fs.existsSync(`${log}.reloads`) ? fs.readFileSync(`${log}.reloads`, "utf8").trim().split("\n") : [];
  return { dir, file, state, run, read, write, calls, isOff, reloads };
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

test("stateDir: REX_SIDEBAR_STATE, else ~/.local/state, whatever XDG_STATE_HOME says", () => {
  assert.equal(stateDir({ REX_SIDEBAR_STATE: "/x" }), "/x");
  assert.equal(stateDir({ XDG_STATE_HOME: "/y" }), stateDir({}));
  assert.equal(stateDir({}), path.join(os.homedir(), ".local", "state", "rex-sidebar"));
});

test("luaString escapes quotes and backslashes and refuses control characters", () => {
  assert.equal(luaString('/a "b"\\c'), '"/a \\"b\\"\\\\c"');
  assert.throws(() => luaString("/a\nb"));
  assert.throws(() => luaString("/a\x1bb"));
});

test("block loads the module and binds the key; removeBlock takes exactly it out", () => {
  const text = block("cmd+shift+l", "/p/rex-sidebar.lua");
  assert.ok(text.includes(MARKER));
  assert.ok(text.includes('dofile("/p/rex-sidebar.lua")'));
  assert.ok(text.includes('rex.bind("cmd+shift+l", "sidebar_labels")'));
  for (const config of ['rex.bind("cmd+k", "pane.split.right")\n', "-- mine\n\nlocal x = 1\n", ""]) {
    const installed = config ? config + text : text.trimStart();
    assert.ok(loadsModule(installed));
    assert.ok(!loadsModule(config));
    assert.equal(removeBlock(installed), config);
  }
  // Lines of yours around it stay.
  assert.equal(removeBlock(`a\n${text}b\n`), "a\nb\n");
  assert.ok(loadsModule("dofile('/elsewhere/rex-sidebar.lua')"));
  assert.ok(!loadsModule('-- dofile("/p/rex-sidebar.lua")'));
});

test("loadsModule sees the extension however its path is written, and not in a comment or a string", () => {
  for (const config of [
    'local dir = "/p"\ndofile(dir .. "/rex-sidebar.lua")\n',
    'dofile(os.getenv("HOME") .. "/p/rex-sidebar.lua") -- mine\n',
    "dofile(\n  dir ..\n  '/rex-sidebar.lua'\n)\n",
    "dofile [[/p/rex-sidebar.lua]]\n",
    'pcall(dofile, "/p/rex-sidebar.lua")\n',
    'if work then dofile(dir .. "/rex-sidebar.lua") end\n',
    // \z skips the line breaks and spaces after it.
    'local s = "one \\z\n  two"\ndofile("/p/rex-sidebar.lua")\n',
    "local s = 'it\\'s \\z\r\n\r\n\t\"café\"'\r\ndofile('/p/rex-sidebar.lua')\r\n",
    'local s = "one\\z"\ndofile("/p/rex-sidebar.lua")\n',
    'dofile("/p/\\z\n  rex-sidebar.lua")\n',
    // Lua skips a first line that starts with #. Further down it's the length operator.
    "#!/Users/o'brien/bin/lua\ndofile(\"/p/rex-sidebar.lua\")\n",
    '# say "hi\r\ndofile("/p/rex-sidebar.lua")\r\n',
    'local n =\n#dofile("/p/rex-sidebar.lua")\n',
  ]) assert.ok(loadsModule(config), config);
  for (const config of [
    '-- dofile(dir .. "/rex-sidebar.lua")\n',
    'dofile("/p/other.lua") -- not "/p/rex-sidebar.lua"\n',
    '--[[\ndofile("/p/rex-sidebar.lua")\n]]\n',
    'notes = [[\ndofile("/p/rex-sidebar.lua")\n]]\n',
    'dofile("/p/other.lua")\nprint("rex-sidebar.lua")\n',
    'dofile(dir .. "/rex-sidebar.lua.bak")\n',
    '#!/bin/lua dofile("/p/rex-sidebar.lua")\n',
    's = "one \\z\n  dofile(\'/p/rex-sidebar.lua\')"\n',
    // Here the backslash is escaped, so the string is never closed.
    's = "one \\\\z\ndofile(\'/p/rex-sidebar.lua\')\n',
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
  assert.match(r.stdout, /Sidebar labels on, turned off and on with cmd\+shift\+l: added to /);
  assert.equal(s.read(), block("cmd+shift+l", MODULE).trimStart());
  assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing to back up");
  assert.deepEqual(s.calls(), ["do -e", "config check", "config reload"]);
  // A second run changes nothing.
  const again = s.run();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already in/);
  assert.equal(s.read(), block("cmd+shift+l", MODULE).trimStart());
});

test("a key the config already binds, in any modifier order, is skipped for the next one", (t) => {
  const s = sandbox(t);
  const mine = 'rex.bind("shift+cmd+l", "pane.split.right")\n';
  s.write(mine);
  const r = s.run([], { REX_SIDEBAR_NO_RELOAD: "1" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /with cmd\+alt\+l: added to .*\(backup: init\.lua\.bak-rex-sidebar\)/);
  assert.equal(s.read(), mine + block("cmd+alt+l", MODULE));
  assert.equal(fs.readFileSync(`${s.file}.bak-rex-sidebar`, "utf8"), mine);
  assert.ok(!s.calls().includes("config reload"), "REX_SIDEBAR_NO_RELOAD reloaded");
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

test("--remove turns the watcher off, takes the lines out and keeps the rest", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run().status, 0);
  const r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Took the sidebar extension out of/);
  assert.equal(s.read(), "-- mine\n");
  assert.ok(fs.existsSync(path.join(s.state, "off")), "the watcher was not told to stop");
  assert.ok(s.calls().includes(`do ${path.join(__dirname, "..", "watcher.lua")}`), "labels were not restored");
  assert.match(s.run(["--remove"]).stdout, /isn't in/);
  // Installing again turns it back on.
  assert.equal(s.run().status, 0);
  assert.ok(!fs.existsSync(path.join(s.state, "off")), "still off after a new install");
});

test("--remove keeps the extension when the names can't be put back", (t) => {
  const s = sandbox(t);
  assert.equal(s.run().status, 0);
  const installed = s.read();
  const r = s.run(["--remove"], { FAKE_REX_DOWN: "here" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not removed: can't put the tabs' names back: .*\n.*run this again/);
  assert.equal(s.read(), installed);
  assert.equal(s.run(["--remove"]).status, 0);
  assert.equal(s.read(), "");
});

test("configHosts and withHosts read and write the hosts in init.lua", () => {
  const plain = "-- mine\n" + block("cmd+shift+l", "/p/rex-sidebar.lua") + "-- after\n";
  assert.deepEqual(configHosts(plain), []);
  const two = withHosts(plain, ["devbox", 'g"pu\\x']);
  assert.ok(two.includes('rex_sidebar = { hosts = { "devbox", "g\\"pu\\\\x" } }\ndofile('));
  assert.deepEqual(configHosts(two), ["devbox", 'g"pu\\x']);
  assert.equal(withHosts(two, []), plain);
  assert.equal(removeBlock(two), "-- mine\n-- after\n");
  assert.equal(withHosts('dofile("/p/rex-sidebar.lua")\n', ["devbox"]), null);
});

test("--host labels another Rex host's tabs, and --no-host puts them back", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  let r = s.run(["--host", "nope"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /No host named nope in rex hosts\. It has: devbox, g"pu, devbox2/);
  assert.equal(s.read(), "-- mine\n");
  r = s.run(["--host", "devbox"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), "-- mine\n" + block("cmd+shift+l", MODULE, ["devbox"]));
  // The same server under another label would get two watchers.
  r = s.run(["--host", "devbox2"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /devbox2 and devbox are the same server \(ssh:\/\/devbox\)/);
  // On an extension that's installed, it adds to the hosts and reloads.
  r = s.run(["--host", 'g"pu']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /those of devbox, g"pu/);
  assert.equal(s.read(), "-- mine\n" + block("cmd+shift+l", MODULE, ["devbox", 'g"pu']));
  assert.equal(s.calls().at(-1), "config reload");
  r = s.run(["--no-host", "devbox"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(configHosts(s.read()), ['g"pu']);
  assert.match(s.calls().at(-1), /^-S devbox do .*watcher\.lua$/, "devbox's names were not put back");
  // Rex rejects the edit: the config stays.
  const before = s.read();
  r = s.run(["--host", "devbox"], { FAKE_REX_REJECT: "1" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^Not changed: Rex rejected it: error: .* syntax error\n$/);
  assert.equal(s.read(), before);
  assert.match(s.run(["--host"]).stdout, /--host needs a host's label/);
});

test("--no-host keeps an unreachable host until its names are back, so running it again finishes", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  const installed = s.read();
  const WATCHER_RUN = /^-S devbox do .*watcher\.lua$/;
  let r = s.run(["--no-host", "devbox"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not stopped for devbox: can't put the tabs' names back: devbox: no server\n.*run this again, or add --force/);
  assert.doesNotMatch(r.stdout, /tabs only/);
  assert.equal(s.read(), installed, "devbox was dropped though its names are still changed");
  assert.equal(s.calls().at(-1), "config reload", "the watcher wasn't given devbox back");
  // Again, still unreachable: it tries again and still says so.
  let seen = s.calls().length;
  r = s.run(["--no-host", "devbox"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 1);
  assert.ok(s.calls().slice(seen).some((c) => WATCHER_RUN.test(c)), "the second run didn't try to put devbox's names back");
  assert.equal(s.read(), installed);
  // Once it's back, the same command puts its names back.
  seen = s.calls().length;
  r = s.run(["--no-host", "devbox"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /tabs only/);
  assert.ok(s.calls().slice(seen).some((c) => WATCHER_RUN.test(c)), "devbox's names were not put back");
  assert.equal(s.read(), "-- mine\n" + block("cmd+shift+l", MODULE));
});

test("a failed --no-host keeps the host and still adds a --host given with it", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  const r = s.run(["--host", 'g"pu', "--no-host", "devbox"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /those of devbox, g"pu\nNot stopped for devbox/);
  assert.deepEqual(configHosts(s.read()), ["devbox", 'g"pu']);
});

test("when Rex refuses the hosts line that keeps the host, init.lua goes back to the config Rex was running", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  const installed = s.read();
  const seen = s.calls().length;
  // Dropping devbox (leaving g"pu) passes the check; keeping devbox beside the
  // new g"pu, after its names can't be put back, is refused.
  const r = s.run(["--host", 'g"pu', "--no-host", "devbox"], { FAKE_REX_DOWN: "devbox", FAKE_REX_REJECT_IF: 'hosts = { "devbox", "g\\"pu" }' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /those of devbox\nNot stopped for devbox: can't put the tabs' names back: devbox: no server\n.*run this again, or add --force/);
  // The config from before this run, not the refused one, nor the one without devbox.
  assert.equal(s.read(), installed);
  assert.deepEqual(configHosts(s.read()), ["devbox"], "the --host given in the same run was kept");
  const after = s.calls().slice(seen);
  assert.ok(after.some((c) => /^-S devbox do .*watcher\.lua$/.test(c)), "devbox's names were not tried");
  assert.deepEqual(after.slice(-2), ["config check", "config reload"], "Rex wasn't reloaded on the config it was running");
});

test("after a failed --no-host, --remove still puts that host's names back", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  assert.equal(s.run(["--no-host", "devbox"], { FAKE_REX_DOWN: "devbox" }).status, 1);
  const seen = s.calls().length;
  const r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(s.calls().slice(seen).some((c) => /^-S devbox do .*watcher\.lua$/.test(c)), "--remove skipped devbox");
  assert.equal(s.read(), "-- mine\n");
});

test("--no-host --force drops an unreachable host and says its tabs keep their labels", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  const r = s.run(["--no-host", "devbox", "--force"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /tabs only\nSome tabs keep their labels: devbox: no server/);
  assert.equal(s.read(), "-- mine\n" + block("cmd+shift+l", MODULE));
});

test("--remove puts every host's names back, and --force leaves an unreachable one's", (t) => {
  const s = sandbox(t);
  s.write("-- mine\n");
  assert.equal(s.run(["--host", "devbox"]).status, 0);
  const installed = s.read();
  let r = s.run(["--remove"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not removed: .*devbox: no server/);
  assert.equal(s.read(), installed);
  r = s.run(["--remove", "--force"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Some tabs keep their labels: devbox: no server/);
  assert.equal(s.read(), "-- mine\n");
});

// The lines install.js writes, in one place so each case below only says what was added to them.
const MARK = `${MARKER} (https://example.test)\n`;
const LOAD = 'dofile("/p/rex-sidebar.lua")\n';
const BIND = 'rex.bind("cmd+shift+l", "sidebar_labels")\n';

test("removeBlock takes the extension out whole, whatever was added around its lines", () => {
  for (const [name, config, expected] of [
    ["a blank line", `a()\n\n${MARK}\n${LOAD}\n${BIND}b()\n`, "a()\n\n\nb()\n"],
    ["a comment", `a()\n\n${MARK}-- café: "my" options\n${LOAD}${BIND}b()\n`, "a()\n-- café: \"my\" options\nb()\n"],
    ["a field", `a()\n\n${MARK}rex_sidebar.block = true\n${LOAD}${BIND}b()\n`, "a()\nb()\n"],
    ["a table, then its fields", `${MARK}rex_sidebar = {}\nrex_sidebar.block = true\nrex_sidebar["a b"] = 1; -- why\n${LOAD}${BIND}b()\n`, "b()\n"],
    ["a field below the bind", `${MARK}${LOAD}${BIND}rex_sidebar.block = true\nb()\n`, "b()\n"],
    ["a field's value on several lines", `${MARK}rex_sidebar.sizes = {\n  1, -- }\n  "}",\n}\nrex_sidebar.wide = one\n  -- or else\n  or two and\n  three\n${LOAD}${BIND}b()\n`, "b()\n"],
    ["options above the marker", `rex_sidebar = { block = true }\n\n${MARK}${LOAD}${BIND}b()\n`, "b()\n"],
    ["your lines between them", `a()\n\n${MARK}local x = 1\n${LOAD}order = 2\n${BIND}rex.bind("cmd+k", "pane.split.right")\n`, 'a()\nlocal x = 1\norder = 2\nrex.bind("cmd+k", "pane.split.right")\n'],
    ["comments and strings of yours that name it", `--[[\n${MARK}${LOAD}${BIND}]]\nnotes = [==[\nrex_sidebar = {}\n]==]\n${MARK}${LOAD}${BIND}`, `--[[\n${MARK}${LOAD}${BIND}]]\nnotes = [==[\nrex_sidebar = {}\n]==]\n`],
    ["CRLF", `a()\n\n${MARK}-- mine\nrex_sidebar = {\n  block = true,\n}\n\n${LOAD}${BIND}s = "x\\\ny"\n`.replace(/\n/g, "\r\n"), 'a()\r\n-- mine\r\n\r\ns = "x\\\r\ny"\r\n'],
    ["no newline at the end", `a()\n${MARK}${LOAD}\n${BIND.trimEnd()}`, "a()\n\n"],
    ["a path put together", `${MARK}\ndofile(os.getenv("HOME") .. "/x/rex-sidebar.lua")\n${BIND}b()\n`, "\nb()\n"],
    ["a call without parentheses", `${MARK}\ndofile '/x/rex-sidebar.lua'\n${BIND}b()\n`, "\nb()\n"],
    ["a path with Lua's own characters", `${MARK}\ndofile(${luaString("/a--b;'c\"d)/rex-sidebar.lua")})\n${BIND}b()\n`, "\nb()\n"],
    ["no marker", `a()\n${LOAD}${BIND}b()\n`, "a()\nb()\n"],
  ]) assert.equal(removeBlock(config), expected, name);
});

test("removeBlock changes nothing when the extension shares a statement with something else", () => {
  for (const lines of [
    'if work then dofile("/p/rex-sidebar.lua") end\n',
    'pcall(dofile, "/p/rex-sidebar.lua")\n',
    'pcall(function()\n  dofile("/p/rex-sidebar.lua")\nend)\n',
    'local ok =\n  dofile("/p/rex-sidebar.lua")\n',
    'dofile("/p/rex-sidebar.lua"); other()\n',
    'dofile("/p/rex-sidebar.lua") other()\n',
    `${LOAD}rex_sidebar = {}; other()\n`,
    `${LOAD}rex_sidebar = {} other()\n`,
    `${LOAD}rex_sidebar = {} (other or print)()\n`,
    `${LOAD}rex_sidebar, x = {}, 1\n`,
    `${LOAD}rex_sidebar.name = function(n)\n  return n\nend\n`,
    `${LOAD}local rex_sidebar = {}\n`,
    `${LOAD}print(rex_sidebar.block)\n`,
    `${LOAD}mine = {\n  rex_sidebar = 1,\n}\n`,
    `${LOAD}rex.bind("cmd+j", function() other() rex.run("sidebar_labels") end)\n`,
    `${LOAD}s = "never closed\n`,
    `${LOAD}s = [[never closed\n`,
  ]) {
    const config = `a()\n\n${MARK}${lines}${BIND}b()\n`;
    assert.equal(removeBlock(config), config, lines);
  }
});

test("--remove leaves nothing of the extension when lines were added to its block", (t) => {
  const s = sandbox(t);
  const [, marker, load, bind] = block("cmd+shift+l", MODULE).split("\n");
  for (const [added, kept] of [
    ["", "\n"],
    ["-- my options", "-- my options\n"],
    ["rex_sidebar.block = true", ""],
    ["rex_sidebar = {}\nrex_sidebar.block = true", ""],
    ["local y = 2", "local y = 2\n"],
  ]) {
    const config = `-- mine\n\n${marker}\n${added}\n${load}\n${bind}\nlocal x = 1\n`;
    s.write(config);
    const r = s.run(["--remove"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Took the sidebar extension out of/);
    assert.equal(s.read(), `-- mine\n${kept}local x = 1\n`, added);
    assert.equal(fs.readFileSync(`${s.file}.bak-rex-sidebar`, "utf8"), config);
    assert.match(s.run(["--remove"]).stdout, /isn't in/);
  }
});

test("--remove changes nothing and names the line when it can't take the extension out", (t) => {
  const s = sandbox(t);
  for (const [config, line] of [
    [`-- mine\n\n${MARK}if work then dofile("/p/rex-sidebar.lua") end\n${BIND}`, 4],
    [`-- mine\n\n${MARK}${LOAD}\n${BIND.trimEnd()}; other()\n`, 6],
    [`${MARK}rex_sidebar = {\n  block = true,\n}\npcall(function()\n  dofile("/p/rex-sidebar.lua")\nend)\n${BIND}`, 5],
    [`${MARK}${LOAD}${BIND}print(rex_sidebar.block)\n`.replace(/\n/g, "\r\n"), 4],
  ]) {
    s.write(config);
    const r = s.run(["--remove"]);
    assert.equal(r.status, 1, config);
    assert.equal(r.stdout, `Not removed: can't tell where the extension's lines in ${s.file} start and end: see line ${line}, then take it out by hand\n`);
    assert.equal(s.read(), config);
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
    assert.ok(!fs.existsSync(s.state), "the watcher was told to stop");
    assert.deepEqual(s.calls(), []);
  }
});

test("--remove takes out what an earlier one left behind, and says when there's nothing", (t) => {
  const s = sandbox(t);
  s.write(`-- mine\n\n${LOAD}${BIND}`);
  const r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Took the sidebar extension out of/);
  assert.equal(s.read(), "-- mine\n\n");
  assert.match(s.calls()[0], /^do .*watcher\.lua$/, "labels were not restored");
  fs.rmSync(s.state, { recursive: true });
  const seen = s.calls().length;
  fs.rmSync(`${s.file}.bak-rex-sidebar`);
  for (const config of ["-- mine\n", '-- dofile("/p/rex-sidebar.lua") was here\nlocal x = 1\n']) {
    s.write(config);
    const none = s.run(["--remove"]);
    assert.equal(none.status, 0);
    assert.match(none.stdout, /The sidebar extension isn't in /);
    assert.equal(s.read(), config);
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`));
    assert.ok(!fs.existsSync(s.state), "the watcher was told to stop");
    assert.equal(s.calls().length, seen);
  }
});

const WATCHER_RUN = /^do .*watcher\.lua$/;
const DEVBOX_RUN = /^-S devbox do .*watcher\.lua$/;

test("--remove puts back the names on every host its lines name, wherever and however they name it", (t) => {
  const s = sandbox(t);
  const DEVBOX = "-S devbox do", GPU = '-S g"pu do';
  for (const [options, hosts] of [
    ['\nrex_sidebar = { hosts = { "devbox" } }', [DEVBOX]],
    ['-- my hosts\nrex_sidebar = { hosts = { "devbox" } }', [DEVBOX]],
    ['rex_sidebar = {\n  hosts = {\n    "devbox", -- "not this"\n    \'g"pu\',\n  },\n  other = { hosts = { "nor this" } },\n}', [DEVBOX, GPU]],
    ['rex_sidebar = { other = 1; ["hosts"] = { "g\\"pu" } };', [GPU]],
    ['rex_sidebar = {}\nrex_sidebar.hosts = { "devbox", \'g"pu\' }', [DEVBOX, GPU]],
    ['rex_sidebar = rex_sidebar or {}\nrex_sidebar["hosts"] = { "devbox" }', [DEVBOX]],
    ['rex_sidebar = { hosts = { "devbox" } }\nrex_sidebar.hosts = { "devbox", "g\\"pu" }', [DEVBOX, GPU]],
    ['rex_sidebar = rex_sidebar or {}', []],
    ['rex_sidebar = { "devbox", other = list }\nrex_sidebar.name = list\nrex_sidebar.hosts = nil', []],
  ]) {
    s.write(`-- mine\n\n${MARK}${options}\n${LOAD}${BIND}`);
    const seen = s.calls().length;
    const r = s.run(["--remove"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(s.read(), /dofile|rex\.bind|rex_sidebar/, options);
    const [here, ...rest] = s.calls().slice(seen);
    assert.match(here, WATCHER_RUN, options);
    assert.deepEqual(rest.map((c) => c.replace(/(?<= do) .*watcher\.lua$/, "")), [...hosts, "config reload"], options);
  }
});

test("--remove refuses hosts it can't read before it does anything, and --force removes them", (t) => {
  for (const options of [
    "rex_sidebar = { hosts = list }",
    'rex_sidebar = { hosts = { "devbox", other } }',
    'rex_sidebar = { hosts = { "dev\\98ox" } }',
    'rex_sidebar = { [key] = { "devbox" } }',
    "rex_sidebar = mine",
    "rex_sidebar.hosts = list",
    'rex_sidebar.hosts = { "devbox" }, other',
    'rex_sidebar.hosts[1] = "devbox"',
    'rex_sidebar[key] = { "devbox" }',
    'rex_sidebar["host" .. "s"] = { "devbox" }',
  ]) {
    const s = sandbox(t);
    const config = `-- mine\n\n${MARK}rex_sidebar = {}\n${options}\n${LOAD}${BIND}`;
    s.write(config);
    let r = s.run(["--remove"]);
    assert.equal(r.status, 1, options);
    assert.equal(r.stdout, `Not removed: can't read the hosts that line 5 of ${s.file} names, so their tabs' names can't be put back\nWrite them there as a list, such as { "devbox" }, then run this again, or add --force to leave those names as they are.\n`);
    assert.equal(s.read(), config);
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
    assert.ok(!fs.existsSync(s.state), "the watcher was told to stop");
    assert.deepEqual(s.calls(), []);
    r = s.run(["--remove", "--force"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Took the sidebar extension out of .*\nSome tabs keep their labels: can't read the hosts that line 5 names\n$/);
    assert.equal(s.read(), "-- mine\n");
    assert.match(s.calls()[0], WATCHER_RUN, "this machine's names were not put back");
  }
});

test("--remove keeps lines added to its block too when a host's names can't be put back", (t) => {
  const s = sandbox(t);
  const config = `-- mine\n\n${MARK}\n-- my hosts\nrex_sidebar = {}\nrex_sidebar.hosts = { "devbox" }\n${LOAD}\n${BIND}`;
  s.write(config);
  let r = s.run(["--remove"], { FAKE_REX_DOWN: "devbox" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Not removed: can't put the tabs' names back: devbox: no server\n/);
  assert.equal(s.read(), config);
  assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
  r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(s.calls().at(-2), DEVBOX_RUN);
  assert.equal(s.read(), "-- mine\n\n-- my hosts\n\n");
});

// The owner file of a watcher that runs with the token w1, which install.js can't replace.
function ownedByWatcher(s) {
  fs.mkdirSync(s.state, { recursive: true });
  fs.writeFileSync(path.join(s.state, "owner"), "w1", { mode: 0o444 });
}

// Each way --remove can keep the extension once it has told the watcher to stop: what to
// break, the environment that breaks it, the arguments, what it says, and for some a check of
// what else it left.
const KEPT = [
  ["a host is unreachable", () => {}, { FAKE_REX_DOWN: "devbox" }, ["--remove"], /^Not removed: can't put the tabs' names back: devbox: no server\n/],
  ["this machine's server is down", () => {}, { FAKE_REX_DOWN: "here" }, ["--remove"], /^Not removed: can't put the tabs' names back: no server\n/],
  ["the owner token can't be written", (s) => fs.mkdirSync(path.join(s.state, "owner"), { recursive: true }), {}, ["--remove"], /^Not removed: can't put the tabs' names back: EISDIR/],
  ["init.lua can't be backed up", (s) => fs.mkdirSync(`${s.file}.bak-rex-sidebar`), {}, ["--remove"], /^Not removed: can't write .*init\.lua: EISDIR/],
  ["init.lua can't be backed up, with --force", (s) => fs.mkdirSync(`${s.file}.bak-rex-sidebar`), { FAKE_REX_DOWN: "devbox" }, ["--remove", "--force"], /^Not removed: can't write .*init\.lua: EISDIR/],
  // Root writes a read-only file anyway; then there's nothing to check.
  ...(process.getuid?.() === 0 ? [] : [
    ["the owner token is read-only", ownedByWatcher, {}, ["--remove"], /^Not removed: can't put the tabs' names back: EACCES/],
    ["init.lua can't be written", (s) => fs.chmodSync(s.file, 0o444), {}, ["--remove"], /^Not removed: can't write .*init\.lua: EACCES/,
      (s) => assert.equal(fs.existsSync(`${s.file}.bak-rex-sidebar`) && fs.readFileSync(`${s.file}.bak-rex-sidebar`, "utf8"), WITH_HOST, "it failed before the backup")],
  ]),
];
const WITH_HOST = `-- mine\n\n${MARK}rex_sidebar = { hosts = { "devbox" } }\n${LOAD}${BIND}`;

test("--remove turns the labels on again when it keeps the extension", (t) => {
  for (const [name, breakIt, env, args, says, check = () => {}] of KEPT) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    breakIt(s);
    const r = s.run(args, env);
    assert.equal(r.status, 1, name);
    assert.match(r.stdout, says, name);
    assert.equal(r.stderr, "", name);
    assert.equal(s.read(), WITH_HOST, name);
    check(s);
    assert.ok(!s.isOff(), `${name}: the labels were left off`);
    // The watcher has gone, so only a reload that finds no off file starts one again.
    assert.equal(s.calls().at(-1), "config reload", name);
    assert.deepEqual(s.reloads(), ["on"], name);
  }
});

test("--remove leaves labels you had turned off that way when it keeps the extension", (t) => {
  for (const [name, breakIt, env, args, says, check = () => {}] of KEPT) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    fs.mkdirSync(s.state);
    fs.writeFileSync(path.join(s.state, "off"), "");
    breakIt(s);
    const r = s.run(args, env);
    assert.equal(r.status, 1, name);
    assert.match(r.stdout, says, name);
    assert.equal(s.read(), WITH_HOST, name);
    check(s);
    assert.ok(s.isOff(), `${name}: the labels were turned on`);
    assert.deepEqual(s.reloads(), [], name);
  }
});

// The watcher with the token w1, loaded into install.js. The real one looks at its files every
// second, which can fall between any two writes, so this looks after each one. It ends as the
// real one does, on another token or an off file, and leaves an .ended file next to the log.
const WATCHER = `const fs = require("node:fs");
const { REX_SIDEBAR_STATE: state, FAKE_REX_LOG: log } = process.env;
const write = fs.writeFileSync;
fs.writeFileSync = (...args) => {
  try { return write(...args); } finally {
    if (fs.readFileSync(state + "/owner", "utf8") !== "w1" || fs.existsSync(state + "/off")) write(log + ".ended", "");
  }
};
`;

// Has that watcher running in `s`: the environment that loads it, and whether it has ended.
function withWatcher(s) {
  ownedByWatcher(s);
  const watcher = path.join(s.dir, "watcher.js");
  fs.writeFileSync(watcher, WATCHER);
  return {
    env: { NODE_OPTIONS: `--require ${JSON.stringify(watcher)}` },
    ended: () => fs.existsSync(path.join(s.dir, "rex.log.ended")),
  };
}

test("--remove leaves the watcher running when it can't replace its owner token", { skip: process.getuid?.() === 0 && "root writes a read-only file anyway" }, (t) => {
  const s = sandbox(t);
  s.write(WITH_HOST);
  const { env, ended } = withWatcher(s);
  let r = s.run(["--remove"], env);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^Not removed: can't put the tabs' names back: EACCES/);
  // The reload can't start another one: that takes a new token too.
  assert.ok(!ended(), "the watcher saw the off file and took the labels away");
  assert.ok(!s.isOff(), "the labels were left off");
  // Once the token can be replaced, the same command ends it.
  fs.chmodSync(path.join(s.state, "owner"), 0o644);
  r = s.run(["--remove"], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(ended(), "the watcher was left running");
});

test("--remove --force ends a watcher whose owner token it can't replace, once the extension is out", { skip: process.getuid?.() === 0 && "root writes a read-only file anyway" }, (t) => {
  const s = sandbox(t);
  s.write(WITH_HOST);
  const { env, ended } = withWatcher(s);
  const backup = `${s.file}.bak-rex-sidebar`;
  fs.mkdirSync(backup);
  let r = s.run(["--remove", "--force"], env);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^Not removed: can't write .*init\.lua: EISDIR/);
  assert.equal(s.read(), WITH_HOST);
  assert.ok(!ended(), "the watcher ended, though the extension stays");
  assert.ok(!s.isOff(), "the labels were left off");
  // With the extension out, nothing else could turn the labels off.
  fs.rmdirSync(backup);
  r = s.run(["--remove", "--force"], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), "-- mine\n");
  assert.match(r.stdout, /\nSome tabs keep their labels: EACCES/);
  assert.ok(s.isOff(), "the watcher was left running");
  assert.ok(ended(), "the watcher didn't see the off file");
  assert.equal(s.reloads().at(-1), "off", "the off file came after the reload");
});

test("a --remove that works stops the labels, with or without --force", (t) => {
  for (const [args, env] of [[["--remove"], {}], [["--remove", "--force"], {}], [["--remove", "--force"], { FAKE_REX_DOWN: "devbox" }]]) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    const r = s.run(args, env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.read(), "-- mine\n");
    assert.ok(s.isOff(), "the labels were left on");
    assert.deepEqual(s.reloads(), ["off"], "the reload could start a watcher");
  }
});

test("--host and --no-host change the hosts line wherever it is among the extension's lines", (t) => {
  const s = sandbox(t);
  const line = (...hosts) => `rex_sidebar = { hosts = { ${hosts.map(luaString).join(", ")} } }\n`;
  // Each: what is between the marker and the dofile, then with g"pu too, then without devbox.
  for (const [name, before, added, dropped] of [
    ["a blank line", `\n${line("devbox")}`, `\n${line("devbox", 'g"pu')}`, "\n"],
    ["a comment", `-- mine\n${line("devbox")}\n`, `-- mine\n${line("devbox", 'g"pu')}\n`, "-- mine\n\n"],
    ["your own line", `local x = 1\n${line("devbox")}`, `local x = 1\n${line("devbox", 'g"pu')}`, "local x = 1\n"],
    ["several lines", `\nrex_sidebar = {\n  hosts = {\n    "devbox",\n  },\n}\n`, `\n${line("devbox", 'g"pu')}`, "\n"],
    ["an option after it", `${line("devbox")}rex_sidebar.block = true\n`, `${line("devbox", 'g"pu')}rex_sidebar.block = true\n`, "rex_sidebar = {}\nrex_sidebar.block = true\n"],
  ]) {
    const config = (options) => `-- mine\n\n${MARK}${options}${LOAD}${BIND}`;
    s.write(config(before));
    let r = s.run(["--host", 'g"pu']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /those of devbox, g"pu\n/, name);
    assert.equal(s.read(), config(added), name);
    s.write(config(before));
    r = s.run(["--no-host", "devbox"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /tabs only\n/, name);
    assert.equal(s.read(), config(dropped), name);
    assert.match(s.calls().at(-1), DEVBOX_RUN, "devbox's names were not put back");
  }
  // CRLF, indentation and a block around all of it stay as they are.
  const inBlock = (hosts) => `if work then\n  ${MARK}\n  ${hosts}  ${LOAD}  ${BIND}end\n`.replace(/\n/g, "\r\n");
  assert.equal(withHosts(inBlock(line("devbox")), ["a$&"]), inBlock(line("a$&")));
  // With no hosts yet, they go under the marker, and an empty table is filled in.
  assert.equal(withHosts(`${MARK}\n${LOAD}${BIND}`, ["devbox"]), `${MARK}${line("devbox")}\n${LOAD}${BIND}`);
  assert.equal(withHosts(`${MARK}\nrex_sidebar = {}\n${LOAD}${BIND}`, ["devbox"]), `${MARK}\n${line("devbox")}${LOAD}${BIND}`);
});

test("--host and --no-host change nothing and name the line when the hosts are set another way", (t) => {
  const s = sandbox(t);
  const HOSTS = 'rex_sidebar = { hosts = { "devbox" } }\n';
  for (const [lines, line] of [
    [`rex_sidebar = { hosts = { "devbox" }, block = true }\n${LOAD}`, 4],
    [`rex_sidebar = { block = true }\n${LOAD}`, 4],
    [`\nrex_sidebar = { hosts = { "devbox" } } -- mine\n${LOAD}`, 5],
    [`rex_sidebar = {}\nrex_sidebar.hosts = { "devbox" }\n${LOAD}`, 5],
    [`rex_sidebar = {}\nrex_sidebar.hosts = nil\n${LOAD}`, 5],
    [`${HOSTS}-- again\n${HOSTS}${LOAD}`, 6],
    [`rex_sidebar = { hosts = list }\n${LOAD}`, 4],
    [`rex_sidebar = rex_sidebar or {}\n${LOAD}`, 4],
    [`${HOSTS}table.insert(rex_sidebar.hosts, "x")\n${LOAD}`, 5],
    [`if work then\n  ${HOSTS}end\n${LOAD}`, 5],
    [`if work then\n  x()\nelse\n  ${HOSTS}end\n${LOAD}`, 7],
    [`${LOAD}${HOSTS}`, 5],
  ]) {
    const config = `-- mine\n\n${MARK}${lines}${BIND}`;
    s.write(config);
    for (const args of [["--host", 'g"pu'], ["--no-host", "devbox"], ["--no-host", "devbox", "--force"]]) {
      const r = s.run(args);
      assert.equal(r.status, 1, config);
      assert.match(r.stdout, /^Not changed: can't change the hosts at line \d+ of .*\nName them all in one line above the extension's dofile/);
      assert.ok(r.stdout.includes(`at line ${line} of ${s.file}\n`), r.stdout + config);
      assert.equal(s.read(), config);
      assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
      assert.deepEqual(s.calls(), []);
    }
  }
});

// The extension loaded through a path built in Lua, with a key of the user's own.
const BUILT = 'local dir = "/p"\ndofile(dir .. "/rex-sidebar.lua")\nrex.bind("cmd+j", "sidebar_labels")\n';

test("a config that loads the extension through a path built in Lua isn't given it again", (t) => {
  const s = sandbox(t);
  s.write(BUILT);
  for (const [args, status, says] of [
    [[], 0, /^The sidebar extension is already in /],
    [["ctrl+alt+p"], 0, /^The sidebar extension is already in /],
    [["--host", "devbox"], 1, /^Not changed: .* loads the extension without install\.js's comment line\. Add this before its dofile: rex_sidebar = \{ hosts = \{ "devbox" \} \}\n$/],
    [["--no-host", "devbox"], 0, /^Labelling this machine's tabs only\n$/],
  ]) {
    const r = s.run(args);
    assert.equal(r.status, status, r.stdout + r.stderr);
    assert.match(r.stdout, says);
    assert.equal(s.read(), BUILT, args.join(" "));
    assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
  }
});

test("--host and --no-host change the hosts above a dofile whose path is built in Lua", (t) => {
  const s = sandbox(t);
  const config = (hosts) => `local dir = "/p"\n${MARK}${hosts}dofile(dir .. "/rex-sidebar.lua")\n${BIND}`;
  s.write(config(""));
  let r = s.run(["--host", "devbox"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), config('rex_sidebar = { hosts = { "devbox" } }\n'));
  r = s.run(["--no-host", "devbox"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.read(), config(""));
  assert.match(s.calls().at(-1), DEVBOX_RUN, "devbox's names were not put back");
});

test("--remove takes out a dofile whose path is built in Lua, or refuses with the labels still on", (t) => {
  const s = sandbox(t);
  s.write(BUILT);
  let r = s.run(["--remove"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Took the sidebar extension out of/);
  assert.equal(s.read(), 'local dir = "/p"\n');
  fs.rmSync(s.state, { recursive: true });
  const seen = s.calls().length;
  const shared = 'local dir = "/p"\nif work then dofile(dir .. "/rex-sidebar.lua") end\n';
  s.write(shared);
  r = s.run(["--remove"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^Not removed: can't tell where .*: see line 2,/);
  assert.equal(s.read(), shared);
  assert.ok(!fs.existsSync(s.state), "the watcher was told to stop");
  assert.equal(s.calls().length, seen);
});

test("a \\z string or a first line starting with # doesn't hide the extension below it", (t) => {
  const s = sandbox(t);
  for (const above of ['local s = "one \\z\n  two"\n', "#!/Users/o'brien/bin/lua\n"]) {
    const plain = above + LOAD + 'rex.bind("cmd+j", "sidebar_labels")\n';
    for (const [args, status, says] of [
      [[], 0, /^The sidebar extension is already in /],
      [["ctrl+alt+p"], 0, /^The sidebar extension is already in /],
      [["--host", "devbox"], 1, /^Not changed: .* loads the extension without install\.js's comment line\./],
      [["--no-host", "devbox"], 0, /^Labelling this machine's tabs only\n$/],
    ]) {
      s.write(plain);
      const r = s.run(args);
      assert.equal(r.status, status, r.stdout + r.stderr);
      assert.match(r.stdout, says);
      assert.equal(s.read(), plain, args.join(" "));
      assert.ok(!fs.existsSync(`${s.file}.bak-rex-sidebar`), "nothing changed, so nothing to back up");
    }
    // Below the installer's comment line the hosts can change, and --remove leaves only your lines.
    const installed = (hosts) => `${above}\n${MARK}${hosts}${LOAD}${BIND}`;
    s.write(installed(""));
    for (const [args, after] of [
      [["--host", "devbox"], installed('rex_sidebar = { hosts = { "devbox" } }\n')],
      [["--no-host", "devbox"], installed("")],
      [["--remove"], above],
    ]) {
      const r = s.run(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(s.read(), after, args.join(" "));
    }
    fs.rmSync(`${s.file}.bak-rex-sidebar`);
  }
});

test("a config that only mentions the extension in a comment gets it installed", (t) => {
  const s = sandbox(t);
  for (const mine of [
    '-- dofile(dir .. "/rex-sidebar.lua")\n',
    '-- dofile("/p/rex-sidebar.lua")\n',
    '--[[\ndofile("/p/rex-sidebar.lua")\n]]\n',
    '--[==[ café\ndofile(dir .. "/rex-sidebar.lua")\n]==]\nlocal x = 1\n',
  ]) {
    for (const [args, hosts] of [[[], []], [["--host", "devbox"], ["devbox"]]]) {
      s.write(mine);
      const r = s.run(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /^Sidebar labels on/, mine);
      assert.equal(s.read(), mine + block("cmd+shift+l", MODULE, hosts));
    }
    s.write(mine);
    const none = s.run(["--no-host", "devbox"]);
    assert.equal(none.status, 1);
    assert.match(none.stdout, /^The sidebar extension isn't in /);
    assert.equal(s.read(), mine);
  }
});

// Each way a write can fail with init.lua there: what to break, and the reason given.
const UNWRITABLE = [
  ["init.lua can't be backed up", (s) => fs.mkdirSync(`${s.file}.bak-rex-sidebar`), (s) => `EISDIR: illegal operation on a directory, open '${s.file}.bak-rex-sidebar'`],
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

test("--host and --no-host say why when init.lua can't be written, and leave it as it was", (t) => {
  for (const [args, calls] of [
    [["--host", 'g"pu'], ["hosts --json"]],
    [["--no-host", "devbox"], []],
  ]) {
    for (const [name, breakIt, why] of UNWRITABLE) {
      const s = sandbox(t);
      s.write(WITH_HOST);
      breakIt(s);
      const r = s.run(args);
      const label = `${args[0]}: ${name}`;
      assert.equal(r.stdout, `Not changed: can't write ${s.file}: ${why(s)}\n`, label);
      assert.equal(r.stderr, "", label);
      assert.equal(r.status, 1, label);
      assert.equal(s.read(), WITH_HOST, label);
      // Neither a reload nor, for --no-host, a run that puts the names back.
      assert.deepEqual(s.calls(), calls, label);
    }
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

test("it isn't installed beside the retired tabs extension", (t) => {
  const s = sandbox(t);
  const mine = 'dofile("/p/tabs/rex-tabs.lua")\n';
  s.write(mine);
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /still loads the retired tabs extension/);
  assert.equal(s.read(), mine);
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
    assert.deepEqual(files(s), mine === null ? [] : mine ? ["init.lua", "init.lua.bak-rex-sidebar"] : ["init.lua"]);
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
  assert.deepEqual(files(s), ["init.lua", "init.lua.bak-rex-sidebar"]);
});

test("a linked init.lua stays a link, and the file it points to keeps its permissions", (t) => {
  const s = sandbox(t);
  const target = linked(s, "-- mine\n");
  for (const [args, expected] of [
    [[], "-- mine\n" + block("cmd+shift+l", MODULE)],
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
  assert.equal(fs.readFileSync(target, "utf8"), block("cmd+shift+l", MODULE).trimStart());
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
    const backup = mine ? " (backup: init.lua.bak-rex-sidebar)" : "";
    assert.equal(r.stdout, `Rex rejected the edit to ${s.file}: ${rejected(s)}. The file still has the edit, as it can't be put back as it was: ${why}${backup}\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    const added = block("cmd+shift+l", MODULE);
    assert.equal(s.read(), mine ? mine + added : added.trimStart());
    assert.equal(fs.existsSync(`${s.file}.bak-rex-sidebar`), !!mine);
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
    assert.equal(r.stdout, `Not installed: can't write "${fs.realpathSync(s.dir)}/${shown}/rex-sidebar.lua" into init.lua: it has a control character\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    assert.equal(s.read(), "-- mine\n");
    assert.deepEqual(files(s), ["init.lua"]);
  }
});

test("--host and --no-host leave init.lua as it was when the disk fills up partway", (t) => {
  for (const args of [["--host", 'g"pu'], ["--no-host", "devbox"]]) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    const r = s.run(args, fullDisk(s, WITH_HOST));
    assert.equal(r.stdout, `Not changed: can't write ${s.file}: ENOSPC: no space left on device, write\n`, args[0]);
    assert.equal(r.stderr, "", args[0]);
    assert.equal(r.status, 1, args[0]);
    assert.equal(s.read(), WITH_HOST, args[0]);
    assert.deepEqual(files(s), ["init.lua", "init.lua.bak-rex-sidebar"], args[0]);
    assert.ok(!s.calls().includes("config reload"), args[0]);
  }
});

test("--host and --no-host keep a linked init.lua a link, with its permissions", (t) => {
  const s = sandbox(t);
  const target = linked(s, WITH_HOST);
  for (const [args, hosts] of [[["--host", 'g"pu'], ["devbox", 'g"pu']], [["--no-host", "devbox"], ['g"pu']]]) {
    const r = s.run(args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(isLink(s.file), "the link was replaced");
    assert.deepEqual(configHosts(fs.readFileSync(target, "utf8")), hosts);
    assert.equal(mode(target), "640");
  }
});

test("--host and --no-host say so when Rex rejects the edit and init.lua can't be put back", NOT_AS_ROOT, (t) => {
  for (const [args, hosts] of [[["--host", 'g"pu'], ["devbox", 'g"pu']], [["--no-host", "devbox"], []]]) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    const r = s.run(args, { FAKE_REX_REJECT: "1", FAKE_REX_LOCK: s.file });
    assert.equal(r.stdout, `Rex rejected the edit to ${s.file}: ${rejected(s)}. The file still has the edit, as it can't be put back as it was: EACCES: permission denied, open '${s.file}' (backup: init.lua.bak-rex-sidebar)\n`, args[0]);
    assert.equal(r.stderr, "", args[0]);
    assert.equal(r.status, 1, args[0]);
    assert.deepEqual(configHosts(s.read()), hosts, args[0]);
    assert.ok(!s.calls().includes("config reload"), args[0]);
  }
});

test("--no-host says what init.lua holds when neither a host's names nor init.lua can be put back", NOT_AS_ROOT, (t) => {
  for (const [args, env, now, hosts] of [
    // init.lua is locked before the host can be written back, so it stays dropped.
    [["--no-host", "devbox"], {}, "no hosts", []],
    [["--host", 'g"pu', "--no-host", "devbox"], {}, 'g"pu', ['g"pu']],
    // Rex refuses the line that has the host again, and init.lua is locked then.
    [["--host", 'g"pu', "--no-host", "devbox"], { FAKE_REX_LOCK_LATE: "1", FAKE_REX_REJECT_IF: 'hosts = { "devbox", "g\\"pu" }' }, 'devbox, g"pu', ["devbox", 'g"pu']],
  ]) {
    const s = sandbox(t);
    s.write(WITH_HOST);
    const r = s.run(args, { FAKE_REX_DOWN: "devbox", FAKE_REX_LOCK: s.file, ...env });
    assert.equal(r.stdout, `Not stopped for devbox: can't put the tabs' names back: devbox: no server\n${s.file} can't be put back as it was either: EACCES: permission denied, open '${s.file}'. It now names ${now} (backup: init.lua.bak-rex-sidebar)\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    assert.deepEqual(configHosts(s.read()), hosts);
    assert.equal(fs.readFileSync(`${s.file}.bak-rex-sidebar`, "utf8"), WITH_HOST);
  }
});

test("a host's label that can't go into init.lua is a reason not to change it, not a crash", (t) => {
  const TAB = 'rex_sidebar = { hosts = { "a\tb" } }\n';
  // With the installer's comment line, and without.
  for (const config of [`${MARK}${TAB}${LOAD}${BIND}`, `${TAB}${LOAD}${BIND}`]) {
    const s = sandbox(t);
    s.write(config);
    const r = s.run(["--host", "devbox"]);
    assert.equal(r.stdout, `Not changed: can't write "a\\tb" into init.lua: it has a control character\n`);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 1);
    assert.equal(s.read(), config);
    assert.deepEqual(files(s), ["init.lua"]);
  }
  // When it can't be written back beside a new host, init.lua goes back to what it was.
  const s = sandbox(t);
  const config = `${MARK}${TAB}${LOAD}${BIND}`;
  s.write(config);
  const r = s.run(["--host", "devbox", "--no-host", "a\tb"], { FAKE_REX_DOWN: "a\tb" });
  assert.match(r.stdout, /^Labelling this machine's tabs and those of a\tb\nNot stopped for a\tb: can't put the tabs' names back: a\tb: no server\n/);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 1);
  assert.equal(s.read(), config);
  assert.equal(s.calls().at(-1), "config reload");
});

test("without rex, nothing is written", (t) => {
  const s = sandbox(t);
  const r = s.run([], { REX_SIDEBAR_REX: path.join(s.dir, "no-such-rex") });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /rex isn't installed/);
  assert.equal(s.read(), null);
});
