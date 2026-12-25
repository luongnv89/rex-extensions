#!/usr/bin/env node
// Runs what is behind the Rex blocks (rex_sessions_block.lua): one view for each open
// block. A Lua plugin can keep only one command running, so this is the one for them all.
//
// Both ways, one JSON object a line. From the block on stdin:
//   { id, type: "open", columns, rows, folder, opener, state }   show the sessions of folder's
//                                  project, in the panel opened from the pane `opener`
//   { id, type: "close" }
//   { id, type: "resize", columns, rows } | { id, type: "key", key } | { id, type: "click", x, y }
//   { id, type: "wheel", dy } | { id, type: "answer", text } | { id, type: "refresh" }
// To the block on stdout: { id, lines, state }, { id, ask } for a prompt, { id, copy } for the
// clipboard and { id, quit: true }.
// When stdin ends, so does it.
"use strict";
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const reader = require("./reader.js");
const { View, nameOf, RED, GREEN, YELLOW } = require("./view.js");
const { fit } = require("./text.js");
const { Width, blocksOf, windowOf } = require("./width.js");

// How often the sessions are read again by themselves, only what changed, and the panes of the
// panel's tab looked at.
const EVERY_MS = 30000;
const TERMINAL = "com.superlogical.terminal";

// The first of `dirs` with the command `name`, as a path to it, or null.
function find(name, dirs) {
  for (const dir of dirs.filter(Boolean)) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return null;
}
const onPath = (env) => (env.PATH || "").split(path.delimiter);

// The rex command: $REX_SESSIONS_REX, else the one in $REX_BIN_DIR, on PATH or of the Rex app on
// macOS. Rex sets REX_BIN_DIR in its terminals, but not always for what a plugin starts, and the
// login shell's PATH doesn't have it.
const APP = ["Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS"];
const findRex = (env = process.env) => env.REX_SESSIONS_REX || (find("rex", [env.REX_BIN_DIR, ...onPath(env), path.join(reader.home(), ...APP)]) ?? "rex");
const REX = findRex();

const say = (message) => process.stdout.write(JSON.stringify(message) + "\n");

// Runs a command. Resolves whatever its exit code; `missing` when it isn't there.
const run = (cmd, args, timeout = 10000) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: "utf8", timeout, maxBuffer: 32 << 20, env: { ...process.env, NO_COLOR: "1" } }, (error, stdout, stderr) =>
    resolve({ ok: !error, missing: error?.code === "ENOENT", stdout: stdout ?? "", stderr: stderr ?? "", output: `${stdout ?? ""}\n${stderr ?? ""}` }));
});

