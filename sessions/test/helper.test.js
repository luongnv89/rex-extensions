"use strict";
// Runs helper.js as the block does, with a stand-in for rex and for mcc.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { world, id, typed, said, cost } = require("./fixtures.js");
const { resumeCommand, findRex, anchorOf } = require("../helper.js");

// Logs its arguments, and answers from the file "rex.json": what each API method returns,
// by the block it is about when that matters, and "fail", the commands and methods that fail.
const REX = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "rex.log"), JSON.stringify(args) + "\\n");
const { fail = [], ...api } = JSON.parse(fs.readFileSync(path.join(__dirname, "rex.json"), "utf8"));
if (fail.includes(args[0])) { console.error("Error: " + args[0] + " was refused"); process.exit(1); }
if (args[0] !== "api") process.exit(0);
const at = args.indexOf("-s") > 0 ? 4 : 2;
const [method, input] = [args[at], JSON.parse(args[at + 1])];
if (fail.includes(method)) { console.error("Error: " + method + " was refused"); process.exit(1); }
const answer = api[method] ?? {};
console.log(JSON.stringify(answer[input.block_id ?? input.queries?.[0] ?? args[3]] ?? answer));
`;
// Deletes the transcript in "delete", unless told to keep it.
const MCC = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
fs.appendFileSync(path.join(__dirname, "mcc.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const file = path.join(__dirname, "delete");
if (fs.existsSync(file)) fs.rmSync(fs.readFileSync(file, "utf8"));
else console.log("\\n◆ Clean transcripts\\n  ● nothing to delete (kept: 1 active in the last hour)");
`;

const SELF = "block:self", PANE = "block:pane";
const place = (block, session) => ({ results: [{ status: "resolved", target: { block_id: block, session_id: session, window_id: "window:" + session } }] });

