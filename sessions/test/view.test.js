"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { View } = require("../view.js");
const text = require("../text.js");

const NOW = Date.now();
// A session as reader.scan gives it.
const session = (n, more = {}) => ({
  key: "k" + n, id: "id-" + n, profile: "work", title: "Session " + n, firstPrompt: null, status: "done", file: "/f" + n,
  end: NOW - n * 3600000, duration: n * 60000, cost: n, partial: false, prs: [], branches: [], ...more,
});
const LIVE = session(1, { status: "live", cost: null, profile: "default" });
const OLD = session(9, { status: "prompts", file: null, title: null, firstPrompt: "fix the login", duration: null, cost: null, typed: [{ at: 1, text: "Fix the login\nand logout" }] });

function open(sessions, size = {}) {
  const done = [];
  const io = { draw() {}, refresh: () => done.push(["refresh"]), ask: (a) => done.push(["ask", a]), act: (what, s) => done.push([what, s.id]), open: (s) => done.push(["open", s.id]), page: (s, n) => done.push(["page", n]), quit: () => done.push(["quit"]) };
  const view = new View(io, { columns: 130, rows: 12, ...size });
  view.setScan({ project: { name: "app" }, sessions });
  const lines = () => view.frame().map((row) => row.map((p) => (typeof p === "string" ? p : p[0])).join(""));
  return {
    view, done, lines,
    keys: (...names) => names.forEach((n) => view.key(n)),
    // The titles in the table, top to bottom.
    titles: () => lines().slice(3, -2).map((l) => l.match(/Session \d+|fix the login/)?.[0]).filter(Boolean),
    chosen: () => lines().find((l) => l.startsWith("›"))?.match(/Session \d+|fix the login/)?.[0],
    // Clicks the first cell of `what` in the first line that holds it, from line `from` on.
    click(what, from = 0) {
      const y = lines().findIndex((l, i) => i >= from && l.includes(what));
      assert.ok(y >= 0, `"${what}" is on the screen`);
      view.click(text.width(lines()[y].slice(0, lines()[y].indexOf(what))), y);
    },
  };
}
const many = (n) => Array.from({ length: n }, (_, i) => session(i + 1));

test("the stats and a row for each session", () => {
  const b = open([LIVE, session(2, { prs: [{ number: 5, url: "u5" }], cost: 21.4, duration: 3840000, partial: true }), OLD]);
  const [stats, , head, live, done, old] = b.lines();
  assert.match(stats, /^ app  3 sessions · 2 full transcripts · 1 live · ~\$21\.40 · 1 pull request .* r Refresh $/);
  assert.match(head, /TIME↓ +PROFILE +TITLE +DURATION +COST/);
  assert.match(live, /^›● now +default +Session 1 .* 1m +– +\[Focus\]/);
  assert.match(done, /^   \w{3} [ \d]\d \d\d:\d\d +work +Session 2 .* 1h04 +\$21\.40\+ +\[Resume\]/);
  assert.match(old, /fix the login .* – +– +prompts only/);
  for (const l of b.lines()) assert.ok(text.width(l) <= 130);
});

test("every width and height fits", () => {
  for (const columns of [1, 20, 36, 60, 80, 200]) {
    for (const rows of [1, 4, 6, 30]) {
      const lines = open([LIVE, OLD, session(3, { title: "日本語のタイトル".repeat(20), profile: "a-very-long-profile-name" })], { columns, rows }).lines();
      assert.ok(lines.length <= rows && lines.every((l) => text.width(l) <= columns), `${columns}×${rows}`);
    }
  }
  const head = (columns) => open([LIVE], { columns }).lines()[2];
  assert.match(head(100), /TIME.*PROFILE.*TITLE.*DURATION.*COST/);
  assert.ok(!head(76).includes("COST") && head(76).includes("DURATION"), "a narrow block leaves out the cost first");
});

