"use strict";
// Finds and reads the Claude Code sessions of one project, in every mcc profile.
//
//   scan(folder)      every session of the project `folder` is in, with a summary of each
//   detail(session)   everything the detail view shows of one
//   records(file, …)  a transcript's raw records, a page at a time
//
// It only reads Claude Code's and mcc's files. What it writes is a small summary of each
// transcript, in its own state folder: a transcript that didn't change isn't read again,
// and the numbers are still there when Claude Code has deleted it.
const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Raise it when a summary gets a new field, so old ones are read again.
const VERSION = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Transcripts read at the same time.
const AT_ONCE = 4;

const home = () => process.env.HOME || os.homedir();
const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(home(), ".local", "state"), "rex-sessions");
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
const readJson = async (file) => json(await fsp.readFile(file, "utf8").catch(() => ""));
const names = (dir) => fsp.readdir(dir).catch(() => []);

// Resolves to stdout, or null when the command can't run or fails.
const run = (cmd, args, env = {}) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: "utf8", timeout: 10000, maxBuffer: 8 << 20, env: { ...process.env, ...env } },
    (error, stdout) => resolve(error ? null : stdout));
});

// Text as the screen can take it: no invisible characters, which can turn the text around,
// and no control characters. `clean` also puts it on one line.
const plain = (text) => String(text ?? "").replace(/\p{Cf}+/gu, "").replace(/\p{Cc}/gu, " ");
const clean = (text) => plain(text).replace(/\s+/g, " ").trim();

// ── Profiles ────────────────────────────────────────────────────────────────

