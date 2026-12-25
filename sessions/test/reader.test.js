"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { world, id, at, encoded, typed, said, result, cost } = require("./fixtures.js");
const reader = require("../reader.js");

const by = (scan, n) => scan.sessions.find((s) => s.id === id(n));
const talk = (cwd, text = "hello") => [typed(cwd, 0, text), said(cwd, 3, "done")];

test("a submodule is a project of its own", async (t) => {
  const w = world(t);
  const lib = w.repo("lib").at, { at: repo, git } = w.repo("app");
  git("-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "vendor");
  const sub = path.join(repo, "vendor");
  w.transcript(w.claude, sub, 1, talk(sub));
  const scan = await reader.scan(sub);
  assert.deepEqual([scan.project.root, scan.sessions.length], [sub, 1]);
  assert.equal((await reader.scan(repo)).sessions.length, 1, "and in the one around it");
});

test("sessions in subfolders and worktrees are the project's, those of a similar name aren't", async (t) => {
  const w = world(t);
  const { at: repo, git } = w.repo("app");
  const tree = path.join(w.dir, "elsewhere");
  git("worktree", "add", "-q", tree);
  fs.mkdirSync(path.join(repo, "src"));
  // All of these but the worktree get a folder that starts with the project's.
  w.transcript(w.claude, repo, 1, talk(repo));
  w.transcript(w.claude, path.join(repo, "src"), 2, talk(path.join(repo, "src")));
  w.transcript(w.claude, tree, 3, talk(tree));
  w.transcript(w.claude, repo + "-old", 4, talk(repo + "-old"));
  w.transcript(w.claude, repo + "/src", 5, talk(repo + "-src")); // "app/src" and "app-src" share a folder
  w.history(w.claude, [{ display: "old", project: repo + "-old", sessionId: id(6), timestamp: 1 }, { display: "in src", project: path.join(repo, "src"), sessionId: id(7), timestamp: 1 }]);

  const ids = (s) => s.sessions.map((x) => x.id).sort();
  const want = [1, 2, 3, 7].map(id);
  const scan = await reader.scan(repo);
  assert.deepEqual(ids(scan), want);
  assert.equal(scan.project.name, "app");
  assert.deepEqual(ids(await reader.scan(path.join(repo, "src"))), want, "from a subfolder");
  const from = await reader.scan(tree);
  assert.deepEqual(ids(from), want, "from a worktree");
  assert.equal(from.project.root, repo, "the project is the main worktree");
});

test("outside git, the folder is the project", async (t) => {
  const w = world(t);
  const here = path.join(w.dir, "notes");
  fs.mkdirSync(here);
  w.transcript(w.claude, here, 1, talk(here));
  w.transcript(w.claude, w.dir, 2, talk(w.dir));
  assert.deepEqual((await reader.scan(here)).sessions.map((s) => s.id), [id(1)]);
});

test("profiles have mcc's names", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const folders = ["cus_konal", "quoted", "unknown"].map(w.profile);
  w.mcc(`[env]\ndir = "/nowhere"\n\n[profiles.konal]\ndir = "${folders[0]}" # moved\nmode = "clone"\n\n[profiles.konal.account]\ndir = "/not/this"\n\n[profiles."a \\"b\\""]\ndir = '${folders[1]}'\n\n[profiles.gone]\ndir = "/no/such/folder"\n`);
  folders.forEach((f, i) => w.transcript(f, repo, i + 1, talk(repo)));
  w.transcript(w.claude, repo, 4, talk(repo));
  const scan = await reader.scan(repo);
  assert.deepEqual([1, 2, 3, 4].map((n) => by(scan, n).profile), ["konal", 'a "b"', "unknown", "default"]);
});