async function start(t, rexAnswers = {}) {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const tool = (name, text) => { const file = w.write(path.join(w.dir, "bin", name), text); fs.chmodSync(file, 0o755); return file; };
  const rex = tool("rex", REX), mcc = tool("mcc", MCC);
  const answers = { "target.resolve": { [SELF]: place(SELF, "session:a"), [PANE]: place(PANE, "session:a") }, ...rexAnswers };
  w.write(path.join(w.dir, "bin", "rex.json"), JSON.stringify(answers));
  let child;
  const got = [];
  return {
    w, repo,
    log: (name) => { try { return fs.readFileSync(path.join(w.dir, "bin", name + ".log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } },
    doomed: (file) => w.write(path.join(w.dir, "bin", "delete"), file),
    // Starts the helper and opens a block on the project.
    async open(more = {}, flags = []) {
      child = spawn(process.execPath, [...flags, path.join(__dirname, "..", "helper.js")], { env: { ...process.env, REX_SESSIONS_REX: rex, MCC_BIN: mcc, REX_SERVER: "unix:///here" }, stdio: ["pipe", "pipe", "inherit"] });
      const exited = once(child, "exit");
      t.after(async () => { child.kill(); await exited; });
      let rest = "";
      child.stdout.on("data", (d) => { rest += d; for (let i; (i = rest.indexOf("\n")) >= 0; rest = rest.slice(i + 1)) got.push(JSON.parse(rest.slice(0, i))); });
      this.send({ type: "open", columns: 140, rows: 12, folder: repo, ...more });
      this.exited = exited;
    },
    send: (m) => child.stdin.write(JSON.stringify({ id: SELF, ...m }) + "\n"),
    press(...keys) { for (const key of keys) this.send({ type: "key", key }); },
    // Both presses of Delete, as far apart as a person's.
    async pressDelete() { this.press("x"); await sleep(1100); this.press("x"); },
    // Until `what` is so, for a while.
    async waits(check, what) {
      for (let i = 0; i < 400; i++) { if (check()) return; await sleep(20); }
      assert.fail("no " + what);
    },
    // The frame that says `what`, on however many rows.
    says(what) { return this.until((m) => m.lines && what.test(m.lines.map((l) => l.map((p) => (typeof p === "string" ? p : p[0])).join("").trim()).join(" ").replace(/ +/g, " ")), what); },
    end: () => child.stdin.end(),
    // The first message from now on, or one already here, that `matches`.
    async until(matches, what) {
      for (let i = 0; i < 400; i++) {
        const at = got.findIndex((m) => matches(m));
        if (at >= 0) return got.splice(0, at + 1).at(-1);
        await sleep(20);
      }
      assert.fail(`no ${what ?? matches}; last: ${JSON.stringify(got.at(-1))}`);
    },
    shows(what) { return this.until((m) => m.lines?.some((l) => what.test(l.map((p) => (typeof p === "string" ? p : p[0])).join(""))), what); },
  };
}
const splits = (h) => h.log("rex").filter((a) => a[0] === "split");
// The API calls of `method`, each as its input.
const calls = (h, method) => h.log("rex").filter((a) => a.at(-2) === method).map((a) => JSON.parse(a.at(-1)));
// What session.view says of a tab with `blocks` and the panel right of them, half the tab wide.
const pane = (block_id, label = "shell") => ({ block_id, label, creator_name: label === "shell" ? "com.superlogical.terminal" : "com.luongnv" });
const view = (...blocks) => ({
  session_id: "session:a",
  windows: [
    { layers: [{ kind: "tiled", blocks: [pane("block:elsewhere")] }] },
    { layers: [{ kind: "tiled", blocks: [...blocks, pane(SELF, "rex-sessions")], layout: { rect: [0, 0, 1, 1], split: { split_id: "split:root", direction: "horizontal", ratio: 0.5, before: { rect: [0, 0, 0.5, 1], block_id: PANE }, after: { rect: [0.5, 0, 0.5, 1], block_id: SELF } } } }] },
  ],
});
const talk = (cwd) => [typed(cwd, 0, "hello"), said(cwd, 1, "hi"), { type: "ai-title", aiTitle: "Say hello" }, cost(1)];
// A process that runs until the test ends, started in `block`.
function claude(t, block) {
  const env = { ...process.env, REX_SERVER: "unix:///spelled/another/way" };
  delete env.REX_BLOCK;
  if (block) env.REX_BLOCK = block;
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env, stdio: "ignore" });
  t.after(() => child.kill());
  return child.pid;
}

test("it shows the project's sessions, and the changes on refresh", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/Reading…/);
  const frame = await h.shows(/Say hello .*\[Resume\]/);
  assert.equal(frame.id, SELF);
  assert.equal(frame.state.sort, "time");
  h.w.transcript(h.w.claude, h.repo, 2, talk(h.repo));
  h.send({ type: "refresh" });
  await h.shows(/2 sessions/);
  h.press("/");
  assert.equal((await h.until((m) => m.ask)).ask.text, "");
  h.send({ type: "answer", text: "nope" });
  await h.shows(/No session matches/);
  h.press("q");
  assert.equal((await h.until((m) => m.quit)).quit, true);
  h.end();
  assert.deepEqual((await h.exited)[0], 0, "it ends with its stdin");
});

test("resume and fork open a split under the session's profile, in its folder", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  const src = path.join(h.repo, "src"), konal = h.w.profile("cus_konal");
  fs.mkdirSync(src);
  h.w.mcc(`[profiles.konal]\ndir = "${konal}"\n`);
  h.w.transcript(konal, src, 1, talk(src));
  await h.open();
  await h.shows(/konal/);
  h.press("f");
  await h.shows(/Forked under konal/);
  await sleep(1600);
  // A double click, and a key while it opens: one split.
  h.press("space", "space");
  await h.shows(/Resumed under konal/);
  h.press("space", "x");
  await h.shows(/Still busy with “Say hello”/);
  const split = ["split", "-s", SELF, "-b", SELF, "--split=left", "-c", src, "--json", "--", path.join(h.w.dir, "bin", "mcc"), "run", "--profile", "konal", "--", "--resume", id(1)];
  // This Rex doesn't say what is in the tab, so the panel is split, and keeps the right edge.
  assert.deepEqual(splits(h), [[...split, "--fork-session"], split]);
});

test("P5: resume and fork split the pane the panel was opened from, not the panel", { timeout: 20000 }, async (t) => {
  const h = await start(t, { "session.view": view(pane("block:first"), pane(PANE)) });
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open({ opener: PANE });
  await h.shows(/Say hello/);
  h.press("f");
  await h.shows(/Forked under default, in a new split/);
  await sleep(1600);
  h.press("space");
  await h.shows(/Resumed under default, in a new split/);
  assert.deepEqual(splits(h).map((a) => a.slice(1, 6)), Array(2).fill(["-s", SELF, "-b", PANE, "--split=right"]));
});

