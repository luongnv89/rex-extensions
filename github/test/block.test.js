"use strict";
// The panel as a Rex block: what panel.js sends the block and does with its messages,
// block-helper.js with a stand-in panel, and rex_github_block.lua with a stand-in Rex.
// oxlint-disable no-control-regex -- matching terminal escapes is on purpose here
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// panel.js reads its environment as it loads: its state goes to a temp folder.
const stateHome = fs.mkdtempSync(path.join(os.tmpdir(), "rex-github-block-state-"));
process.on("exit", () => fs.rmSync(stateHome, { recursive: true, force: true }));
delete process.env.REX_SESSION;
Object.assign(process.env, { REX_BLOCK: "block:panel", XDG_STATE_HOME: stateHome, XDG_CONFIG_HOME: stateHome });
const p = require("../panel.js");

const ROOT = path.join(__dirname, "..");
const LUA = ["lua5.1", "luajit", "lua"].find((bin) => !spawnSync(bin, ["-v"]).error);
const text = (line) => line.map((s) => (Array.isArray(s) ? s[0] : s)).join("");

test("spans splits a line into its styled pieces", () => {
  assert.deepEqual(p.spans("plain"), ["plain"]);
  assert.deepEqual(p.spans(""), []);
  assert.deepEqual(p.spans("a\x1b[31mb\x1b[0mc"), ["a", ["b", "31"], "c"]);
  assert.deepEqual(p.spans("\x1b[1mx\x1b[7my\x1b[mz"), [["x", "1"], ["y", "1;7"], "z"], "codes add up until a reset");
  assert.deepEqual(p.spans("\x1b[38;2;215;58;4m●\x1b[0m bug"), [["●", "#d73a04"], " bug"], "a color given by its parts");
  assert.deepEqual(p.spans("\x1b[1;38;2;0;0;255mx\x1b[0m"), [["x", "1;#0000ff"]]);
  assert.deepEqual(p.spans("\x1b]8;;https://x/1\x1b\\a \x1b[1mb\x1b[0m\x1b]8;;\x1b\\c"), [["a ", "", "https://x/1"], ["b", "1", "https://x/1"], "c"], "a link spans its styles");
});

// panel.js in block mode at `columns` × `rows`, on a repo with two pull requests and an
// issue, with what it sends.
function block(t, columns = 44, rows = 30) {
  const sent = [], { columns: c, rows: r } = process.stdout, send = process.send, was = { ...p.ui };
  process.send = (m) => sent.push(m);
  Object.assign(process.stdout, { columns, rows });
  p.setBlock(true);
  t.after(() => { p.setBlock(false); process.send = send; Object.assign(process.stdout, { columns: c, rows: r }); Object.assign(p.ui, was); });
  const at = new Date().toISOString();
  const pr = (number) => ({ ref: `#${number}`, number, title: `Change ${number}`, body: "", author: "ann", branch: "b", head: "a".repeat(40), cross: false, base: "main", labels: [], closes: [], createdAt: at, updatedAt: at, url: `https://github.com/a/b/pull/${number}` });
  Object.assign(p.ui, {
    view: "prs", prs: [pr(1), pr(2)], issues: [{ ...pr(7), title: "Broken", labels: [{ name: "bug", color: "d73a4a" }] }], errors: {}, error: null, forge: p.FORGES.github, fetched: true, root: "/r",
    repo: { name: "a/b", url: "https://github.com/a/b", merges: { squash: true }, defaultBranch: "main" },
    sel: { prs: 0, issues: 0 }, top: { prs: 0, issues: 0 }, query: { prs: p.noQuery(), issues: p.noQuery() }, notice: null, confirm: null, settings: null, help: null, menu: null, typing: false, find: false, tone: null,
  });
  return sent;
}
const frame = (sent) => sent.findLast((m) => m.lines).lines;