test("profiles that share their sessions show each once", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const [one, two] = ["one", "two"].map(w.profile);
  w.transcript(one, repo, 1, talk(repo));
  fs.symlinkSync(path.join(one, "projects"), path.join(two, "projects"));
  w.history(two, [{ display: "hello", project: repo, sessionId: id(1), timestamp: 1 }]);
  const only = async () => { const { sessions } = await reader.scan(repo); assert.equal(sessions.length, 1); return sessions[0]; };
  const first = await only();
  assert.deepEqual([first.profile, first.accounts], ["two", ["one", "two"]], "it's the one's that typed in it");
  w.history(one, [{ display: "later", project: repo, sessionId: id(1), timestamp: 2 }]);
  const later = await only();
  assert.deepEqual([later.profile, later.key, later.typed.length], ["one", first.key, 2], "or typed in it last, and it's the same session");
  w.running(two, process.pid, { sessionId: id(1), cwd: repo });
  assert.deepEqual([(await only()).profile, (await only()).key], ["two", first.key], "or runs it");
  fs.rmSync(path.join(two, "sessions"), { recursive: true });
  fs.rmSync(first.file);
  assert.deepEqual([(await only()).status, (await only()).asked], ["prompts", 1], "still once when its transcript is gone");

  // Listed before they shared: what was kept then is of the same session.
  const three = w.profile("three");
  w.transcript(three, repo, 7, [...talk(repo), cost(1)]);
  await reader.scan(repo);
  fs.renameSync(path.join(three, "projects"), path.join(w.dir, "store"));
  fs.symlinkSync(path.join(w.dir, "store"), path.join(three, "projects"));
  await reader.scan(repo);
  fs.rmSync(path.join(w.dir, "store"), { recursive: true });
  fs.mkdirSync(path.join(w.dir, "store"));
  assert.equal((await reader.scan(repo)).sessions.filter((s) => s.id === id(7)).length, 1);
});

test("live sessions are the ones whose process runs", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  for (const n of [1, 2, 3]) w.transcript(w.claude, repo, n, talk(repo));
  w.running(w.claude, process.pid, { sessionId: id(1), cwd: repo, status: "busy", name: "Mine" });
  w.running(w.claude, 999999, { sessionId: id(2), cwd: repo }); // left by a crash
  // The process ID is another program's now.
  w.running(w.profile("other"), process.pid, { sessionId: id(3), cwd: repo, procStart: "Thu Jan 1 00:00:00 2015" });
  const scan = await reader.scan(repo);
  assert.deepEqual([1, 2, 3].map((n) => by(scan, n).status), ["live", "done", "done"]);
  assert.deepEqual(by(scan, 1).live, { pid: process.pid, state: "busy", entrypoint: null });
  assert.equal(by(scan, 1).title, "Mine", "its process has a title before its transcript does");

  w.running(w.claude, process.pid, { sessionId: id(9), cwd: repo, startedAt: 5 });
  const next = await reader.scan(repo);
  assert.equal(by(next, 1).status, "done", "after /clear the process has another session");
  assert.equal(by(next, 9).status, "live", "one without a transcript is listed too");
});

test("a session with no transcript is known by its prompts", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  w.transcript(w.claude, repo, 1, talk(repo));
  w.history(w.claude, [
    { display: "/clear ", project: repo, sessionId: id(2), timestamp: 1000 },
    { display: "fix the\nlogin", project: repo, sessionId: id(2), timestamp: 61000 },
    { display: "hello", project: repo, sessionId: id(1), timestamp: 1000 },
    { display: "before IDs", project: repo, timestamp: 1 },
  ]);
  const scan = await reader.scan(repo);
  assert.equal(scan.sessions.length, 2);
  const s = by(scan, 2);
  assert.deepEqual([s.status, s.firstPrompt, s.asked, s.start, s.end, s.duration, s.cost, s.file], ["prompts", "fix the login", 2, 1000, 61000, 60000, null, null]);
  assert.equal(by(scan, 1).status, "done");
});