// The profiles of mcc's config.toml, from "[profiles.NAME]" and its "dir". `mcc` says that
// mcc can start it by that name.
// `mcc list --json` says the same but looks every account up first, which takes seconds.
function parseProfiles(toml) {
  const out = [];
  let current = null;
  const value = (double, single, bare) => (double !== undefined ? json('"' + double + '"') ?? double : single ?? bare);
  for (const line of toml.split(/\r?\n/)) {
    const table = line.match(/^\s*\[\s*profiles\s*\.\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([\w-]+))\s*\]\s*(?:#.*)?$/);
    if (table) out.push(current = { name: value(table[1], table[2], table[3]), dir: null });
    else if (/^\s*\[/.test(line)) current = null;
    else if (current) {
      const dir = line.match(/^\s*dir\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/);
      if (dir) current.dir = value(dir[1], dir[2]);
    }
  }
  return out.filter((p) => p.dir).map((p) => ({ ...p, mcc: true }));
}

// Every Claude Code folder of this machine: the default profile's, those mcc knows, by
// mcc's names, and any other in mcc's folder, by the folder's name.
async function profiles() {
  const mcc = path.join(home(), ".mcc");
  const known = parseProfiles(await fsp.readFile(path.join(mcc, "config.toml"), "utf8").catch(() => ""));
  const list = [
    { name: "default", dir: path.join(home(), ".claude"), mcc: true },
    ...known.map((p) => ({ ...p, dir: p.dir.replace(/^~(?=\/|$)/, home()) })),
    ...(await names(path.join(mcc, "profiles"))).map((name) => ({ name, dir: path.join(mcc, "profiles", name), mcc: false })),
  ];
  const seen = new Set();
  return list.filter((p) => {
    const at = real(p.dir);
    if (seen.has(at) || !fs.existsSync(at)) return false;
    return seen.add(at);
  });
}

// ── Project ─────────────────────────────────────────────────────────────────

// The project `folder` is in: its git repo with every worktree, the main one first, or the
// folder itself outside git. `roots` has each folder as it is named and as it resolves.
async function project(folder) {
  const git = (...args) => run("git", ["-C", folder, ...args], { GIT_DIR: undefined, GIT_WORK_TREE: undefined });
  const [list, top] = await Promise.all([git("worktree", "list", "--porcelain"), git("rev-parse", "--show-toplevel")]);
  const trees = (list ?? "").split("\n\n")
    .filter((entry) => !/^bare$/m.test(entry))
    .map((entry) => entry.match(/^worktree (.+)$/m)?.[1])
    // Of a submodule, git names the folder in .git that holds it.
    .filter((tree) => tree && !/\/\.git(\/|$)/.test(tree));
  const own = top?.replace(/\n$/, "");
  if (own && !trees.includes(own)) trees.push(own);
  if (!trees.length) trees.push(path.resolve(folder));
  return { name: path.basename(trees[0]) || trees[0], root: trees[0], roots: [...new Set(trees.flatMap((t) => [t, real(t)]))] };
}

const inside = (roots, dir) => typeof dir === "string" && roots.some((r) => dir === r || dir.startsWith(r.endsWith("/") ? r : r + "/"));

// Claude Code's folder name for a project: every other character becomes a dash, so
// "a/b" and "a-b" get the same name. Only the folder inside a transcript tells them apart.
const encoded = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-");
// Names over 200 characters are cut, with a hash at the end.
const filedAs = (name, dir) => { const at = encoded(dir); return name === at || (at.length > 200 && name.startsWith(at.slice(0, 200))); };
const mayHold = (name, roots) => roots.some((root) => filedAs(name, root) || name.startsWith(encoded(root) + "-"));

// The folder a session belongs to, and can be resumed in: a session can move, as into a
// worktree, and its transcript is then filed under the new one.
const folderIn = (file, cwds) => cwds.find((dir) => filedAs(path.basename(path.dirname(file)), dir)) ?? cwds[0] ?? null;

// ── Transcripts ─────────────────────────────────────────────────────────────

// A number as it should be, or null: every one of them is counted with or drawn.
const number = (value) => (Number.isFinite(value) ? value : null);
const text = (value) => (typeof value === "string" ? value : null);

const blocksOf = (content) => (Array.isArray(content) ? content.filter(Boolean) : typeof content === "string" ? [{ type: "text", text: content }] : []);

// Commands that say nothing about what a session is for.
const PLUMBING = /^\/(clear|exit|quit|resume|login|model)\b/;

// What someone typed, without the tags Claude Code wraps it in, or null for text it made itself.
function promptText(raw) {
  const command = raw.match(/<command-name>\s*([^<]*?)\s*<\/command-name>/);
  if (command) {
    const args = raw.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim();
    return (args ? command[1] + " " + args : command[1]) || null;
  }
  const shell = raw.match(/<bash-input>([\s\S]*?)<\/bash-input>/);
  if (shell) return "! " + shell[1].trim();
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<\/?pasted_content\b[^>]*>/g, "").trim();
  return !text || /^<(local-command-|bash-std|task-notification|command-message)/.test(text) ? null : text;
}

// The prompt in a record, or null when it holds none.
function promptOf(r) {
  if (r.isSidechain) return null;
  let content;
  if (r.type === "attachment") {
    // Typed while Claude was working.
    const a = r.attachment;
    if (a?.type !== "queued_command" || a.commandMode !== "prompt" || a.origin?.kind !== "human") return null;
    content = a.prompt;
  } else {
    if (r.type !== "user" || r.isMeta || r.isCompactSummary || (r.origin && r.origin.kind !== "human")) return null;
    content = r.message?.content;
  }
  const blocks = blocksOf(content);
  if (blocks.some((b) => b.type === "tool_result")) return null;
  return promptText(blocks.map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : "")).filter(Boolean).join("\n"));
}

// What a tool was asked to do, in a few words.
function toolText(input) {
  if (!input || typeof input !== "object") return "";
  const text = input.description ?? input.command ?? input.file_path ?? input.pattern ?? input.query ?? input.url ?? input.skill ?? input.prompt ?? input.code;
  return clean(typeof text === "string" ? text.slice(0, 400) : Object.keys(input).length ? JSON.stringify(input).slice(0, 400) : "");
}

const resultText = (content) => clean(blocksOf(content).map((b) => b.text ?? "").join(" ").slice(0, 600).replace(/<\/?tool_use_error>/g, ""));

// A file's lines, a list for each part read of it. One longer than any text can be, or close
// to it, is left out: readline would throw where nothing can catch it.
const LONGEST = 64 << 20;
async function* linesOf(file) {
  let parts = [], size = 0; // the line that goes on in the next part
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
    const lines = [];
    let from = 0;
    for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, from)) {
      size += i - from;
      parts.push(chunk.subarray(from, i));
      if (size <= LONGEST) lines.push((parts.length > 1 ? Buffer.concat(parts) : parts[0]).toString("utf8"));
      parts = [];
      size = 0;
      from = i + 1;
    }
    size += chunk.length - from;
    if (size <= LONGEST) parts.push(chunk.subarray(from));
    else parts = [];
    yield lines;
  }
  if (size && size <= LONGEST) yield [Buffer.concat(parts).toString("utf8")];
}