test("it sorts by each column, both ways, from the keyboard and by a click", () => {
  const b = open([session(1, { cost: 5, title: "Session 1" }), session(2, { cost: null, title: "Session 2" }), session(3, { cost: 9, title: "Session 3" })]);
  assert.deepEqual(b.titles(), ["Session 1", "Session 2", "Session 3"], "last active first");
  b.click("COST", 2);
  assert.deepEqual(b.titles(), ["Session 3", "Session 1", "Session 2"], "the most first, and one without a cost last");
  b.click("COST", 2);
  assert.deepEqual(b.titles(), ["Session 1", "Session 3", "Session 2"], "a second click turns it around, and unknown stays last");
  b.keys("s");
  assert.match(b.lines()[1], /Sort: time ↓/, "s goes to the next column, and round");
  b.keys("o");
  assert.deepEqual(b.titles(), ["Session 3", "Session 2", "Session 1"], "o turns it around");
  b.keys("s", "s");
  assert.match(b.lines()[2], /TITLE↑/);
  assert.equal(open([session(1), LIVE]).titles().length, 2);
});

test("it filters by profile and by status, and searches", () => {
  const b = open([LIVE, session(2, { branches: ["fix/login"], prs: [{ number: 12, url: "u" }] }), OLD]);
  b.keys("p");
  assert.deepEqual(b.titles(), ["Session 1"], "the first profile");
  b.keys("p");
  assert.deepEqual(b.titles(), ["Session 2", "fix the login"]);
  assert.match(b.lines().at(-2), /1–2 of 2 \(1 hidden\)/);
  b.keys("p", "t", "t");
  assert.deepEqual(b.titles(), ["Session 2"], "all profiles, ended");
  b.keys("0", "/");
  assert.equal(b.done.at(-1)[0], "ask");
  for (const [query, want] of [["LOGIN", ["Session 2", "fix the login"]], ["and logout", ["fix the login"]], ["#12", ["Session 2"]], ["id-1", ["Session 1"]], ["login work logout", ["fix the login"]], ["zzz", []]]) {
    b.view.answer(query);
    assert.deepEqual(b.titles(), want, query);
  }
  assert.match(b.lines()[3], /No session matches\. Press 0/);
  b.view.answer(null);
  assert.match(b.lines()[1], /"zzz"/, "leaving the prompt keeps the search");
  b.keys("escape");
  assert.equal(b.titles().length, 3, "escape clears everything");
  assert.match(open([]).lines()[3], /No Claude Code session was started in this project yet/);
});

test("the selection moves, scrolls and survives a refresh", () => {
  const b = open(many(30));
  b.keys("down", "j", "up");
  assert.equal(b.chosen(), "Session 2");
  b.keys("end");
  assert.equal(b.chosen(), "Session 30");
  assert.match(b.lines().at(-2), /24–30 of 30/);
  b.keys("home", "pagedown");
  assert.equal(b.chosen(), "Session 7");
  b.view.wheel(1);
  b.view.wheel(1);
  assert.equal(b.titles()[0], "Session 7", "the wheel scrolls without selecting");
  b.keys("down");
  assert.equal(b.chosen(), "Session 8", "and a key goes back to the selected row");
  b.view.setScan({ project: { name: "app" }, sessions: [session(0), ...many(30)] });
  assert.equal(b.chosen(), "Session 8", "a new session doesn't move it");
  b.view.wheel(1);
  b.view.wheel(1);
  const top = b.titles()[0];
  b.view.setScan({ project: { name: "app" }, sessions: [session(-1), session(0), ...many(30)] });
  assert.equal(b.titles()[0], top, "nor the rows under the pointer, after the wheel");
  b.view.setScan({ project: { name: "app" }, sessions: [session(-1), session(0), ...many(30)].filter((s) => s.id !== "id-8") });
  b.keys("up", "down");
  assert.equal(b.chosen(), "Session 9", "when it's gone, the one in its place is selected");
});

