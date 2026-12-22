"use strict";
// The panel as a Rex block: what panel.js sends the block and does with its messages,
// block-helper.js with a stand-in panel, and rex_mcc_block.lua with a stand-in Rex.
// oxlint-disable no-control-regex -- matching terminal escapes is on purpose here
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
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
async function helper(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-mcc-block-"));
  const panel = path.join(dir, "panel.js");
  fs.writeFileSync(panel, FAKE);
  const child = spawn(process.execPath, [path.join(ROOT, "block-helper.js")], { env: { ...process.env, REX_MCC_PANEL: panel, REX_SESSION: "session:old" }, stdio: ["pipe", "pipe", "inherit"] });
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

test("rex_mcc_block.lua", { skip: !LUA && "no Lua on PATH" }, () => {
  const r = spawnSync(LUA, [path.join(__dirname, "rex_mcc_block_spec.lua"), path.join(ROOT, "rex_mcc_block.lua")], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /checks passed/);
});