// Reads a transcript. With `full`, also what only the detail view shows: every prompt,
// recap, tool call, error and turn. Returns null when it can't be read.
async function readTranscript(file, full = false) {
  const s = {
    cwds: [], start: null, end: null, version: null, entrypoint: null, branches: [], models: [], effort: null,
    prs: [], asked: 0, turns: 0, worked: 0, compactions: 0, errors: 0, tools: {}, skills: {}, edited: 0,
    firstPrompt: null, title: null, from: null, duration: null, cost: null, partial: false, added: null, removed: null, usage: {}, context: null,
  };
  const more = { prompts: [], recaps: [], trace: [], agents: {}, states: {} };
  const branches = new Set(), models = new Set(), cwds = new Set(), prs = new Map(), edited = new Set();
  const usage = new Map(); // message ID → its model and tokens: one message can take several records
  const calls = new Map(); // tool call ID → its entry in the trace
  let given, made, recorded = null;
  const step = (entry) => { if (full) more.trace.push(entry); return entry; };
  const used = (skill) => { s.skills[skill] = (s.skills[skill] || 0) + 1; };
  // A background agent's end is told in a note with its ID and state.
  const agentState = (text) => {
    if (!full || typeof text !== "string" || !text.includes("<task-notification>")) return;
    for (const [, id, state] of text.matchAll(/<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/g)) more.states[id] = state;
  };

  const read = (r) => {
    const at = r.timestamp ? Date.parse(r.timestamp) || null : null;
    if (at) {
      if (s.start === null || at < s.start) s.start = at;
      if (s.end === null || at > s.end) s.end = at;
    }
    if (typeof r.cwd === "string") cwds.add(r.cwd);
    if (text(r.gitBranch) && r.gitBranch !== "HEAD") branches.add(r.gitBranch);
    s.version = text(r.version) ?? s.version;
    s.entrypoint ??= text(r.entrypoint);

    const prompt = promptOf(r);
    if (prompt !== null) {
      s.asked++;
      if (!PLUMBING.test(prompt)) s.firstPrompt ??= clean(prompt.slice(0, 400));
      if (full) more.prompts.push({ at, text: prompt });
      step({ at, kind: "prompt", text: clean(prompt.slice(0, 400)) });
    }

    switch (r.type) {
      case "custom-title": given = r.customTitle; break;
      case "ai-title": made = r.aiTitle; break;
      case "pr-link": if (text(r.prUrl)) prs.set(r.prUrl, { number: r.prNumber, url: r.prUrl, repo: r.prRepository }); break;
      case "derived-from": if (r.sessions?.[0]?.id) s.from ??= { id: r.sessions[0].id, via: r.sessions[0].via ?? null }; break;
      case "cost-state": recorded = r; s.partial = false; break;
      case "api-request": if (r.querySource === "repl_main_thread") s.effort = text(r.params?.output_config?.effort) ?? s.effort; break;
      case "file-history-delta": if (r.trackingPath) edited.add(r.trackingPath); break;
      case "file-history-snapshot": for (const p of Object.keys(r.snapshot?.trackedFileBackups ?? {})) edited.add(p); break;
      case "queue-operation": agentState(r.content); break;
      case "system":
        if (r.subtype === "turn_duration") {
          s.turns++;
          s.worked += number(r.durationMs) ?? 0;
          step({ at, kind: "turn", ms: number(r.durationMs) ?? 0 });
        } else if (r.subtype === "away_summary") {
          if (full) more.recaps.push({ at, text: String(r.content ?? "") });
          step({ at, kind: "recap", text: clean(r.content) });
        } else if (r.subtype === "compact_boundary") {
          s.compactions++;
          step({ at, kind: "compact", text: "" });
        }
        break;
      case "assistant": {
        const m = r.message ?? {};
        if (text(m.model) && m.model !== "<synthetic>") {
          models.add(m.model);
          if (m.usage && m.id) {
            usage.set(m.id, { model: m.model, ...m.usage });
            if (!r.isSidechain) s.context = (number(m.usage.input_tokens) ?? 0) + (number(m.usage.cache_read_input_tokens) ?? 0) + (number(m.usage.cache_creation_input_tokens) ?? 0);
          }
          // Work since the last recorded cost, which is then too low.
          if (recorded) s.partial = true;
        }
        for (const b of blocksOf(m.content)) {
          if (b.type === "text" && clean(b.text)) step({ at, kind: "reply", text: clean(b.text.slice(0, 400)) });
          if (b.type !== "tool_use") continue;
          s.tools[b.name] = (s.tools[b.name] || 0) + 1;
          if (b.name === "Skill" && b.input?.skill) used(b.input.skill);
          const entry = step({ at, kind: "tool", name: b.name, text: toolText(b.input), ms: null });
          if (!full) continue;
          calls.set(b.id, entry);
          if (/^(Agent|Task)$/.test(b.name)) more.agents[b.id] = { type: b.input?.subagent_type ?? null, description: b.input?.description ?? null, model: b.input?.model ?? null };
        }
        break;
      }
      case "user":
        for (const b of blocksOf(r.message?.content)) {
          // The text of a skill started with "/" begins with its folder. One started by the
          // Skill tool is counted there.
          const skill = r.isMeta && !r.sourceToolUseID && b.type === "text" && b.text?.match(/^Base directory for this skill: (.+)$/m)?.[1];
          if (skill) used(path.basename(skill.trim()));
          if (b.type !== "tool_result") continue;
          if (b.is_error) s.errors++;
          const call = calls.get(b.tool_use_id);
          if (call?.at && at) call.ms = at - call.at;
          if (b.is_error) step({ at, kind: "error", name: call?.name ?? null, text: resultText(b.content) });
        }
        agentState(r.message?.content);
        break;
      case "attachment": agentState(r.attachment?.prompt); break;
    }
  };

  try {
    for await (const lines of linesOf(file)) {
      for (const line of lines) {
        // Copies of what was sent to the model, which nothing here needs.
        if (!line || line.startsWith('{"type":"api-request-blob"')) continue;
        const r = json(line); // the last line of a live session can be half written
        if (!r || typeof r !== "object") continue;
        // A record of a shape no one expected is left out, not the whole transcript.
        try { read(r); } catch {}
      }
    }
  } catch { return null; }

  Object.assign(s, { cwds: [...cwds], branches: [...branches], models: [...models], prs: [...prs.values()], edited: edited.size });
  s.title = clean(given || made) || null;
  if (recorded) {
    s.cost = number(recorded.totalCostUSD);
    s.duration = number(recorded.totalDuration);
    s.added = number(recorded.totalLinesAdded);
    s.removed = number(recorded.totalLinesRemoved);
  }
  if (recorded?.modelUsage && !s.partial) {
    // Claude Code's own totals, which count subagents too.
    for (const [model, u] of Object.entries(recorded.modelUsage)) {
      if (!u) continue;
      s.usage[model] = { input: number(u.inputTokens) ?? 0, output: number(u.outputTokens) ?? 0, cacheRead: number(u.cacheReadInputTokens) ?? 0, cacheWrite: number(u.cacheCreationInputTokens) ?? 0, cost: number(u.costUSD) };
    }
  } else {
    for (const u of usage.values()) {
      const t = s.usage[u.model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null };
      t.input += number(u.input_tokens) ?? 0;
      t.output += number(u.output_tokens) ?? 0;
      t.cacheRead += number(u.cache_read_input_tokens) ?? 0;
      t.cacheWrite += number(u.cache_creation_input_tokens) ?? 0;
    }
  }
  const span = s.start !== null ? s.end - s.start : null;
  if (s.duration === null || (s.partial && span > s.duration)) s.duration = span;
  return full ? { ...s, ...more } : s;
}