// A command's own words for why it failed, in one line.
const why = (r, name) => (r.missing ? `can't find the ${name} command` : reader.clean(r.output.split("\n").map((l) => l.trim()).find((l) => /error|fail|can't|cannot|refus/i.test(l)) ?? r.stderr) || name + " failed").replace(/^error:\s*/i, "");

// A session's name in a note, cut to leave room for the words that say what happened: the longest
// note takes three rows of a panel then. The list and the details show all of it.
const NAME = 24;
const called = (s) => `“${fit(reader.clean(nameOf(s)), NAME)}”`;

// ── Rex ─────────────────────────────────────────────────────────────────────

// Calls Rex's API, in the session holding `scope` when there is one. null when it fails.
async function api(method, args, scope) {
  const r = await run(REX, ["api", "call", ...(scope ? ["-s", scope] : []), method, JSON.stringify(args)]);
  if (!r.ok) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// Where a block is: { block_id, session_id, window_id }, or null when it's gone.
async function locate(block) {
  const found = (await api("target.resolve", { queries: [block], kinds: ["block"] }))?.results?.[0];
  return found?.status === "resolved" ? found.target : null;
}

// The pane a process was started in, from its environment.
async function paneOf(pid) {
  let env;
  try { env = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").join("\n"); } catch { env = (await run("ps", ["eww", "-o", "command=", "-p", String(pid)])).stdout.replace(/ (?=[A-Za-z_]\w*=)/g, "\n"); }
  // The last one: a prompt on its command line comes before. One of another Rex server isn't found here.
  const block = [...env.matchAll(/^REX_BLOCK=(block:[\w-]+)\s*$/gm)].at(-1)?.[1];
  return block ? locate(block) : null;
}

// The pane a process runs in, by asking every terminal what runs there. A terminal knows its
// shell and the program in front, which can be one that started the process, such as mcc.
async function searchPanes(pid) {
  const parents = new Map((await run("ps", ["-A", "-o", "pid=,ppid="])).stdout.split("\n").map((l) => l.trim().split(/\s+/).map(Number)));
  const line = new Set();
  for (let at = pid; at > 1 && !line.has(at); at = parents.get(at)) line.add(at);
  const sessions = (await api("session.list", {}))?.sessions ?? [];
  const views = await Promise.all(sessions.map((s) => api("session.view", {}, s.session_id)));
  const terminals = views.flatMap((v, i) => (v?.windows ?? []).flatMap((w) => (w.layers ?? []).flatMap((l) => l.blocks ?? [])).filter((b) => b.creator_name === TERMINAL).map((b) => [b.block_id, sessions[i].session_id]));
  const has = await Promise.all(terminals.map(async ([block_id, session]) => {
    const p = await api("block.method", { block_id, method: "process", args: {} }, session);
    return [p?.foreground, p?.child, ...(p?.ancestors ?? [])].some((one) => line.has(one?.pid));
  }));
  const at = has.indexOf(true);
  return at < 0 ? null : locate(terminals[at][0]);
}

// Where a session opens, as { block, side }: right of the pane the panel was opened from, else
// of another terminal in the tab, never of a panel, which is too narrow. With neither, left of
// this panel, which so keeps the tab's right edge.
function anchorOf(view, panel, opener) {
  const others = blocksOf(windowOf(view, panel)).filter((b) => b.block_id !== panel && !b.label?.startsWith("rex-"));
  const pane = others.find((b) => b.block_id === opener) ?? others.find((b) => b.creator_name === TERMINAL);
  return pane ? { block: pane.block_id, side: "right" } : { block: panel, side: "left" };
}

// ── mcc ─────────────────────────────────────────────────────────────────────

// The mcc binary: $MCC_BIN, else PATH, else the places mcc's installers use.
function findMcc(env = process.env) {
  if (env.MCC_BIN) return env.MCC_BIN;
  return find("mcc", [...onPath(env), path.join(reader.home(), ".local", "bin"), path.join(reader.home(), ".cargo", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]);
}

// The command that opens a session again under its own profile, or a copy of it.
function resumeCommand(s, fork, mcc = findMcc()) {
  const args = ["--resume", s.id, ...(fork ? ["--fork-session"] : [])];
  if (mcc && s.mcc) return [mcc, "run", "--profile", s.profile, "--", ...args];
  return s.profile === "default" ? ["claude", ...args] : ["env", "CLAUDE_CONFIG_DIR=" + s.dir, "claude", ...args];
}

// ── Blocks ──────────────────────────────────────────────────────────────────

const blocks = new Map(); // block ID → Block
// Sessions something is being done with, in any block, and until when: a second press, or
// one in another block, would do it twice. A resumed one counts until it shows as live.
const busy = new Map();
const RESUMED_MS = 10000, FORKED_MS = 1500;

class Block {
  constructor({ id, folder, opener, columns, rows, state }) {
    this.id = id;
    this.folder = folder;
    this.opener = opener;
    this.view = new View({
      draw: () => this.draw(),
      refresh: () => this.refresh(),
      ask: (ask) => this.say({ ask }),
      act: (what, s) => this.guard(() => this.act(what, s)),
      open: (s) => this.guard(async () => this.view.setDetail(s.key, await reader.detail(s))),
      page: (s, n) => this.guard(async () => this.view.setPage(s.key, n, await reader.records(s.file, n).catch((e) => ({ error: e.message })))),
      quit: () => this.say({ quit: true }),
    }, { columns, rows, state });
    this.width = new Width({ api, block: id, columns: () => this.view.columns });
    this.timer = setInterval(() => { this.refresh(false, false); this.width.look(); }, EVERY_MS);
    this.draw();
    this.refresh();
    this.width.resized();
  }

  close() { this.closed = true; this.width.close(); clearInterval(this.timer); clearTimeout(this.soon); }
  say(message) { if (!this.closed) say({ id: this.id, ...message }); }

  // Sends the frame, once for everything that changed in one go and only when it's another.
  draw() {
    if (this.drawing) return;
    this.drawing = setImmediate(() => {
      this.drawing = null;
      let lines;
      try { lines = this.view.frame(); } catch (e) {
        // Not the details again, here or after a restart. What says so is simple enough to draw.
        this.view.setBroken("Can't show this: " + e.message);
        lines = this.view.frame();
      }
      const next = { lines, state: this.view.state };
      const text = JSON.stringify(next);
      if (text !== this.sent) this.say(next);
      this.sent = text;
    });
  }

  // What goes wrong in one block is shown there, and leaves the others alone.
  async guard(work) {
    try { return await work(); } catch (e) { this.view.setError(e.message); }
  }

  // Reads the sessions again. `told` says so on the screen. One that `must` happen, while the
  // sessions are being read already, starts after that: what changed may have been read before.
  async refresh(told = true, must = true) {
    if (told) this.view.setReading();
    if (this.reading) { this.again ||= must; return; }
    this.reading = true;
    await this.guard(async () => {
      const scan = await reader.scan(this.folder);
      if (this.closed) return;
      this.view.setScan(scan);
    });
    this.reading = false;
    if (this.again && !this.closed) { this.again = false; await this.refresh(false); }
  }

  // Whether the session runs now, asked again: the list can be half a minute old.
  async isLive(s) {
    const all = (await reader.profiles()).filter((p) => reader.storeOf(p.dir) === s.store);
    const live = await Promise.all(all.map((p) => reader.live(p.dir)));
    return live.flat().find((l) => l.sessionId === s.id) ?? null;
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  async act(what, s) {
    if (what === "copy") return this.copy(s);
    const until = busy.get(s.id) ?? 0;
    if (until > Date.now() && !(until < Infinity && s.status === "live")) return this.view.note(`Still busy with ${called(s)}. Try again in a moment.`, YELLOW);
    busy.set(s.id, Infinity);
    let hold = 0;
    try { hold = (await this[what](s)) || 0; } finally {
      if (hold) busy.set(s.id, Date.now() + hold);
      else busy.delete(s.id);
    }
  }

  copy(s) {
    this.say({ copy: s.id });
    this.view.note("Copied " + s.id, GREEN);
  }

  async focus(s) {
    const live = await this.isLive(s);
    if (!live) { this.view.note(`${called(s)} has ended.`, YELLOW); this.refresh(); return; }
    const pane = (await paneOf(live.pid)) ?? (await searchPanes(live.pid));
    if (!pane) return this.view.note(`${called(s)} runs outside this Rex${live.entrypoint === "claude-desktop" ? ", in the Claude app" : ""} (process ${live.pid}).`, YELLOW);
    const r = await run(REX, ["focus", "-s", pane.session_id, pane.block_id]);
    if (!r.ok) return this.view.note("Can't go to its pane: " + why(r, "rex"), RED);
    if ((await locate(this.id))?.session_id === pane.session_id) return;
    // Its pane is in another Rex session, which only the app can show.
    const shown = await run(REX, ["do", "session.select", "session_id=" + pane.session_id, "window_id=" + pane.window_id]);
    if (shown.ok) return;
    const name = (await api("session.list", {}))?.sessions?.find((one) => one.session_id === pane.session_id)?.label;
    this.view.note(`It's in the Rex session “${name ?? pane.session_id}”, now on its pane. Switch there to see it.`, YELLOW);
  }

  // Both return how long the session stays busy after.
  resume(s) { return this.open(s, false); }
  fork(s) { return this.open(s, true); }

  async open(s, fork) {
    if (!fork && (await this.isLive(s))) { this.view.note(`${called(s)} is running already.`, YELLOW); this.refresh(); return 0; }
    // Claude Code looks for a session among those of the folder it starts in.
    if (!s.folder || !fs.existsSync(s.folder)) { this.view.note(`Can't open it: its folder is gone (${s.folder}).`, RED); return 0; }
    const { block, side } = anchorOf(await api("session.view", {}, this.id), this.id, this.opener);
    const r = await run(REX, ["split", "-s", this.id, "-b", block, "--split=" + side, "-c", s.folder, "--json", "--", ...resumeCommand(s, fork)]);
    if (!r.ok) { this.view.note("Can't open a split: " + why(r, "rex"), RED); return 0; }
    this.view.note(`${fork ? "Forked" : "Resumed"} under ${s.profile}, in a new split.`, GREEN);
    this.width.split();
    // Claude Code needs a moment to say it runs.
    this.soon = setTimeout(() => this.refresh(false), 4000);
    return fork ? FORKED_MS : RESUMED_MS;
  }

  async delete(s) {
    if (await this.isLive(s)) { this.view.note(`${called(s)} is running: it can't be deleted.`, YELLOW); this.refresh(); return; }
    const mcc = findMcc();
    if (!mcc) return this.view.note("Can't delete it: mcc isn't installed.", RED);
    this.view.note(`Deleting ${called(s)}…`);
    // mcc deletes a session that profiles share only when it's told all of them.
    const r = await run(mcc, ["transcripts", "clean", "--session", s.id, ...s.accounts.flatMap((name) => ["--account", name]), "--yes", "--no-color"], 60000);
    // It ends well when it kept the session too, so only the file says what happened.
    if (!fs.existsSync(s.file)) this.view.note(`Deleted ${called(s)}.`, GREEN);
    else {
      const kept = r.output.match(/\bkept: ([^)\n]+)/)?.[1];
      this.view.note(kept ? `mcc kept it: ${kept}.` : "It wasn't deleted: " + (r.ok ? "mcc found nothing to delete." : why(r, "mcc")), RED);
    }
    this.refresh(false);
  }
}

function receive(m) {
  if (m.type === "open") {
    blocks.get(m.id)?.close();
    blocks.set(m.id, new Block(m));
    return;
  }
  const block = blocks.get(m.id);
  if (!block) return;
  const { view } = block;
  block.guard(() => {
    switch (m.type) {
      case "close": blocks.delete(m.id); return block.close();
      case "resize": block.width.resized(); return view.resize(m.columns, m.rows);
      case "key": return view.key(m.key);
      case "click": return view.click(m.x, m.y);
      case "wheel": return view.wheel(m.dy);
      case "answer": return view.answer(m.text ?? null);
      case "refresh": return block.refresh();
    }
  });
}

if (require.main === module) {
  process.stdout.on("error", () => process.exit(0)); // the plugin is gone
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    receive(m);
  }).on("close", () => process.exit(0));
}

module.exports = { resumeCommand, findMcc, findRex, anchorOf };