test("P5: with its pane gone, another terminal of the tab is split, and the panel only when there's none", () => {
  const anchor = (opener, ...blocks) => Object.values(anchorOf(view(...blocks), SELF, opener)).join(" ");
  const mcc = pane("block:mcc", "rex-mcc"), github = pane("block:github", "rex-github"), other = pane("block:chart", "chart");
  assert.equal(anchor(PANE, github, pane("block:first"), pane(PANE)), PANE + " right", "the opener");
  assert.equal(anchor(PANE, github, other, pane("block:first"), pane("block:second")), "block:first right", "the first other terminal");
  // A panel that is a terminal, as rex-github is.
  assert.equal(anchor("block:github", { ...github, creator_name: "com.superlogical.terminal" }, pane("block:first")), "block:first right", "opened from another panel");
  assert.equal(anchor("block:elsewhere", pane("block:first")), "block:first right", "an opener that is in another tab now");
  assert.equal(anchor("block:chart", other), "block:chart right", "one that isn't a terminal");
  assert.equal(anchor(PANE, github, mcc, other), SELF + " left", "no terminal");
  assert.equal(anchor(PANE), SELF + " left", "nothing else in the tab");
  assert.equal(anchor(undefined, { block_id: "block:bare", creator_name: "com.superlogical.terminal" }), "block:bare right", "a pane without a label");
  assert.deepEqual(anchorOf(null, SELF, PANE), { block: SELF, side: "left" }, "a tab that can't be read");
});

test("a session is busy in every open tab, and a fork is held a moment too", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/Say hello/);
  const other = { id: "block:other" };
  h.send({ ...other, type: "open", columns: 140, rows: 12, folder: h.repo });
  await h.until((m) => m.id === "block:other" && JSON.stringify(m.lines ?? "").includes("Say hello"), "the other block's list");
  h.press("f", "f");
  await h.shows(/Forked under default/);
  h.press("f");
  await h.shows(/Still busy/);
  await sleep(1600);
  h.press("space");
  h.send({ ...other, type: "key", key: "space" });
  await h.until((m) => m.id === "block:other" && JSON.stringify(m.lines ?? "").includes("Still busy"), "the other block's note");
  await h.until((m) => m.id === SELF && JSON.stringify(m.lines ?? "").includes("Resumed under default"), "resumed");
  // Once it shows as live, it can be focused at once.
  h.w.running(h.w.claude, claude(t, PANE), { sessionId: id(1), cwd: h.repo });
  h.send({ type: "refresh" });
  await h.until((m) => m.id === SELF && JSON.stringify(m.lines ?? "").includes("[Focus]"), "live");
  h.press("space");
  while (!h.log("rex").some((a) => a[0] === "focus")) await sleep(20);
  assert.equal(splits(h).length, 2);
});

test("one that started meanwhile isn't resumed", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/\[Resume\]/);
  h.w.running(h.w.claude, claude(t), { sessionId: id(1), cwd: h.repo });
  h.press("space");
  await h.shows(/is running already/);
  await h.shows(/\[Focus\]/);
  assert.deepEqual(splits(h), []);
});

test("details that can't be drawn leave the list, in every block", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/Say hello/);
  h.send({ id: "block:other", type: "open", columns: 90, rows: 9, folder: h.repo });
  await h.until((m) => m.id === "block:other" && JSON.stringify(m.lines ?? "").includes("Say hello"), "the other block's list");
  h.press("enter");
  await h.shows(/Overview/);
  // No block is this wide: the rule under the tabs can't be drawn.
  h.send({ type: "resize", columns: -5, rows: 12 });
  await h.until((m) => m.state && m.state.open === null, "the details closed, so a restart doesn't open them again");
  h.send({ type: "resize", columns: 140, rows: 12 });
  await h.shows(/Can't show this/);
  h.press("r");
  await h.shows(/Say hello .*\[Resume\]/);
  h.send({ id: "block:other", type: "key", key: "t" });
  await h.until((m) => m.id === "block:other" && m.lines, "the other block");
});