// The folder a transcript belongs to, reading no more of it than that takes: most are of the
// folder they were started in.
const placed = new Map(); // of transcripts that aren't the project's: file → size, time and folder
async function placeOf(file, stat) {
  const old = placed.get(file);
  if (old?.size === stat.size && old.mtime === stat.mtimeMs) return old.folder;
  const cwds = new Set();
  try {
    read: for await (const lines of linesOf(file)) {
      for (const line of lines) {
        const cwd = line.includes('"cwd"') ? json(line)?.cwd : null;
        if (typeof cwd !== "string") continue;
        cwds.add(cwd);
        if (filedAs(path.basename(path.dirname(file)), cwd)) break read;
      }
    }
  } catch { return null; }
  const folder = folderIn(file, [...cwds]);
  placed.set(file, { size: stat.size, mtime: stat.mtimeMs, folder });
  return folder;
}

// ── Summaries ───────────────────────────────────────────────────────────────

const hash = (text) => crypto.createHash("sha1").update(text).digest("hex").slice(0, 8);
// One small file for each transcript, named by its session and the folder of transcripts it's in.
const summaryFile = (id, store) => path.join(stateDir(), "summaries", `${id}-${hash(store)}.json`);
// Where a profile keeps its transcripts. Profiles can share one (`mcc share`).
const storeOf = (dir) => real(path.join(dir, "projects"));