test("each session offers what can be done with it", () => {
  const b = open([LIVE, session(2), OLD]);
  const offered = () => b.lines().at(-1).trim().split(/ {2,}/).join(" | ");
  assert.equal(offered(), "enter Details | space Focus | c Copy ID | q Close");
  b.keys("f", "x", "space");
  assert.deepEqual(b.done, [["focus", "id-1"]], "a live one isn't resumed, forked or deleted");
  b.keys("down");
  assert.equal(offered(), "enter Details | space Resume | f Fork | c Copy ID | x Delete | q Close");
  b.keys("space", "f", "c");
  assert.deepEqual(b.done.splice(0), [["focus", "id-1"], ["resume", "id-2"], ["fork", "id-2"], ["copy", "id-2"]]);
  b.keys("down");
  assert.equal(offered(), "enter Details | c Copy ID | q Close");
  b.keys("space", "f", "x", "x");
  assert.deepEqual(b.done, [], "one with only its prompts can be copied, and no more");
  b.click("[Resume]");
  b.click("[Focus]");
  assert.deepEqual(b.done, [["resume", "id-2"], ["focus", "id-1"]], "a row's button acts on that row");
});

test("delete needs a second press, of the same session", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const b = open([session(1), session(2)]);
  b.keys("x");
  assert.deepEqual(b.done, []);
  t.mock.timers.tick(1100);
  assert.match(b.lines().at(-1), /x again deletes/);
  b.keys("down", "x");
  assert.deepEqual(b.done, [], "another key takes the first press back");
  b.view.setScan({ project: { name: "app" }, sessions: [session(1), session(2)] });
  b.keys("x");
  assert.match(b.lines().at(-1), /Delete for good\?/);
  // The first repeat comes later than the rest.
  for (const ms of [100, 500, ...Array(80).fill(30)]) { t.mock.timers.tick(ms); b.keys("x"); }
  assert.deepEqual(b.done, [], "a double click isn't an answer, nor is a key held down");
  t.mock.timers.tick(1100);
  b.keys("x");
  assert.deepEqual(b.done, [["delete", "id-2"]], "a refresh doesn't take it back");
  b.keys("x");
  t.mock.timers.tick(9000);
  b.keys("x");
  assert.equal(b.done.length, 1, "after a while the first press is forgotten");
  t.mock.timers.tick(1100);
  b.click("x again deletes");
  assert.equal(b.done.length, 2, "it's a button too");
});

test("text can't reach the screen with a control character in it", () => {
  const nasty = "a\x1b]52;c;eA==\x07b\u{202e}c\nd";
  const b = open([session(1, { title: nasty, profile: nasty })], { rows: 40 });
  const safe = () => { for (const l of b.lines()) assert.doesNotMatch(l, /[\p{Cc}\p{Cf}]/u); };
  safe();
  b.keys("enter");
  b.view.setDetail("k1", read(session(1), { trace: [{ at: T, kind: "tool", name: nasty, text: nasty, ms: 1 }, { at: T, kind: "tool", name: null, text: "", ms: 1 }], removed: null, tools: { [nasty]: 1 }, agents: [{ id: "a", type: nasty, model: nasty, description: nasty, state: nasty, start: null, end: null }] }));
  for (const key of "12345") { b.keys(key); safe(); }
  b.view.setError(nasty);
  safe();
});

test("everything a session offers fits in 80 columns, also while Delete waits", () => {
  const b = open([session(1)], { columns: 80 });
  assert.match(b.lines().at(-1), /q Close$/);
  b.keys("x");
  assert.match(b.lines().at(-1), /Delete for good\?  q Close$/);
});

test("errors have a way to try again", () => {
  for (const columns of [1, 2, 3, 30]) {
    const small = open([session(1)], { columns });
    small.view.setError("something broke in a long way 日本語");
    assert.ok(small.lines().every((l) => text.width(l) <= columns), "at " + columns);
  }
  const b = open([session(1)]);
  b.view.setError("something broke");
  assert.deepEqual(b.lines().slice(0, 3), [" Claude Code sessions", " r try again · q close", " something broke"]);
  b.keys("space", "r");
  b.click("r try again");
  b.click("q close");
  assert.deepEqual(b.done, [["refresh"], ["refresh"], ["quit"]]);
  b.view.setScan({ project: { name: "app" }, sessions: [session(1)] });
  assert.equal(b.titles().length, 1);
});