test("a transcript's title, times, cost, tokens and pull requests", async (t) => {
  const w = world(t);
  const pr = (n) => ({ type: "pr-link", prNumber: n, prUrl: "https://github.com/o/r/pull/" + n, prRepository: "o/r", timestamp: at(3) });
  const file = w.transcript(w.claude, "/p", 1, [
    typed("/p", 0, "<command-message>x</command-message>\n<command-name>/clear</command-name>"),
    typed("/p", 1, "<pasted_content id=\"1\">add\u{202e} a \x1b[31mbutton</pasted_content>"),
    { type: "api-request", querySource: "repl_main_thread", params: { output_config: { effort: "high" } } },
    said("/p", 2, "one"), said("/p", 2, "two"), // one message in two records
    { type: "ai-title", aiTitle: "First" }, { type: "ai-title", aiTitle: "Add a\nbutton" },
    pr(4), pr(4), pr(5),
    { type: "file-history-delta", trackingPath: "a.js" }, { type: "file-history-delta", trackingPath: "a.js" },
    { type: "derived-from", sessions: [{ id: id(8), via: "clear" }] },
    { type: "system", subtype: "turn_duration", durationMs: 60000, timestamp: at(4) },
    cost(1.5), cost(2.5),
  ]);
  const s = await reader.readTranscript(file);
  assert.deepEqual([s.title, s.firstPrompt, s.asked, s.effort, s.turns, s.worked, s.edited], ["Add a button", "add a [31mbutton", 2, "high", 1, 60000, 1]);
  assert.deepEqual([s.start, s.end], [Date.parse(at(0)), Date.parse(at(4))]);
  assert.deepEqual([s.duration, s.cost, s.partial, s.added, s.removed], [300000, 2.5, false, 7, 2], "the last recorded cost is the total");
  assert.deepEqual(s.prs.map((p) => p.number), [4, 5]);
  assert.deepEqual(s.usage, { "claude-opus-5-6": { input: 100, output: 200, cacheRead: 3000, cacheWrite: 400, cost: 2.5 } });
  assert.deepEqual(s.from, { id: id(8), via: "clear" });

  const named = w.transcript(w.claude, "/p", 2, [...talk("/p"), { type: "custom-title", customTitle: "Mine" }, { type: "ai-title", aiTitle: "Not this" }]);
  const n = await reader.readTranscript(named);
  assert.equal(n.title, "Mine", "a name someone gave it wins");
  assert.deepEqual([n.duration, n.cost], [180000, null], "first to last activity without a recorded one");
  assert.deepEqual(n.usage, { "claude-opus-5-6": { input: 10, output: 20, cacheRead: 300, cacheWrite: 40, cost: null } });
});

test("work after the last recorded cost makes it a lower bound", async (t) => {
  const w = world(t);
  const file = w.transcript(w.claude, "/p", 1, [...talk("/p"), cost(1), typed("/p", 30, "more"), said("/p", 31, "ok")]);
  const s = await reader.readTranscript(file);
  assert.deepEqual([s.cost, s.partial, s.duration], [1, true, 31 * 60000]);
  assert.equal(s.usage["claude-opus-5-6"].output, 40, "tokens are counted from the messages");
});

test("a record of an odd shape doesn't cost the rest", async (t) => {
  const w = world(t);
  const file = w.transcript(w.claude, "/p", 1, [
    typed("/p", 0, "hello"), null, 5, [], {}, { type: "user", message: null }, { type: "assistant", message: { content: [null] } }, { type: "assistant", message: { model: "m", content: {} } },
    { type: "system", subtype: "away_summary", content: null }, { type: "file-history-snapshot", snapshot: null }, { type: "attachment", attachment: null }, { type: "derived-from", sessions: {} },
    { type: "ai-title", aiTitle: null }, said("/p", 3, "done"), cost(1, { modelUsage: { x: null, y: { inputTokens: "5", costUSD: "1" } }, totalLinesAdded: "7", totalDuration: {} }),
    { type: "system", subtype: "turn_duration", durationMs: "5" }, { type: "pr-link", prUrl: 5 },
  ]);
  const odd = await reader.readTranscript(w.transcript(w.claude, "/p", 2, [...talk("/p"), cost("1.5")]));
  assert.equal(odd.cost, null, "text isn't a cost");
  for (const full of [false, true]) {
    const s = await reader.readTranscript(file, full);
    assert.deepEqual([s.asked, s.cost, s.end - s.start, s.added, s.duration, s.worked], [1, 1, 180000, null, 180000, 0]);
  }
});