test("a session whose folder is gone, or that Rex refuses, says so", { timeout: 20000 }, async (t) => {
  const h = await start(t, { fail: ["split"] });
  const gone = path.join(h.repo, "gone");
  h.w.transcript(h.w.claude, gone, 1, talk(gone));
  await h.open();
  await h.shows(/Say hello/);
  h.press("space");
  await h.shows(/its folder is gone/);
  fs.mkdirSync(gone);
  h.press("space");
  await h.shows(/Can't open a split: split was refused/);
});

test("focus goes to the pane the session runs in", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  h.w.running(h.w.claude, claude(t, PANE), { sessionId: id(1), cwd: h.repo });
  await h.open();
  await h.shows(/\[Focus\]/);
  h.press("space");
  while (!h.log("rex").some((a) => a[0] === "focus")) await sleep(20);
  assert.deepEqual(h.log("rex").find((a) => a[0] === "focus"), ["focus", "-s", "session:a", PANE]);
});

test("a pane in another Rex session is shown there, or named", { timeout: 20000 }, async (t) => {
  // Its process doesn't say which pane it's in, so every terminal is asked. The terminal
  // knows only the program that started it: here, this test.
  const terminal = { block_id: PANE, creator_name: "com.superlogical.terminal" };
  const pid = claude(t);
  const h = await start(t, {
    fail: ["do"],
    "target.resolve": { [SELF]: place(SELF, "session:a"), [PANE]: place(PANE, "session:b") },
    "session.list": { sessions: [{ session_id: "session:a", label: "here" }, { session_id: "session:b", label: "there" }] },
    "session.view": { "session:a": { windows: [] }, "session:b": { windows: [{ layers: [{ blocks: [{ ...terminal, block_id: "block:idle" }, terminal, { block_id: "block:x", creator_name: "other" }] }] }] } },
    "block.method": { "block:idle": { foreground: { pid: 1 } }, [PANE]: { foreground: { pid: 999999 }, ancestors: [{ pid: process.pid }] } },
  });
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  h.w.running(h.w.claude, pid, { sessionId: id(1), cwd: h.repo });
  await h.open();
  await h.shows(/\[Focus\]/);
  h.press("space");
  await h.shows(/in the Rex session “there”/);
  const did = h.log("rex");
  assert.deepEqual(did.find((a) => a[0] === "focus"), ["focus", "-s", "session:b", PANE]);
  assert.deepEqual(did.find((a) => a[0] === "do"), ["do", "session.select", "session_id=session:b", "window_id=window:session:b"]);
});

test("a live session outside Rex, or one that ended, says so", { timeout: 20000 }, async (t) => {
  const h = await start(t, { "session.list": { sessions: [] } });
  const pid = claude(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  h.w.running(h.w.claude, pid, { sessionId: id(1), cwd: h.repo, entrypoint: "claude-desktop" });
  await h.open();
  await h.shows(/\[Focus\]/);
  h.press("space");
  await h.shows(/runs outside this Rex, in the Claude app/);
  fs.rmSync(path.join(h.w.claude, "sessions", pid + ".json"));
  h.press("space");
  await h.shows(/has ended/);
  await h.shows(/\[Resume\]/);
});

test("delete goes through mcc, and only the transcript says whether it did", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  const file = h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/Say hello/);
  await h.pressDelete();
  await h.shows(/mcc kept it: 1 active in the last hour/);
  h.doomed(file);
  await h.pressDelete();
  await h.shows(/Deleted “Say hello”/);
  await h.shows(/Say hello .*prompts only/);
  const clean = ["transcripts", "clean", "--session", id(1), "--account", "default", "--yes", "--no-color"];
  assert.deepEqual(h.log("mcc"), [clean, clean]);
});

test("a session that profiles share is deleted for all of them", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  const other = h.w.profile("other");
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  fs.symlinkSync(path.join(h.w.claude, "projects"), path.join(other, "projects"));
  await h.open();
  await h.shows(/Say hello/);
  await h.pressDelete();
  await h.shows(/mcc kept it/);
  assert.deepEqual(h.log("mcc")[0].slice(4, -2), ["--account", "default", "--account", "other"]);
  await sleep(500); // the sessions are read again after a delete
  h.w.running(other, claude(t), { sessionId: id(1), cwd: h.repo });
  await h.pressDelete();
  await h.shows(/is running: it can't be deleted/);
  assert.equal(h.log("mcc").length, 1, "and not while one of them runs it");
});

test("a session that started meanwhile isn't deleted", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/\[Resume\]/);
  h.w.running(h.w.claude, claude(t), { sessionId: id(1), cwd: h.repo });
  await h.pressDelete();
  await h.shows(/is running: it can't be deleted/);
  assert.deepEqual(h.log("mcc"), []);
});