test("the view comes back as it was", () => {
  const b = open([LIVE, session(2), OLD]);
  b.keys("p", "p", "s", "s", "o");
  b.view.answer("log");
  const again = open([LIVE, session(2), OLD], { state: JSON.parse(JSON.stringify(b.view.state)) });
  assert.deepEqual(again.lines(), b.lines());
  assert.deepEqual(open([LIVE], { state: { sort: "nope", down: 3, status: "x", query: {}, profile: 4 } }).titles(), ["Session 1"], "what it can't use is left out");
});

// What reader.detail gives for a session, as rich as it gets.
const T = new Date(2026, 0, 2, 10, 0, 5).getTime();
const read = (s, more = {}) => ({
  ...s, dir: "/c", folder: "/work/app", start: T, end: T + 60000, turns: 2, worked: 90000, models: ["claude-opus-5-6"], effort: "high", branches: ["main", "fix"],
  usage: { "claude-opus-5-6": { input: 100, output: 2000, cacheRead: 900, cacheWrite: 0, cost: 3 }, "claude-haiku-5-5": { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 1 } },
  added: 1200, removed: 3, edited: 4, errors: 1, compactions: 0, context: 5000, version: "2.1", from: { id: "before", via: "clear" }, tools: { Read: 1, Bash: 12 }, skills: { ship: 2, tidy: 1 },
  prs: [{ number: 5, url: "https://github.com/o/r/pull/5" }],
  prompts: [{ at: T, text: "first line\nsecond \x1b[31mline" }, { at: T + 5000, text: "again" }], recaps: [{ at: T + 3000, text: "We did it." }],
  trace: [
    { at: T, kind: "prompt", text: "first line" }, { at: T + 1000, kind: "tool", name: "Read", text: "/work/app/src/a.js", ms: 2000 }, { at: T + 2000, kind: "tool", name: "Bash", text: "List", ms: 20 },
    { at: T + 3000, kind: "error", name: "Bash", text: "no such file" }, { at: T + 4000, kind: "reply", text: "Done." }, { at: T + 5000, kind: "turn", ms: 65000 }, { at: T + 86400000, kind: "recap", text: "We did it." }, { at: T + 86400000, kind: "compact", text: "" },
  ],
  agents: [{ id: "a", type: "Explore", description: "Look around", model: "claude-haiku-5-5", state: "completed", start: T, end: T + 120000 }, { id: "b", type: null, description: null, model: null, state: "failed", start: null, end: null }],
  files: [{ name: "transcript", files: 1, bytes: 5400000 }, { name: "subagents", files: 2, bytes: 1000 }], gone: false, ...more,
});
const PAGE = (page, pages = 3) => ({ page, pages, total: 45, records: [{ n: page * 20 + 1, type: "system/turn", at: T, bytes: 9000, text: '{"type":"system"}', cut: 5000 }] });

test("a row opens the details, and they go back to the list", () => {
  const b = open([LIVE, session(2), OLD], { rows: 40 });
  b.keys("down", "enter");
  assert.deepEqual(b.done, [["open", "id-2"]]);
  assert.match(b.lines()[0], /^ ‹ Back  Session 2 .* ended $/);
  assert.match(b.lines().join("\n"), /Reading…/);
  b.view.setDetail("k1", read(LIVE));
  assert.match(b.lines().join("\n"), /Reading…/, "another session's details are not this one's");
  b.view.setDetail("k2", read(session(2)));
  assert.match(b.lines().join("\n"), /ID +id-2/);
  b.keys("escape");
  assert.equal(b.chosen(), "Session 2");
  b.click("Session 1");
  assert.match(b.lines()[0], /Session 1 .* ● live/, "a click on a row opens it too");
  b.click("‹ Back");
  assert.equal(b.titles().length, 3);
  b.keys("home", "enter", "space", "x", "x", "c");
  assert.deepEqual(b.done.slice(-2), [["focus", "id-1"], ["copy", "id-1"]], "the actions work there, and only those it has");
});