async function keep(file, data) {
  const next = `${file}.${process.pid}.tmp`;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fsp.writeFile(next, JSON.stringify(data), { mode: 0o600 });
    await fsp.rename(next, file);
  } catch { await fsp.rm(next, { force: true }).catch(() => {}); } // the transcript is read again next time
}

// Every summary kept, by file name.
async function kept() {
  const dir = path.join(stateDir(), "summaries");
  const files = (await names(dir)).filter((n) => n.endsWith(".json"));
  return new Map(await Promise.all(files.map(async (n) => [path.join(dir, n), await readJson(path.join(dir, n))])));
}

// ── Prompt history and live sessions ────────────────────────────────────────

// Claude Code's own list of prompts, which outlives transcripts: session ID → its prompts here.
async function history(dir, roots) {
  const out = new Map();
  for (const line of (await fsp.readFile(path.join(dir, "history.jsonl"), "utf8").catch(() => "")).split("\n")) {
    const h = line ? json(line) : null;
    if (!h?.sessionId || !inside(roots, h.project)) continue;
    if (!out.has(h.sessionId)) out.set(h.sessionId, { cwd: h.project, prompts: [] });
    out.get(h.sessionId).prompts.push({ at: number(Number(h.timestamp)) || null, text: String(h.display ?? "").trim() });
  }
  return out;
}

// The Claude Code processes running now, from the file each one keeps in `sessions`.
async function live(dir) {
  const files = (await names(path.join(dir, "sessions"))).filter((n) => /^\d+\.json$/.test(n));
  const all = (await Promise.all(files.map((n) => readJson(path.join(dir, "sessions", n))))).filter((p) => p?.sessionId && Number.isInteger(p.pid));
  if (!all.length) return [];
  // A crash leaves the file behind, and another program can get the process ID later.
  const list = await run("ps", ["-o", "pid=,lstart=", "-p", all.map((p) => p.pid).join(",")], { TZ: "UTC", LC_ALL: "C" });
  const started = new Map((list ?? "").split("\n").map((l) => l.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean).map((m) => [Number(m[1]), m[2]]));
  // Only when both are dates: what Claude Code writes there differs by system.
  const other = (a, b) => { const x = Date.parse(a + " UTC"), y = Date.parse(b + " UTC"); return x && y && Math.abs(x - y) > 3000; };
  return all.filter((p) => {
    if (started.has(p.pid)) return !other(p.procStart, started.get(p.pid));
    if (list !== null) return false;
    // ps fails when none of them runs, and when there's no ps.
    try { process.kill(p.pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
  });
}

// ── Scan ────────────────────────────────────────────────────────────────────

// Runs `work` on each item, a few at a time.
async function each(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length) await work(queue.shift()); }));
}

// A session of which only its prompts, or only its process, is known.
const BLANK = {
  folder: null, cwds: [], start: null, end: null, version: null, entrypoint: null, branches: [], models: [], effort: null,
  prs: [], asked: 0, turns: 0, worked: 0, compactions: 0, errors: 0, tools: {}, skills: {}, edited: 0,
  firstPrompt: null, title: null, from: null, duration: null, cost: null, partial: false, added: null, removed: null, usage: {}, context: null,
  file: null, size: null, status: "prompts",
};

const projectFile = (root) => path.join(stateDir(), "projects", hash(root) + ".json");