test("a frame is sent as pieces, once, with its links and label colors", (t) => {
  const sent = block(t);
  p.draw();
  p.draw();
  assert.equal(sent.length, 1, "the same frame isn't sent twice");
  assert.equal(sent[0].lines.length, 30);
  assert.ok(!JSON.stringify(sent[0].lines).includes("\\u001b"), "no escape is left");
  assert.ok(frame(sent).flat().some((s) => Array.isArray(s) && s[0] === "Change 1" && s[2] === "https://github.com/a/b/pull/1"), "a title is a link");
  p.onMessage({ type: "key", key: "2" });
  assert.ok(frame(sent).flat().some((s) => Array.isArray(s) && s[1] === "#d73a4a"), "a label has its own color");
});

test("the block's keys, clicks and wheel do what the terminal's do", (t) => {
  const sent = block(t);
  p.onMessage({ type: "key", key: "j" });
  assert.equal(p.ui.sel.prs, 1);
  p.onMessage({ type: "key", key: "?" });
  assert.ok(p.ui.help, "? opens the key list");
  p.onMessage({ type: "key", key: "\x1b" });
  assert.equal(p.ui.help, null, "esc closes it");
  const y = frame(sent).findIndex((l) => text(l).includes("Issues")), x = text(frame(sent)[y]).indexOf("Issues");
  p.onMessage({ type: "click", x: x + 1, y: y + 1 });
  assert.equal(p.ui.view, "issues", "a click, its cells counted from 1");
  p.onMessage({ type: "key", key: "1" });
  p.onMessage({ type: "resize", columns: 40, rows: 12 });
  assert.equal(frame(sent).length, 12);
  p.onMessage({ type: "wheel", dy: 1, x: 5, y: 8 });
  assert.equal(p.ui.top.prs, 3);
  p.onMessage({ type: "wheel", dy: -1, x: 5, y: 8 });
  assert.equal(p.ui.top.prs, 0);
});

test("a paste goes into a text field, and is never read as keys", (t) => {
  const sent = block(t);
  for (const pasted of ["m", "my", "m\ny\n", "q", "2", "m\x1b[201~my"]) p.onMessage({ type: "paste", text: pasted });
  assert.deepEqual([p.ui.confirm, p.ui.acting, p.ui.view], [null, null, "prs"], "over the list it does nothing");
  p.onMessage({ type: "key", key: "m" });
  assert.equal(p.ui.confirm?.number, 1, "the key m does ask");
  p.onMessage({ type: "paste", text: "y" });
  assert.equal(p.ui.acting, null, "a pasted y doesn't answer it");
  p.onMessage({ type: "key", key: "\x1b" });
  p.onMessage({ type: "key", key: "/" });
  p.onMessage({ type: "paste", text: "Change\n2 é" });
  assert.equal(p.ui.query.prs.text, "Change 2 é");
  assert.ok(!sent.some((m) => m.quit));
});

test("q closes the block through Rex", (t) => {
  const sent = block(t);
  p.onMessage({ type: "key", key: "q" });
  assert.deepEqual(sent.at(-1), { quit: true });
});

test("in a block, Rex is asked through the block, and the place it follows is saved", async (t) => {
  const sent = block(t);
  const reply = (method, answer) => {
    const m = sent.findLast((s) => s.call === method);
    p.onMessage({ type: "answer", n: m.n, ...answer });
    return new Promise((resolve) => setImmediate(resolve));
  };
  const done = p.locate();
  assert.deepEqual(sent.at(-1).args, {}, "the block adds the session");
  await reply("session.view", { result: { session_id: "session:s", active_window_id: "w", windows: [{ window_id: "w", focused_block_id: "block:a", layers: [{ kind: "tiled", blocks: [{ block_id: "block:a" }, { block_id: "block:panel" }] }] }] } });
  await reply("block.method", { result: { foreground: { cwd: "/repo" } } });
  await done;
  assert.deepEqual(sent.at(-1), { place: { target: "block:a", cwd: "/repo" } });
  // Lua sends an empty list as {}.
  Object.assign(p.ui, { phone: true, prefs: { touch: "auto", motion: "on" } });
  const phone = p.pollPhone();
  await reply("session.list_clients", { result: { clients: {} } });
  await phone;
  assert.equal(p.ui.phone, false, "no app is attached");
  const failed = p.pollPhone();
  p.ui.phone = true;
  await reply("session.list_clients", { error: "no such method" });
  await failed;
  assert.equal(p.ui.phone, true, "an error leaves the layout as it is");
});