test("each tab shows its part, and nothing wider than the block", () => {
  const b = open([session(2)], { rows: 60 });
  b.keys("enter");
  b.view.setDetail("k2", read(session(2, { title: "日本語".repeat(60) })));
  const tab = (key) => { b.keys(key); return b.lines().join("\n"); };
  const has = (text, ...wanted) => { for (const w of wanted) assert.match(text, w); };
  has(tab("1"), /ID +id-2/, /Profile +work \(\/c\)/, /Models +opus-5-6/, /Effort +high/, /Branches +main, fix/, /Pull requests +#5  https:\/\/github.com\/o\/r\/pull\/5/, /Status +ended/,
    /Cost +~\$2\.00/, /Tokens +110 in, 2\.0k out, 900 read from cache, 0 written/, /Lines +\+1,200 −3/, /Files edited +4/, /5\.4 MB  transcript/, /subagents \(2 files\)/, /Continues +before, after \/clear/, /1m working in 2 turns|2m working in 2 turns/);
  const trace = tab("2");
  has(trace, /Fri Jan 02 2026\n  10:00:05  ❯ first line/, /10:00:06    Read +src\/a\.js +2s /, /Bash +List *\n/, /✗ Bash: no such file/, /  Done\./, /⏱ turn of 1m/, /Sat Jan 03 2026\n.*※ We did it\./, /≡ context compacted/);
  const prompt = tab("3");
  has(prompt, /you\n  first line *\n  second  \[31mline/, /recap\n  We did it\./, /you\n  again/);
  assert.ok(prompt.indexOf("We did it") < prompt.indexOf("again"), "recaps are where they happened");
  has(tab("4"), /opus-5-6 +100 +0 +900 +90% +2\.0k +\$3\.00/, /all +110 +0 +900 +89% +2\.0k +\$4\.00/, /5\.0k tokens of context/, /ship ×2, tidy/, /Bash +12 █+\n +Read +1 █/);
  assert.ok(![...b.lines().join("")].some((c) => c === "\x1b"));
  has(tab("5"), /✓ completed +Explore +haiku-5-5 +2m +Look around/, /✗ failed +– +– +– +–/);
  assert.match(tab("6"), /Reading…/);
  assert.deepEqual(b.done.at(-1), ["page", 0], "the records are read when their tab opens");
  for (const columns of [12, 40, 90]) {
    b.view.resize(columns, 30);
    for (const key of "123456") { b.keys(key); if (key === "6") b.view.setPage("k2", 0, PAGE(0)); for (const l of b.lines()) assert.ok(text.width(l) <= columns, `tab ${key} at ${columns}: ${l}`); }
  }
});

test("the records go page by page", () => {
  const b = open([session(2)], { rows: 20 });
  b.keys("enter", "6");
  b.view.setDetail("k2", read(session(2)));
  b.view.setPage("k2", 0, PAGE(0));
  assert.match(b.lines().join("\n"), /#1  system\/turn  .*  9\.0 KB\n  {"type":"system"}\n  … and 5\.0 KB more[^]*page 1 of 3 · 45 records/);
  assert.ok(!b.lines().at(-1).includes("Previous"));
  b.keys("p", "n");
  assert.deepEqual(b.done.at(-1), ["page", 1]);
  b.view.setPage("k2", 1, PAGE(1));
  b.click("Previous");
  b.click("Next");
  assert.deepEqual(b.done.slice(-2), [["page", 0], ["page", 2]]);
  b.view.setPage("k2", 2, PAGE(2));
  const asked = b.done.length;
  b.keys("n");
  assert.equal(b.done.length, asked, "there's none after the last");
});

test("only the page asked for last is shown", () => {
  const b = open([session(2, { size: 1, status: "live" })], { rows: 20 });
  const shows = (n) => assert.match(b.lines().join("\n"), new RegExp("page " + n + " of 3"));
  b.keys("enter", "6");
  b.view.setDetail("k2", read(session(2, { size: 1, status: "live" })));
  b.view.setPage("k2", 0, PAGE(0));
  b.keys("n");
  b.view.setScan({ project: { name: "app" }, sessions: [session(2, { size: 2, status: "live" })] });
  assert.deepEqual(b.done.slice(-1), [["page", 1]], "a refresh asks for the one on its way, not the one on the screen");
  b.view.setPage("k2", 0, PAGE(0));
  b.view.setPage("k2", 1, PAGE(1));
  shows(2);
  b.view.setPage("k2", 0, PAGE(0));
  shows(2);
  b.keys("n");
  b.view.setPage("k2", 2, { error: "EACCES: no" });
  assert.match(b.lines().join("\n"), /Can't read the records: EACCES: no/);
  assert.match(b.lines()[0], /Session 2/, "in its tab, and the rest stays");
});

test("a session that can't be read says so in every tab, and asks for no records", () => {
  const locked = session(3, { status: "locked" });
  const b = open([locked], { rows: 40 });
  assert.match(b.lines()[3], /Session 3 .*can't be read/);
  assert.equal(b.lines().at(-1).trim().split(/ {2,}/).join(" | "), "enter Details | c Copy ID | q Close");
  b.keys("enter", "6");
  b.view.setDetail("k3", { ...read(locked), prompts: [], recaps: [], trace: [], agents: [], files: [], gone: true });
  for (const key of "156") { b.keys(key); assert.match(b.lines().join("\n"), /transcript can't be read/); }
  assert.deepEqual(b.done, [["open", "id-3"]]);
  b.keys("escape", "t", "t", "t", "t");
  assert.match(b.lines()[1], /Status: can't be read/);
});

test("tabs and scrolling, by key, click and wheel", () => {
  const b = open([session(2)], { rows: 15 });
  b.keys("enter");
  b.view.setDetail("k2", read(session(2), { trace: Array.from({ length: 50 }, (_, i) => ({ at: T, kind: "reply", text: "step " + i })) }));
  b.click("2 Trace");
  assert.match(b.lines().at(-2), /1–10 of 51/);
  b.view.wheel(1);
  b.keys("down");
  assert.match(b.lines()[3], /step 3/);
  b.keys("end");
  assert.match(b.lines()[12], /step 49/);
  b.keys("pageup", "home", "right");
  assert.match(b.lines().join("\n"), /recap/, "right goes to the next tab");
  b.keys("shift+tab", "shift+tab");
  assert.match(b.lines().join("\n"), /ID +id-2/);
  b.keys("left");
  assert.deepEqual(b.done.at(-1), ["page", 0], "and round, to the last");
});

test("a refresh keeps the details, read again when the session changed", () => {
  const b = open([session(2, { size: 1 })], { rows: 40 });
  b.keys("enter");
  b.view.setDetail("k2", read(session(2, { size: 1 }), { end: session(2).end }));
  b.keys("3");
  const scan = (...sessions) => b.view.setScan({ project: { name: "app" }, sessions });
  scan(session(2, { size: 1 }));
  assert.equal(b.done.length, 1);
  scan(session(2, { size: 2, status: "live" }));
  assert.deepEqual(b.done.at(-1), ["open", "id-2"]);
  assert.match(b.lines()[0], /● live/);
  assert.match(b.lines().join("\n"), /again/, "what was read stays until then");
  b.keys("6");
  b.view.setPage("k2", 0, PAGE(0));
  b.keys("n");
  b.view.setPage("k2", 1, PAGE(1));
  b.view.setDetail("k2", read(session(2, { size: 2, status: "live" })));
  scan(session(2, { size: 3, status: "live" }));
  assert.deepEqual(b.done.slice(-2), [["open", "id-2"], ["page", 1]], "the records too, on the page it's on");
  b.keys("3");
  scan(session(2, { size: 4, status: "live" }));
  b.keys("6");
  assert.deepEqual(b.done.at(-1), ["page", 0], "or when their tab opens");
  assert.deepEqual(open([session(2)], { state: b.view.state }).done, [["open", "id-2"], ["page", 0]], "after a restart as well");
  b.keys("3");
  const state = JSON.parse(JSON.stringify(b.view.state));
  const again = open([session(2)], { state, rows: 40 });
  assert.deepEqual(again.done, [["open", "id-2"]], "after a restart it's open again");
  again.view.setDetail("k2", read(session(2)));
  assert.match(again.lines().join("\n"), /recap/, "on its tab");
  scan(session(5));
  assert.deepEqual(b.titles(), ["Session 5"], "when the session is gone, the list is back");
});

test("a session without its transcript shows what is left of it", () => {
  const b = open([OLD], { rows: 40 });
  b.keys("enter");
  b.view.setDetail("k9", { ...OLD, dir: "/c", folder: "/p", start: null, turns: 0, worked: 0, models: [], branches: [], usage: {}, tools: {}, skills: {}, added: null, prompts: OLD.typed, recaps: [], trace: [], agents: [], files: [], gone: true });
  assert.match(b.lines().join("\n"), /transcript is gone[^]*Status +prompts only/);
  b.keys("3");
  assert.match(b.lines().join("\n"), /Fix the login *\n  and logout/);
  b.keys("6");
  assert.match(b.lines().join("\n"), /transcript is gone/);
  for (const key of ["2", "4", "5"]) { b.keys(key); assert.ok(b.lines().length); }
  assert.ok(!b.done.some(([what]) => what === "page"), "there are no records to ask for");
});

test("a note shows for a while", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const b = open([session(1)]);
  b.view.note("Copied");
  assert.match(b.lines().at(-2), /^ Copied/);
  t.mock.timers.tick(9000);
  assert.ok(!b.lines().at(-2).includes("Copied"));
});

test("short forms", () => {
  assert.deepEqual([null, 0, 45000, 720000, 3840000, 183600000].map(text.lasted), ["–", "0s", "45s", "12m", "1h04", "2d3h"]);
  assert.deepEqual([text.dollars(null), text.dollars(0.05), text.dollars(21.4, true), text.dollars(1234.5)], ["–", "$0.05", "$21.40+", "$1,235"]);
  assert.deepEqual([null, 812, 12000, 999960, 3400000].map(text.count), ["–", "812", "12.0k", "1.0M", "3.4M"]);
  assert.deepEqual([812, 12000, 3.4e6, 2.5e9].map(text.bytes), ["812 B", "12.0 KB", "3.4 MB", "2.5 GB"]);
  const noon = new Date(2026, 0, 5, 9, 7).getTime();
  assert.deepEqual([text.when(noon, noon), text.when(noon, new Date(2027, 1, 1).getTime()), text.when(null)], ["Jan  5 09:07", "2026-01-05", "–"]);
  assert.deepEqual(text.wrap("one two three\n\nabcdefghijkl 日本語", 8), ["one two", "three", "", "abcdefgh", "ijkl", "日本語"]);
  assert.equal(text.fit("日本語", 4), "日…");
  // As Rex 1.1 counts them.
  assert.deepEqual(["✅", "⚡", "🟢", "✔", "✔\u{fe0f}", "🇫🇷", "👍🏽", "e\u{301}", "a", "─", "한"].map(text.width), [2, 2, 2, 1, 2, 2, 2, 1, 1, 1, 2]);
  assert.equal(text.fit("🇫🇷🇫🇷🇫🇷", 5), "🇫🇷🇫🇷…");
  assert.equal(text.width("हिन्दी"), 4);
  for (const word of ["ကြေးနန်း🇲🇲", "日本語", "👍🏽👍🏽", "e\u{301}e\u{301}e\u{301}"]) {
    for (const columns of [0, 1, 2, 3]) assert.equal(text.wrap(word, columns).join(""), word, "every row takes something");
  }
});