// The project `folder` is in, with the folders of worktrees that are gone: the sessions that
// ran there are still its own. While something else is at such a path, it isn't counted.
async function withOldTrees(folder) {
  let here = await project(folder);
  if (!fs.existsSync(folder)) {
    // Opened in a worktree that is gone now.
    const dir = path.join(stateDir(), "projects");
    const all = await Promise.all((await names(dir)).filter((n) => n.endsWith(".json")).map((n) => readJson(path.join(dir, n))));
    const mine = all.find((p) => text(p?.root) && Array.isArray(p.roots) && fs.existsSync(p.root) && inside(p.roots.filter(text), folder));
    if (mine) here = await project(mine.root);
  }
  const file = projectFile(here.root);
  const known = await readJson(file);
  const had = Array.isArray(known?.roots) ? known.roots.filter(text) : [];
  const all = [...new Set([...here.roots, ...had])];
  if (all.length > 1 && all.length !== had.length) await keep(file, { root: here.root, roots: all });
  return { ...here, roots: all.filter((r) => here.roots.includes(r) || !fs.existsSync(r)) };
}

// Every session of the project `folder` is in, last active first. `status` is "live", "done"
// (ended, with its transcript), "prompts" (its transcript is gone) or "locked" (it's there and
// can't be read).
async function scan(folder) {
  const here = await withOldTrees(folder);
  const list = await profiles();
  const [summaries, past, now] = await Promise.all([
    kept(),
    Promise.all(list.map((p) => history(p.dir, here.roots))),
    Promise.all(list.map((p) => live(p.dir))),
  ]);
  // By store: a session is one of a store, whichever of its profiles ran it.
  const stores = new Map();
  list.forEach((p, i) => {
    const at = storeOf(p.dir);
    if (!stores.has(at)) stores.set(at, []);
    stores.get(at).push({ ...p, past: past[i], now: now[i] });
  });

  const found = new Map();
  const add = (id, store, data, owner) => {
    const sharing = stores.get(store) ?? [];
    // The profile that runs it, else the one that typed in it last.
    const last = (p) => p.past.get(id)?.prompts.at(-1)?.at ?? -1;
    const p = sharing.find((one) => one.now.some((l) => l.sessionId === id)) ?? [...sharing].sort((a, b) => last(b) - last(a))[0] ?? owner;
    const s = { ...BLANK, ...data, id, store, key: `${id} ${store}`, profile: p.name, dir: p.dir, mcc: p.mcc ?? false, accounts: sharing.map((one) => one.name) };
    found.set(s.key, s);
    return s;
  };

  const transcripts = [];
  for (const store of stores.keys()) {
    for (const name of (await names(store)).filter((n) => mayHold(n, here.roots))) {
      for (const f of await names(path.join(store, name))) {
        const id = f.endsWith(".jsonl") ? f.slice(0, -6) : "";
        if (UUID.test(id)) transcripts.push({ id, store, name, file: path.join(store, name, f) });
      }
    }
  }
  let reads = 0;
  await each(transcripts, async ({ id, store, name, file }) => {
    const at = summaryFile(id, store);
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) return;
    let entry = summaries.get(at);
    // One that can't be read any more has the size and time it had.
    const open = await fsp.access(file, fs.constants.R_OK).then(() => true, () => false);
    if (!open || entry?.v !== VERSION || entry.file !== file || entry.size !== stat.size || entry.mtime !== stat.mtimeMs) {
      const place = await placeOf(file, stat);
      if (place && !inside(here.roots, place)) return;
      const summary = await readTranscript(file).catch(() => null);
      if (!summary) {
        // Whose it is, only what was kept, the prompts or its folder's name can tell.
        const mine = entry?.summary ? inside(here.roots, folderIn(file, entry.summary.cwds)) : stores.get(store).some((p) => p.past.has(id)) || here.roots.some((r) => filedAs(name, r));
        if (mine) add(id, store, { ...entry?.summary, folder: entry?.summary ? folderIn(file, entry.summary.cwds) : null, file, size: stat.size, end: entry?.summary?.end ?? stat.mtimeMs, status: "locked" });
        return;
      }
      reads++;
      const p = stores.get(store)[0];
      entry = { v: VERSION, id, store, profile: p.name, dir: p.dir, file, size: stat.size, mtime: stat.mtimeMs, summary };
      if (summary.cwds.length) await keep(at, entry);
    }
    const place = folderIn(file, entry.summary.cwds);
    if (inside(here.roots, place)) add(id, store, { ...entry.summary, folder: place, file, size: stat.size, status: "done" });
  });

  // Every transcript there is, to tell one that is gone from one that moved to another project.
  const there = new Set();
  await each(stores.keys(), async (store) => {
    await each(await names(store), async (name) => {
      for (const f of await names(path.join(store, name))) if (f.endsWith(".jsonl")) there.add(`${f.slice(0, -6)} ${store}`);
    });
  });
  // Transcripts that were here once. Profiles can have started to share them since.
  for (const entry of [...summaries.values()].sort((a, b) => (b?.mtime ?? 0) - (a?.mtime ?? 0))) {
    if (!entry?.summary || !entry.store) continue;
    const store = real(entry.store), key = `${entry.id} ${store}`;
    if (found.has(key) || there.has(key)) continue;
    const place = folderIn(entry.file, entry.summary.cwds);
    if (inside(here.roots, place)) add(entry.id, store, { ...entry.summary, folder: place }, { name: entry.profile, dir: entry.dir });
  }

  for (const [store, sharing] of stores) {
    for (const p of sharing) {
      for (const [id, h] of p.past) {
        const key = `${id} ${store}`;
        if (!found.has(key) && there.has(key)) continue;
        const s = found.get(key) ?? add(id, store, { folder: h.cwd, cwds: [h.cwd] });
        s.typed = [...(s.typed ?? []), ...h.prompts].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
      }
      for (const l of p.now) {
        // One in which nothing was said yet has no transcript.
        const s = found.get(`${l.sessionId} ${store}`) ?? (inside(here.roots, l.cwd) ? add(l.sessionId, store, { folder: l.cwd, cwds: [l.cwd], start: number(l.startedAt), end: number(l.updatedAt) ?? number(l.startedAt) }) : null);
        if (!s) continue;
        s.status = "live";
        s.live = { pid: l.pid, state: l.status ?? null, entrypoint: l.entrypoint ?? null };
        s.title ??= clean(l.name) || null;
      }
    }
  }
  for (const s of found.values()) {
    if (!s.typed) continue;
    const texts = s.typed.map((p) => clean(p.text)).filter(Boolean), times = s.typed.map((p) => p.at).filter(Boolean);
    s.firstPrompt ??= texts.find((t) => !PLUMBING.test(t)) ?? texts[0] ?? null;
    if (s.asked) continue;
    s.asked = s.typed.length;
    s.start ??= times[0] ?? null;
    s.end ??= times.at(-1) ?? null;
    s.duration ??= s.end - s.start || null;
  }

  const sessions = [...found.values()].sort((a, b) => (b.end ?? 0) - (a.end ?? 0));
  return { project: here, sessions, reads };
}