// block-helper.js running FAKE panels, which echo what they're sent.
const FAKE = `
const id = process.env.REX_BLOCK, { REX_SESSION, REX_GITHUB_REX, BROWSER } = process.env;
process.on("disconnect", () => process.exit(0));
process.on("message", (m) => {
  if (m.key === "!") throw new Error("broke");
  if (m.key === "q") return process.send({ quit: true }, () => process.exit(0));
  if (m.key === "e") return process.send({ env: { REX_SESSION, REX_GITHUB_REX, BROWSER, cwd: process.cwd() } });
  process.send({ got: [id, m.type, m.columns ?? m.key], args: process.argv.slice(2) });
});`;
// `setup` fills a temp folder and returns the environment the helper gets on top of ours.
async function helper(t, setup) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rex-github-block-")));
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
const program = (file, body) => fs.writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
function fakePanel(dir) {
  fs.mkdirSync(path.join(dir, "bin"));
  for (const name of ["rex", "rex-open"]) program(path.join(dir, "bin", name), "");
  fs.writeFileSync(path.join(dir, "panel.js"), FAKE);
  return { REX_GITHUB_PANEL: path.join(dir, "panel.js"), HOME: dir, REX_BIN_DIR: path.join(dir, "bin"), REX_GITHUB_REX: undefined, BROWSER: undefined, REX_BROWSER: undefined };
}

test("block-helper.js runs a panel for each block", { timeout: 20000 }, async (t) => {
  const h = await helper(t, fakePanel);
  h.send({ id: "block:a", type: "open", columns: 44, rows: 9, target: "block:t", cwd: "/r" });
  assert.deepEqual(await h.next(), { id: "block:a", got: ["block:a", "open", 44], args: ["--block", "--target", "block:t", "--cwd", "/r"] });
  h.send({ id: "block:b", type: "open", columns: 40, rows: 9 });
  assert.deepEqual(await h.next(), { id: "block:b", got: ["block:b", "open", 40], args: ["--block"] });
  h.send({ id: "block:a", type: "key", key: "e" });
  assert.deepEqual((await h.next()).env, { REX_GITHUB_REX: path.join(h.dir, "bin", "rex"), BROWSER: path.join(h.dir, "bin", "rex-open"), cwd: h.dir }, "what a terminal of Rex's has, and no stale REX_SESSION");

  h.send({ id: "block:a", type: "key", key: "!" });
  assert.deepEqual(await h.next(), { id: "block:a", error: "Error: broke" }, "a crash is reported");
  h.send({ id: "block:a", type: "open", columns: 45, rows: 9 });
  assert.equal((await h.next()).got[2], 45, "and the panel can be started again");

  h.send({ id: "block:b", type: "key", key: "q" });
  assert.deepEqual(await h.next(), { id: "block:b", quit: true });
  h.send({ id: "block:a", type: "close" });
  h.send({ id: "block:a", type: "key", key: "r" });
  assert.equal(await h.end(), 0, "it ends with its stdin");
});

test("block-helper.js leaves the browser you set", { timeout: 20000 }, async (t) => {
  for (const [set, browser] of [[{ BROWSER: "mine" }, "mine"], [{ REX_BROWSER: "off" }, undefined]]) {
    const h = await helper(t, (dir) => ({ ...fakePanel(dir), ...set }));
    h.send({ id: "block:a", type: "open", columns: 44, rows: 9 });
    await h.next();
    h.send({ id: "block:a", type: "key", key: "e" });
    assert.equal((await h.next()).env.BROWSER, browser);
  }
});