// In a panel, and in the narrowest table, which has the note on the row of "1–1 of 1".
for (const [columns, title] of [[36, "word ".repeat(80)], [36, "x".repeat(400)], [36, "日本語 ".repeat(100)], [60, "word ".repeat(80)], [60, "日本語".repeat(133)]]) {
  test(`a note says what happened to a session with a long title, ${title.slice(0, 5)}… at ${columns} columns`, { timeout: 30000 }, async (t) => {
    const h = await start(t, { "session.list": { sessions: [] } });
    const file = h.w.transcript(h.w.claude, h.repo, 1, [typed(h.repo, 0, "hello"), said(h.repo, 1, "hi"), { type: "ai-title", aiTitle: title }, cost(1)]);
    const pid = claude(t), run = () => h.w.running(h.w.claude, pid, { sessionId: id(1), cwd: h.repo, entrypoint: "claude-desktop" });
    const ends = () => fs.rmSync(path.join(h.w.claude, "sessions", pid + ".json"));
    const name = "“" + title.slice(0, 3) + "[^”]*…”";
    await h.open({ columns, rows: 30 });
    await h.shows(/\[Resume\]/);
    h.press("f");
    await h.says(/Forked under default, in a new split\./);
    h.press("f");
    await h.says(new RegExp(`Still busy with ${name}\\. Try again in a moment\\.`));
    await sleep(1600);
    run();
    await h.pressDelete();
    await h.says(new RegExp(name + " is running: it can't be deleted\\."));
    await h.shows(/\[Focus\]/);
    h.press("space");
    await h.says(new RegExp(`${name} runs outside this Rex, in the Claude app \\(process ${pid}\\)\\.`));
    ends();
    h.press("space");
    await h.says(new RegExp(name + " has ended\\."));
    await h.shows(/\[Resume\]/);
    run();
    h.press("space");
    await h.says(new RegExp(name + " is running already\\."));
    await h.shows(/\[Focus\]/);
    ends();
    h.send({ type: "refresh" });
    await h.shows(/\[Resume\]/);
    h.doomed(file);
    await h.pressDelete();
    await h.says(new RegExp(`Deleting ${name}…`));
    await h.says(new RegExp(`Deleted ${name}\\.`));
  });
}

test("enter opens a session's details, and its records", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open({ rows: 40 });
  await h.shows(/Say hello/);
  h.press("enter");
  await h.shows(new RegExp("ID +" + id(1)));
  h.press("3");
  await h.shows(/^ {2}hello/);
  h.press("6");
  const { state } = await h.shows(/page 1 of 1 · 4 records/);
  assert.deepEqual([state.tab, state.open.startsWith(id(1))], [5, true], "what a restart opens again");
});

test("the panel is fitted to its width when it opens, and a drag of its border is kept", { timeout: 20000 }, async (t) => {
  const h = await start(t, { "session.view": view(pane(PANE)), "block.method": { columns: 98 } });
  await h.open({ columns: 98 });
  await h.waits(() => calls(h, "session.resize_pane").length, "move of the border");
  const { ratio, ...move } = calls(h, "session.resize_pane")[0];
  assert.deepEqual(move, { session_id: "session:a", direction: "horizontal", before_block_id: PANE, after_block_id: SELF });
  assert.ok(Math.abs(ratio - 0.81) < 0.01, "38 of the tab's 200 columns: " + ratio);
  h.send({ type: "resize", columns: 36, rows: 12 });
  // The stand-in's border never moves. Once the fit is over, another place for it is a drag.
  await h.waits(() => calls(h, "session.view").length > 1, "look after the fit");
  await sleep(1000);
  const dragged = view(pane(PANE));
  dragged.windows[1].layers[0].layout.split.ratio = 0.7;
  h.w.write(path.join(h.w.dir, "bin", "rex.json"), JSON.stringify({ "session.view": dragged }));
  h.send({ type: "resize", columns: 48, rows: 12 });
  const kept = path.join(h.w.env.XDG_STATE_HOME, "rex-sessions", "width");
  await h.waits(() => fs.existsSync(kept), "width kept");
  assert.equal(fs.readFileSync(kept, "utf8"), "48");
});

// Opens a panel that has its width already, and gives the number of looks at the tab once the fit
// is over. Then another pane is in the tab, with the border where it was.
async function fitted(h, flags) {
  await h.open({ columns: 36, opener: PANE }, flags);
  await h.shows(/Say hello/);
  await h.waits(() => calls(h, "session.view").length === 2, "end of the fit");
  await sleep(300);
  h.w.write(path.join(h.w.dir, "bin", "rex.json"), JSON.stringify({ "session.view": view(pane(PANE), pane("block:new")) }));
}