// The numbers over all of a project's sessions.
function stats(sessions) {
  const priced = sessions.filter((s) => s.cost !== null);
  return {
    sessions: sessions.length,
    full: sessions.filter((s) => s.file && s.status !== "locked").length,
    live: sessions.filter((s) => s.status === "live").length,
    cost: priced.length ? priced.reduce((sum, s) => sum + s.cost, 0) : null,
    prs: new Set(sessions.flatMap((s) => s.prs.map((p) => p.url))).size,
  };
}

// ── Detail ──────────────────────────────────────────────────────────────────

// How many files are below a folder, and their size.
async function sizeOf(dir) {
  const total = { files: 0, bytes: 0 };
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const at = path.join(dir, e.name);
    const one = e.isDirectory() ? await sizeOf(at) : { files: 1, bytes: (await fsp.stat(at).catch(() => null))?.size ?? 0 };
    total.files += one.files;
    total.bytes += one.bytes;
  }
  return total;
}

// When a subagent's transcript starts and ends, from its two ends. Its first records can be
// copies from the session, so it starts with the first message.
async function ends(file) {
  const size = 64 << 10;
  let handle;
  try {
    handle = await fsp.open(file);
    const { size: length } = await handle.stat();
    const part = async (from) => {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(size), 0, size, from);
      return buffer.toString("utf8", 0, bytesRead);
    };
    const times = (text) => [...text.matchAll(/"timestamp":"([^"]+)"/g)].map((m) => Date.parse(m[1])).filter(Boolean);
    const head = await part(0);
    const message = head.split("\n").find((l) => /"type":"(user|assistant)"/.test(l));
    return { start: times(message ?? head)[0] ?? times(head)[0] ?? null, end: times(await part(Math.max(0, length - size))).at(-1) ?? null };
  } catch { return { start: null, end: null }; } finally { await handle?.close(); }
}