// The real panel.js, with a stand-in git and gh. The preload keeps it off the network.
const GH = `
const at = new Date().toISOString(), [what, verb] = process.argv.slice(2), url = "https://github.com/a/b";
const item = (number, title) => ({ number, title, body: "", author: { login: "ann" }, labels: [], createdAt: at, updatedAt: at, url: url + "/" + number });
if (what === "repo") console.log(JSON.stringify({ nameWithOwner: "a/" + require("node:path").basename(process.cwd()), url, squashMergeAllowed: true, defaultBranchRef: { name: "main" } }));
else if (verb === "list") console.log(JSON.stringify([item(what === "pr" ? 1 : 7, what === "pr" ? "A change" : "A bug")]));
`;
const GIT = `
if (process.argv[2] === "rev-parse") console.log(process.cwd());
if (process.argv[2] === "remote") console.log("origin\\thttps://github.com/a/b.git (fetch)");
`;
function realPanel(dir) {
  for (const d of ["bin", "one", "two", "home", "state"]) fs.mkdirSync(path.join(dir, d));
  program(path.join(dir, "bin", "gh"), GH);
  program(path.join(dir, "bin", "git"), GIT);
  fs.writeFileSync(path.join(dir, "preload.js"), "globalThis.fetch = async () => Response.json({ status: { indicator: \"none\" } });\n");
  return {
    REX_GITHUB_PANEL: undefined, REX_GITHUB_REX: path.join(dir, "no-rex"), PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}`,
    HOME: path.join(dir, "home"), XDG_STATE_HOME: path.join(dir, "state"), XDG_CONFIG_HOME: path.join(dir, "home"),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(path.join(dir, "preload.js"))}`,
  };
}

test("block-helper.js runs the real panel.js: a repo, another one, keys and close", { timeout: 20000 }, async (t) => {
  const h = await helper(t, realPanel);
  const id = "block:panel";
  let folder = "one"; // where the focused pane is
  const places = [];
  const rex = {
    "session.view": () => ({ session_id: "session:s", active_window_id: "w", windows: [{ window_id: "w", focused_block_id: "block:left", layers: [{ kind: "tiled", blocks: [{ block_id: "block:left" }, { block_id: id }] }] }] }),
    "block.method": () => ({ foreground: { cwd: path.join(h.dir, folder) } }),
    "session.list_clients": () => ({ clients: {} }),
  };
  // The next frame that `matches`, answering what the panel asks Rex meanwhile.
  const until = async (matches) => {
    for (;;) {
      const m = await h.next();
      assert.equal(m.error, undefined);
      if (m.call) h.send({ id, type: "answer", n: m.n, result: rex[m.call]?.(m.args) });
      else if (m.place) places.push(m.place);
      else if (matches(m.lines.map(text).join("\n"))) return m.lines.map(text);
    }
  };
  h.send({ id, type: "open", columns: 44, rows: 20, target: "block:left", cwd: path.join(h.dir, "one") });
  const first = await h.next();
  assert.equal(first.lines.length, 20, "the first frame has the block's size");
  await until((s) => s.includes("a/one") && s.includes("A change"));
  h.send({ id, type: "key", key: "2" });
  await until((s) => s.includes("A bug"));
  folder = "two";
  await until((s) => s.includes("a/two") && s.includes("A bug"));
  assert.deepEqual(places.at(-1), { target: "block:left", cwd: path.join(h.dir, "two") });
  h.send({ id, type: "key", key: "q" });
  for (let m; !(m = await h.next()).quit;) assert.equal(m.error, undefined);
  assert.equal(await h.end(), 0);
});

test("rex_github_block.lua", { skip: !LUA && "no Lua on PATH" }, () => {
  const r = spawnSync(LUA, [path.join(__dirname, "rex_github_block_spec.lua"), path.join(ROOT, "rex_github_block.lua")], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /checks passed/);
});