test("lines are read whole, however long, and one no text can hold is left out", async (t) => {
  const w = world(t);
  const file = w.transcript(w.claude, "/p", 1, [typed("/p", 0, "é".repeat(3 << 20)), said("/p", 3, "done")]);
  assert.deepEqual([(await reader.readTranscript(file, true)).prompts[0].text.length], [3 << 20]);
  const handle = fs.openSync(file, "a");
  for (let i = 0; i < 66; i++) fs.writeSync(handle, "x".repeat(1 << 20));
  fs.writeSync(handle, "\n" + JSON.stringify({ type: "ai-title", aiTitle: "After" }));
  fs.closeSync(handle);
  assert.equal((await reader.readTranscript(file)).title, "After");
  assert.deepEqual((await reader.records(file)).records.map((r) => r.type), ["user", "assistant", "too long to read", "ai-title"]);
});

test("only transcripts that changed are read again", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const file = w.transcript(w.claude, repo, 1, talk(repo));
  w.transcript(w.claude, repo, 2, talk(repo));
  assert.equal((await reader.scan(repo)).reads, 2);
  assert.equal((await reader.scan(repo)).reads, 0);
  fs.appendFileSync(file, JSON.stringify({ type: "ai-title", aiTitle: "New" }) + '\n{"type":"assis');
  const scan = await reader.scan(repo);
  assert.equal(scan.reads, 1, "a half-written last line is no trouble");
  assert.equal(by(scan, 1).title, "New");
  assert.equal(fs.statSync(reader.summaryFile(id(1), reader.storeOf(w.claude))).mode & 0o777, 0o600);
});

test("a session's summary is still there after its transcript is deleted", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const file = w.transcript(w.claude, repo, 1, [...talk(repo), { type: "ai-title", aiTitle: "Kept" }, cost(3)]);
  await reader.scan(repo);
  fs.rmSync(file);
  for (const history of [[], [{ display: "hello", project: repo, sessionId: id(1), timestamp: 1 }]]) {
    w.history(w.claude, history);
    const { sessions } = await reader.scan(repo);
    assert.equal(sessions.length, 1);
    assert.deepEqual([sessions[0].status, sessions[0].title, sessions[0].cost, sessions[0].file], ["prompts", "Kept", 3, null]);
  }
});

test("a transcript that can't be read leaves the others", { skip: process.getuid?.() === 0 && "root reads everything" }, async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const file = w.transcript(w.claude, repo, 1, [...talk(repo), { type: "ai-title", aiTitle: "Mine" }]);
  w.transcript(w.claude, repo, 2, talk(repo));
  w.transcript(w.claude, repo + "-old", 3, talk(repo + "-old"));
  await reader.scan(repo);
  fs.appendFileSync(file, "\n");
  fs.chmodSync(file, 0);
  // Its size and time are as they were.
  w.transcript(w.claude, repo, 5, talk(repo));
  await reader.scan(repo);
  fs.chmodSync(path.join(path.dirname(file), id(5) + ".jsonl"), 0);
  fs.chmodSync(path.join(w.claude, "projects", encoded(repo + "-old"), id(3) + ".jsonl"), 0);
  fs.chmodSync(w.transcript(w.claude, repo, 4, talk(repo)), 0);
  const scan = await reader.scan(repo);
  assert.deepEqual([1, 2, 4, 5].map((n) => by(scan, n).status), ["locked", "done", "locked", "locked"], "they are listed, and not as gone");
  assert.equal(by(scan, 1).title, "Mine", "with what was kept");
  assert.equal(scan.sessions.length, 4, "another project's isn't");
  assert.equal(reader.stats(scan.sessions).full, 1);
  const d = await reader.detail(by(scan, 1));
  assert.deepEqual([d.gone, d.status], [true, "locked"]);
});