// The session's subagents: each has a file on what it is beside its own transcript.
async function subagents(dir, read, isLive) {
  const at = path.join(dir, "subagents");
  const told = { ...read.agents };
  const list = await Promise.all((await names(at)).filter((n) => /^agent-.+\.meta\.json$/.test(n)).map(async (n) => {
    const meta = (await readJson(path.join(at, n))) ?? {};
    const id = n.slice("agent-".length, -".meta.json".length);
    const call = told[meta.toolUseId] ?? {};
    delete told[meta.toolUseId];
    return {
      id, type: meta.agentType ?? call.type ?? null, description: meta.description ?? call.description ?? null, model: meta.model ?? call.model ?? null,
      state: read.states[id] ?? (meta.finished ? "completed" : isLive ? "running" : "unfinished"), ...(await ends(path.join(at, `agent-${id}.jsonl`))),
    };
  }));
  // Calls whose agent left no file.
  for (const [id, call] of Object.entries(told)) list.push({ id, ...call, state: "unknown", start: null, end: null });
  return list.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
}

// Everything on one session of `scan`. Without a transcript, what is still known of it.
async function detail(session) {
  const read = session.file ? await readTranscript(session.file, true) : null;
  const typed = (session.typed ?? []).filter((p) => p.text);
  if (!read) return { ...session, status: session.file && fs.existsSync(session.file) ? "locked" : "prompts", prompts: typed, recaps: [], trace: typed.map((p) => ({ at: p.at, kind: "prompt", text: clean(p.text) })), agents: [], files: [], gone: true };
  const dir = session.file.slice(0, -".jsonl".length);
  const files = [{ name: "transcript", files: 1, bytes: (await fsp.stat(session.file).catch(() => null))?.size ?? 0 }];
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) files.push({ name: e.name, ...(await sizeOf(path.join(dir, e.name))) });
  }
  return { ...session, ...read, title: read.title ?? session.title, firstPrompt: read.firstPrompt ?? session.firstPrompt, agents: await subagents(dir, read, session.status === "live"), files, gone: false };
}

// ── Records ─────────────────────────────────────────────────────────────────

// Where each line of a file starts, and at the end, where the file ends.
async function lineStarts(file) {
  const starts = [0];
  let at = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
    for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, i + 1)) starts.push(at + i + 1);
    at += chunk.length;
  }
  if (starts.at(-1) !== at) starts.push(at); // a last line with no newline
  return starts;
}

// Page `page` (from 0) of a transcript's records, as { n, type, at, bytes, text, cut }: `text` is
// the record as it is in the file, up to `most` bytes, and `cut` how many were left out. A
// page past the last is the last.
async function records(file, page = 0, per = 20, most = 4000) {
  const starts = await lineStarts(file);
  const total = starts.length - 1;
  const pages = Math.max(1, Math.ceil(total / per));
  page = Math.min(Math.max(0, page), pages - 1);
  const out = [];
  const handle = await fsp.open(file);
  try {
    for (let n = page * per; n < Math.min(total, (page + 1) * per); n++) {
      const bytes = starts[n + 1] - starts[n], whole = bytes <= LONGEST;
      const { buffer } = await handle.read(Buffer.alloc(whole ? bytes : most), 0, whole ? bytes : most, starts[n]);
      const line = buffer.toString("utf8").trimEnd();
      const r = whole ? json(line) : null;
      const kind = r?.subtype ?? r?.attachment?.type;
      out.push({
        n: n + 1, type: r ? [r.type, kind].filter(Boolean).join("/") : whole ? "not JSON" : "too long to read", at: (r?.timestamp && Date.parse(r.timestamp)) || null, bytes,
        // A cut can go through a character: drop what is left of it.
        text: bytes > most ? buffer.toString("utf8", 0, most).replace(/\u{fffd}+$/u, "") : line, cut: Math.max(0, bytes - most),
      });
    }
  } finally { await handle.close(); }
  return { page, pages, total, records: out };
}

module.exports = { scan, stats, detail, records, readTranscript, parseProfiles, profiles, project, inside, live, history, promptText, plain, clean, summaryFile, storeOf, stateDir, home };