test("P7: the tab is looked at twice after a fork, 2 seconds apart", { timeout: 20000 }, async (t) => {
  const h = await start(t, { "session.view": view(pane(PANE)) });
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await fitted(h);
  h.press("f");
  await h.shows(/Forked under default/);
  await h.waits(() => calls(h, "session.view").length === 4, "first look, after the one for the pane to split");
  await sleep(1000);
  assert.equal(calls(h, "session.view").length, 4, "the second comes later");
  await h.waits(() => calls(h, "session.view").length === 5, "second look");
});

test("P7: the tab is looked at on the timer too", { timeout: 20000 }, async (t) => {
  const h = await start(t, { "session.view": view(pane(PANE)) });
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  // The timer's 30 seconds take 3 here.
  await fitted(h, ["-r", h.w.write(path.join(h.w.dir, "bin", "fast.js"), "const real = setInterval; globalThis.setInterval = (work, ms) => real(work, ms / 10);")]);
  await h.waits(() => calls(h, "session.view").length > 2, "look with nothing pressed");
});

for (const fails of ["session.view", "session.resize_pane"]) {
  test(`P4: the list shows and keys work while ${fails} fails`, { timeout: 20000 }, async (t) => {
    const h = await start(t, { fail: [fails], "session.view": view(pane(PANE)), "block.method": { columns: 98 } });
    h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
    await h.open({ columns: 98 });
    await h.shows(/Say hello/);
    await h.waits(() => h.log("rex").some((a) => a.at(-2) === fails), "call of " + fails);
    h.press("enter");
    await h.shows(/Overview/);
    h.press("escape");
    await h.shows(/Say hello .*\[Resume\]/);
    await sleep(3000);
    h.press("t");
    const { lines } = await h.shows(/Status: live/);
    assert.doesNotMatch(JSON.stringify(lines), /refused|Can't|rex/, "nothing about it on the screen");
    assert.ok(calls(h, "session.view").length <= 4 && calls(h, "session.resize_pane").length <= 1, "it isn't tried over and over");
  });
}

test("copy sends the full ID", { timeout: 20000 }, async (t) => {
  const h = await start(t);
  h.w.transcript(h.w.claude, h.repo, 1, talk(h.repo));
  await h.open();
  await h.shows(/Say hello/);
  h.press("c");
  assert.equal((await h.until((m) => m.copy)).copy, id(1));
});

test("rex is found without REX_BIN_DIR and with a PATH that doesn't have it", (t) => {
  const w = world(t);
  const tool = (...at) => { const file = w.write(path.join(w.dir, ...at, "rex"), ""); fs.chmodSync(file, 0o755); return file; };
  const none = path.join(w.dir, "none"), home = process.env.HOME;
  t.after(() => { process.env.HOME = home; });
  process.env.HOME = path.join(w.dir, "mac");
  assert.equal(findRex({ PATH: none }), "rex", "nowhere");
  const app = tool("mac", "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS");
  assert.equal(findRex({ PATH: none }), app, "the app's");
  assert.equal(findRex({ PATH: none, REX_BIN_DIR: none }), app, "a REX_BIN_DIR without it");
  const onPath = tool("path");
  assert.equal(findRex({ PATH: none + path.delimiter + path.dirname(onPath) }), onPath);
  const given = tool("given");
  assert.equal(findRex({ PATH: path.dirname(onPath), REX_BIN_DIR: path.dirname(given) }), given);
  assert.equal(findRex({ REX_SESSIONS_REX: "/my/rex", REX_BIN_DIR: path.dirname(given) }), "/my/rex");
});

test("the command that resumes a session, with and without mcc", () => {
  const s = { id: "I", profile: "work", dir: "/w", mcc: true };
  assert.deepEqual(resumeCommand(s, false, "/bin/mcc"), ["/bin/mcc", "run", "--profile", "work", "--", "--resume", "I"]);
  assert.deepEqual(resumeCommand({ ...s, mcc: false }, true, "/bin/mcc"), ["env", "CLAUDE_CONFIG_DIR=/w", "claude", "--resume", "I", "--fork-session"], "a profile mcc doesn't know");
  assert.deepEqual(resumeCommand({ ...s, profile: "default" }, false, null), ["claude", "--resume", "I"]);});