test("a session that moved belongs where its transcript is filed", async (t) => {
  const w = world(t);
  const a = w.repo("a").at, b = w.repo("b").at;
  w.transcript(w.claude, b, 1, [typed(a, 0, "hello"), said(b, 1, "moved")]);
  assert.deepEqual((await reader.scan(a)).sessions, []);
  const [s] = (await reader.scan(b)).sessions;
  assert.deepEqual([s.id, s.folder], [id(1), b], "and is resumed there");
  // The project it left has its prompts, and what was kept of it there.
  w.history(w.claude, [{ display: "hello", project: a, sessionId: id(1), timestamp: 1 }]);
  w.transcript(w.claude, a, 2, talk(a));
  await reader.scan(a);
  fs.renameSync(path.join(w.claude, "projects", encoded(a), id(2) + ".jsonl"), path.join(w.claude, "projects", encoded(b), id(2) + ".jsonl"));
  assert.deepEqual((await reader.scan(a)).sessions, [], "but it isn't gone");
});

test("the sessions of a worktree that is gone stay", async (t) => {
  const w = world(t);
  const { at: repo, git } = w.repo("app");
  const tree = path.join(w.dir, "feature");
  git("worktree", "add", "-q", tree);
  w.transcript(w.claude, tree, 1, talk(tree));
  await reader.scan(repo);
  git("worktree", "remove", "--force", tree);
  assert.equal((await reader.scan(repo)).sessions.length, 1);
  assert.equal((await reader.scan(repo)).sessions.length, 1, "each time");
  assert.equal((await reader.scan(tree)).project.root, repo, "for a tab opened there too");
  w.repo("feature");
  assert.equal((await reader.scan(repo)).sessions.length, 0, "but not while another project is there");
  git("worktree", "add", "-q", path.join(w.dir, "another"));
  await reader.scan(repo);
  fs.rmSync(tree, { recursive: true });
  assert.equal((await reader.scan(repo)).sessions.length, 1);
});

test("stats count a pull request once and leave unknown costs out", () => {
  const s = (more) => ({ status: "done", file: "f", cost: null, prs: [], ...more });
  const pr = (n) => ({ url: "u" + n });
  assert.deepEqual(reader.stats([s({ cost: 1, prs: [pr(1), pr(2)] }), s({ status: "live", prs: [pr(2)] }), s({ status: "prompts", file: null, cost: 2 })]),
    { sessions: 3, full: 2, live: 1, cost: 3, prs: 2 });
  assert.equal(reader.stats([s()]).cost, null);
});

