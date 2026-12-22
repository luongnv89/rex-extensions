"use strict";
// The panel as a Rex block: what panel.js sends the block and does with its messages,
// block-helper.js with a stand-in panel, and rex_mcc_block.lua with a stand-in Rex.
// oxlint-disable no-control-regex -- matching terminal escapes is on purpose here
const test = require("node:test");
const assert = require("node:assert/strict");
const { fork, spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout } = require("node:timers/promises");
const p = require("../panel.js");

const ROOT = path.join(__dirname, "..");
const LUA = ["lua5.1", "luajit", "lua"].find((bin) => !spawnSync(bin, ["-v"]).error);

test("spans splits a line into its styled pieces", () => {
  assert.deepEqual(p.spans("plain"), ["plain"]);
  assert.deepEqual(p.spans(""), []);
  assert.deepEqual(p.spans("a\x1b[31mb\x1b[0mc"), ["a", ["b", "31"], "c"]);
  assert.deepEqual(p.spans("\x1b[1;32m►\x1b[0m1"), [["►", "1;32"], "1"]);
  assert.deepEqual(p.spans("\x1b[1mx\x1b[7my\x1b[mz"), [["x", "1"], ["y", "1;7"], "z"], "codes add up until a reset");
});

// panel.js in block mode at `columns` × `rows`, with what it sends.
function block(t, columns, rows) {
  const sent = [], { columns: c, rows: r } = process.stdout, send = process.send;
  process.send = (m) => sent.push(m);
  Object.assign(process.stdout, { columns, rows });
  p.setBlock(true);
  t.after(() => { p.setBlock(false); process.send = send; Object.assign(process.stdout, { columns: c, rows: r }); p.ui.details = false; p.ui.top = 0; });
  p.ui.profiles = p.parse(JSON.stringify({ schema: 2, profiles: [{ name: "default", is_default: true, usage: { status: "ok", five_hour: { percent: 12 }, weekly: { percent: 81 } } }] }));
  Object.assign(p.ui, { loaded: true, collapsed: false, error: null, issues: {} });
  return sent;
}
const text = (line) => line.map((s) => (typeof s === "string" ? s : s[0])).join("");

test("in a block, draw sends lines without escape codes, once per change", (t) => {
  const sent = block(t, 80, 9);
  p.draw();
  p.draw();
  assert.equal(sent.length, 1, "the same frame isn't sent twice");
  assert.equal(sent[0].lines.length, 9);
  assert.ok(!sent[0].lines.map(text).join("").includes("\x1b"));
  assert.match(text(sent[0].lines[0]), /mcc usage/);
  assert.ok(sent[0].lines.flat().some((s) => Array.isArray(s) && s[1] === "33" && s[0].includes("81%")), "81% is yellow");
});

test("the block's keys, clicks and wheel do what the terminal's do", (t) => {
  const sent = block(t, 80, 9);
  p.onMessage({ type: "key", key: "d" });
  assert.equal(sent.at(-1).details, true);
  const footer = text(sent.at(-1).lines.at(-1));
  p.onMessage({ type: "click", x: footer.indexOf("d details") + 1, y: 8 });
  assert.equal(sent.at(-1).details, false, "a click on the footer's d details");
  p.onMessage({ type: "wheel", dy: 1 });
  assert.equal(p.ui.top, 0, "nothing to scroll");
  p.onMessage({ type: "resize", columns: 40, rows: 6 });
  assert.equal(sent.at(-1).lines.length, 6);
});

test("in a block, Rex is asked through the block", async (t) => {
  const sent = block(t, 80, 9);
  const reply = p.askBlock("session.view", {});
  const ask = sent.find((m) => m.call === "session.view");
  assert.deepEqual(ask.args, {});
  p.onMessage({ type: "answer", n: ask.n, result: { session_id: "session:s" } });
  assert.deepEqual(await reply, { session_id: "session:s" });
  const failed = p.askBlock("session.view", {});
  p.onMessage({ type: "answer", n: sent.at(-1).n });
  assert.equal(await failed, null, "no result is null, as from rex api call");
});

// block-helper.js running FAKE panels, which echo what they're sent.
const FAKE = `
const id = process.env.REX_BLOCK;
process.on("disconnect", () => process.exit(0));
process.on("message", (m) => {
  if (m.type === "key" && m.key === "!") throw new Error("broke");
  if (m.type === "key" && m.key === "q") return process.send({ quit: true }, () => process.exit(0));
  process.send({ lines: [[id, m.type, String(m.columns ?? m.key), String(process.env.REX_SESSION)]] });
});`;
function fakePanel(dir) {
  const panel = path.join(dir, "panel.js");
  fs.writeFileSync(panel, FAKE);
  return { REX_MCC_PANEL: panel };
}
// `setup` fills a temp folder and returns the environment the helper gets on top of ours.
async function helper(t, setup = fakePanel) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-mcc-block-"));
  const child = spawn(process.execPath, [path.join(ROOT, "block-helper.js")], { env: { ...process.env, REX_SESSION: "session:old", ...setup(dir) }, stdio: ["pipe", "pipe", "inherit"] });
  const got = [], waiting = [];
  let rest = "";
  child.stdout.on("data", (d) => {
    rest += d;
    for (let i; (i = rest.indexOf("\n")) >= 0; rest = rest.slice(i + 1)) got.push(JSON.parse(rest.slice(0, i)));
    while (waiting.length && got.length) waiting.shift()(got.shift());
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  t.after(async () => { child.kill(); await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    dir,
    send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
    next: () => (got.length ? Promise.resolve(got.shift()) : new Promise((resolve) => waiting.push(resolve))),
    end: () => { child.stdin.end(); return exited; },
  };
}

test("block-helper.js runs a panel for each block", { timeout: 20000 }, async (t) => {
  const h = await helper(t);
  h.send({ id: "block:a", type: "open", columns: 80, rows: 9 });
  assert.deepEqual(await h.next(), { id: "block:a", lines: [["block:a", "open", "80", "undefined"]] }, "with its own REX_BLOCK, and no stale REX_SESSION");
  h.send({ id: "block:b", type: "open", columns: 40, rows: 9 });
  assert.equal((await h.next()).id, "block:b");
  h.send({ id: "block:a", type: "key", key: "r" });
  assert.deepEqual((await h.next()).lines[0].slice(0, 3), ["block:a", "key", "r"]);

  h.send({ id: "block:a", type: "key", key: "!" });
  assert.deepEqual(await h.next(), { id: "block:a", error: "Error: broke" }, "a crash is reported");
  h.send({ id: "block:a", type: "open", columns: 81, rows: 9 });
  assert.equal((await h.next()).lines[0][2], "81", "and the panel can be started again");

  h.send({ id: "block:b", type: "key", key: "q" });
  assert.deepEqual(await h.next(), { id: "block:b", quit: true });
  h.send({ id: "block:a", type: "close" });
  h.send({ id: "block:a", type: "key", key: "r" });
  assert.equal(await h.end(), 0, "it ends with its stdin");
});

// The real panel.js, with a stand-in mcc that logs its arguments and names the folder it
// runs in as that folder's profile. The preload keeps the panel off the network and logs
// how it exits. Its home and state are in the temp folder.
const PROFILE = (name) => ({ name, is_default: name === "one", last_activity: "2026-01-01T00:00:00Z", usage: { status: "ok", updated_at: "2026-01-01T00:00:00Z", five_hour: { percent: 12 }, weekly: { percent: 34 } } });
const MCC = `#!${process.execPath}
const path = require("node:path");
const args = process.argv.slice(2);
require("node:fs").appendFileSync(path.join(__dirname, "log"), "mcc " + args.join(" ") + "\\n");
if (args[0] === "usage") console.log(${JSON.stringify(JSON.stringify({ schema: 2, profiles: ["one", "two"].map(PROFILE) }))});
if (args[0] === "here") console.log("Here: \\x60" + path.basename(process.cwd()) + "\\x60 — the default for " + process.cwd());
`;
const PRELOAD = `
globalThis.fetch = async () => Response.json({ components: [{ name: "Claude Code", status: "operational" }] });
if (process.argv.includes("--block")) process.on("exit", (code) => require("node:fs").appendFileSync(require("node:path").join(__dirname, "log"), "panel exit " + code + "\\n"));
`;
function realPanel(dir) {
  for (const d of ["one", "two", "home", "state"]) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, "mcc"), MCC, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "preload.js"), PRELOAD);
  return {
    REX_MCC_PANEL: undefined, MCC_BIN: path.join(dir, "mcc"), REX_MCC_REX: path.join(dir, "no-rex"),
    HOME: path.join(dir, "home"), XDG_STATE_HOME: path.join(dir, "state"),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(path.join(dir, "preload.js"))}`,
  };
}

// The timeout is under the 15 s after which the panel looks by itself, so the mark can
// only have moved for the `look` message.
test("block-helper.js runs the real panel.js: details, look, refresh, toggle and close", { timeout: 14000 }, async (t) => {
  const h = await helper(t, realPanel);
  const id = "block:panel";
  const log = () => fs.readFileSync(path.join(h.dir, "log"), "utf8").split("\n");
  let folder = "one"; // where the focused pane is
  const rex = {
    "session.view": () => ({ session_id: "session:s", windows: [{ focused_block_id: "block:top", layers: [{ kind: "tiled", blocks: [{ block_id: "block:top" }, { block_id: id }] }] }] }),
    "block.method": () => ({ foreground: { cwd: path.join(h.dir, folder) } }),
  };
  // The next frame that `matches`, answering what the panel asks Rex meanwhile.
  const frame = async (matches) => {
    for (;;) {
      const m = await h.next();
      assert.equal(m.error, undefined);
      if (m.call) h.send({ id, type: "answer", n: m.n, result: rex[m.call]?.(m.args) });
      else if (matches(m.lines.map(text))) return { ...m, lines: m.lines.map(text) };
    }
  };
  const marked = (name) => (lines) => lines.some((l) => l.startsWith("►") && l.includes(` ${name} `));

  h.send({ id, type: "open", columns: 80, rows: 9, details: true });
  const first = await h.next();
  assert.equal(first.id, id);
  assert.equal(first.details, true, "the details view, from the first frame on");
  assert.equal(first.lines.length, 9);
  assert.ok(first.lines.map(text).includes("─".repeat(80)), "the rule is as wide as the block");

  const opened = await frame(marked("one"));
  assert.equal(opened.details, true);
  assert.match(opened.lines.find((l) => l.startsWith("►")), / seen .* upd /, "the details, not the bars");
  assert.match(opened.lines.at(-1), /c collapse/);

  folder = "two";
  h.send({ id, type: "look" });
  await frame(marked("two"));

  assert.ok(!log().includes("mcc usage --all --json-v2"), "no live lookup before it's asked for");
  h.send({ id, type: "refresh" });
  await frame((lines) => lines[0].includes("✓ updated"));
  assert.ok(log().includes("mcc usage --all --json-v2"));

  h.send({ id, type: "toggle" });
  // With the machine's stats back in the title row.
  const collapsed = await frame((lines) => /^ ▸ mcc usage .* mem [^—]/.test(lines[0]));
  assert.ok(!collapsed.lines.some((l) => l.includes("c collapse")), "a collapsed panel has no footer");
  assert.equal(fs.readFileSync(path.join(h.dir, "state", "rex-mcc", "collapsed"), "utf8"), "1");

  // The helper says nothing of a panel it closed, so watch the log, while the helper still runs.
  h.send({ id, type: "close" });
  let exit;
  while (!(exit = log().find((l) => l.startsWith("panel exit")))) await setTimeout(20);
  assert.equal(exit, "panel exit 0");
  assert.equal(await h.end(), 0);
});

// Holds the panel just before its first message with the key $HOLD_AT, telling the parent,
// until the file `closed` is there: the panel can't see its channel close meanwhile.
const HOLD = `
const fs = require("node:fs"), path = require("node:path");
const { send } = process, closed = path.join(__dirname, "closed");
let held = false;
if (send) process.send = (m, ...rest) => {
  if (!held && process.env.HOLD_AT in m) {
    held = true;
    send.call(process, { held });
    const idle = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 1000 && !fs.existsSync(closed); i++) Atomics.wait(idle, 0, 0, 10);
  }
  return send.call(process, m, ...rest);
};
`;
// Started as block-helper.js does it, but by the test, which so sees what the panel prints.
for (const [key, what] of [["lines", "a frame"], ["call", "a call to Rex"]]) {
  test(`the real panel.js ends cleanly when its block closes while it sends ${what}`, { timeout: 14000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-mcc-block-"));
    const env = { ...process.env, REX_BLOCK: "block:panel", REX_SESSION: undefined, HOLD_AT: key, ...realPanel(dir) };
    fs.writeFileSync(path.join(dir, "hold.js"), HOLD);
    env.NODE_OPTIONS += ` --require ${JSON.stringify(path.join(dir, "hold.js"))}`;
    const child = fork(path.join(ROOT, "panel.js"), ["--block"], { env, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
    // Not the child's `close`: Node doesn't emit it once the parent has disconnected.
    const ended = Promise.all([once(child, "exit"), once(child.stderr, "close")]);
    t.after(async () => { child.kill(); await ended; fs.rmSync(dir, { recursive: true, force: true }); });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("message", (m) => { if (m.held) child.disconnect(); });
    child.on("disconnect", () => fs.writeFileSync(path.join(dir, "closed"), ""));
    child.send({ type: "open", columns: 80, rows: 9 });
    const [[code, signal]] = await ended;
    assert.deepEqual({ code, signal, stderr }, { code: 0, signal: null, stderr: "" });
  });
}

test("rex_mcc_block.lua", { skip: !LUA && "no Lua on PATH" }, () => {
  const r = spawnSync(LUA, [path.join(__dirname, "rex_mcc_block_spec.lua"), path.join(ROOT, "rex_mcc_block.lua")], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /checks passed/);
});