test("the detail of a session: prompts, recaps, trace, subagents and files", async (t) => {
  const w = world(t);
  const { at: repo } = w.repo("app");
  const queued = (kind, prompt) => ({ type: "attachment", cwd: repo, timestamp: at(5), attachment: { type: "queued_command", commandMode: kind === "human" ? "prompt" : kind, origin: { kind }, prompt } });
  const file = w.transcript(w.claude, repo, 1, [
    typed(repo, 0, [{ type: "text", text: "look at\nthis" }, { type: "image", source: {} }]),
    { ...typed(repo, 0, [{ type: "text", text: "Base directory for this skill: /s/tidy\n\n# Tidy" }]), isMeta: true, origin: undefined },
    said(repo, 1, [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls", description: "List files" } }]),
    result(repo, 2, "t1", "<tool_use_error>no such file</tool_use_error>", true),
    said(repo, 3, [{ type: "tool_use", id: "t2", name: "Skill", input: { skill: "ship" } }, { type: "tool_use", id: "t3", name: "Agent", input: { subagent_type: "Explore", description: "Look around" } }]),
    queued("human", "and that"), queued("task-notification", "<task-notification>\n<task-id>a1</task-id>\n<status>failed</status>\n</task-notification>"),
    typed(repo, 6, "<local-command-stdout>x</local-command-stdout>"),
    { ...typed(repo, 6, "<task-notification>x</task-notification>"), origin: { kind: "task-notification" } },
    { type: "system", subtype: "away_summary", content: "We listed files.", timestamp: at(7) },
    { type: "system", subtype: "turn_duration", durationMs: 1000, timestamp: at(8) },
  ]);
  const sub = (name, text) => w.write(path.join(file.slice(0, -6), "subagents", name), text);
  sub("agent-a1.meta.json", JSON.stringify({ agentType: "general-purpose", description: "Review", model: "claude-opus-5-6", finished: true }));
  sub("agent-a1.jsonl", JSON.stringify({ type: "attachment", timestamp: at(0) }) + "\n" + JSON.stringify({ type: "user", timestamp: at(3) }) + "\n" + JSON.stringify({ type: "assistant", timestamp: at(4) }) + "\n");
  sub("agent-a2.meta.json", JSON.stringify({ agentType: "fixer", finished: true }));

  const [session] = (await reader.scan(repo)).sessions;
  const d = await reader.detail(session);
  assert.deepEqual(d.prompts.map((p) => p.text), ["look at\nthis\n[image]", "and that"]);
  assert.deepEqual(d.recaps.map((r) => r.text), ["We listed files."]);
  assert.deepEqual(d.trace.map((e) => e.kind), ["prompt", "tool", "error", "tool", "tool", "prompt", "recap", "turn"]);
  assert.deepEqual(d.trace[1], { at: Date.parse(at(1)), kind: "tool", name: "Bash", text: "List files", ms: 60000 });
  assert.deepEqual([d.trace[2].name, d.trace[2].text], ["Bash", "no such file"]);
  assert.deepEqual([d.tools, d.skills, d.errors], [{ Bash: 1, Skill: 1, Agent: 1 }, { tidy: 1, ship: 1 }, 1]);
  assert.deepEqual(d.agents.map((a) => [a.id, a.type, a.state]), [["a1", "general-purpose", "failed"], ["a2", "fixer", "completed"], ["t3", "Explore", "unknown"]]);
  assert.deepEqual([d.agents[0].start, d.agents[0].end], [Date.parse(at(3)), Date.parse(at(4))], "not the time of a record copied from the session");
  assert.deepEqual(d.files.map((f) => [f.name, f.files]), [["transcript", 1], ["subagents", 3]]);

  fs.rmSync(file);
  w.history(w.claude, [{ display: "look at this", project: repo, sessionId: id(1), timestamp: 5 }]);
  const gone = await reader.detail((await reader.scan(repo)).sessions[0]);
  assert.equal(gone.gone, true);
  assert.deepEqual(gone.prompts, [{ at: 5, text: "look at this" }]);
});

test("raw records come a page at a time", async (t) => {
  const w = world(t);
  const records = Array.from({ length: 45 }, (_, i) => ({ type: i ? "system" : "user", subtype: i ? "s" + i : undefined, timestamp: at(0), text: "é".repeat(i === 1 ? 5000 : 1) }));
  const file = w.transcript(w.claude, "/p", 1, records);
  fs.appendFileSync(file, "{half");
  const first = await reader.records(file, 0);
  assert.deepEqual([first.page, first.pages, first.total, first.records.length], [0, 3, 46, 20]);
  assert.deepEqual([first.records[0].n, first.records[0].type, first.records[1].type], [1, "user", "system/s1"]);
  assert.deepEqual(JSON.parse(first.records[0].text), JSON.parse(JSON.stringify(records[0])), "as it is in the file");
  assert.ok(first.records[1].cut > 0 && !first.records[1].text.includes("\u{fffd}"), "a long one is cut between characters");
  const last = await reader.records(file, 99);
  assert.deepEqual([last.page, last.records.length, last.records.at(-1).type], [2, 6, "not JSON"]);
});
