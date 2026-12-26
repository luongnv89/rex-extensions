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

test("a click where Delete is, twice, deletes at every width", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const inList = () => {}, inDetails = (b) => { b.keys("enter"); b.view.setDetail("k1", read(session(1))); };
  const onData = (b) => { inDetails(b); b.keys("6"); b.view.setPage("k1", 0, PAGE(0)); b.keys("n"); b.view.setPage("k1", 1, PAGE(1)); };
  for (const [where, prepare] of Object.entries({ inList, inDetails, onData })) {
    for (let columns = 10; columns <= 130; columns++) {
      // Its first cell, and its last.
      for (const cell of [0, "x Delete".length - 1]) {
        const b = open([session(1)], { columns, rows: 45 });
        prepare(b);
        b.done.length = 0;
        const y = b.lines().findIndex((l) => l.includes("x Delete")), x = b.lines()[y]?.indexOf("x Delete"), what = `${where} at ${columns}, cell ${cell}`;
        assert.ok(y >= 0, what);
        b.view.click(x + cell, y);
        assert.equal(b.lines()[y].indexOf("Delete f"), x, what + ": the question is where it was");
        t.mock.timers.tick(1100);
        b.view.click(x + cell, y);
        assert.deepEqual(b.done, [["delete", "id-1"]], what);
      }
    }
  }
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
  assert.match(b.lines().join("\n"), /Session 3 .*can't be read/);
  assert.equal(b.lines().at(-1).trim().split(/ {2,}/).join(" | "), "enter Details | c Copy ID | q Close");
  b.keys("enter", "6");
  b.view.setDetail("k3", { ...read(locked), prompts: [], recaps: [], trace: [], agents: [], files: [], gone: true });
  for (const key of "156") { b.keys(key); assert.match(b.lines().join("\n"), /transcript can't be read/); }
  assert.deepEqual(b.done, [["open", "id-3"]]);
  b.keys("escape", "t", "t", "t", "t");
  assert.match(b.lines().join("\n"), /Status: can't be read/);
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

// ── In a side panel ─────────────────────────────────────────────────────────

const LONG = "日本語のタイトル ".repeat(6) + "and the rest of a long title";
const LOCKED = session(4, { status: "locked", title: "Locked away", profile: "a-long-profile-name" });
// Every kind of session: live, ended (one with a long title), prompts only and locked.
const KINDS = [LIVE, session(2, { title: LONG, cost: 1234.5, partial: true, duration: 183600000 }), session(3), LOCKED, OLD];
const PANELS = [{ columns: 36, rows: 45 }, { columns: 36, rows: 12 }];
const size = ({ columns, rows }) => `${columns}×${rows}`;
const fits = (b, { columns, rows }, what) => {
  const lines = b.lines();
  assert.ok(lines.length <= rows, `${what}: ${lines.length} rows`);
  for (const l of lines) assert.ok(text.width(l) <= columns, `${what}: ${l}`);
  b.view.hits.forEach((row, y) => row.forEach(([from, to]) => assert.ok(from >= 0 && to <= columns && y < rows, `${what}: a click outside the panel`)));
};
const details = (n) => (b) => { b.keys("enter"); b.view.setDetail("k" + n, read(KINDS[n - 1])); };

test("P6: every control clicked at 36 columns does what it does at 130", () => {
  const down = (n) => (b) => b.keys(...Array(n).fill("down"));
  const filtered = (b) => b.keys("t", "t");
  const onData = (b) => { b.keys("down"); details(2)(b); b.keys("6"); b.view.setPage("k2", 0, PAGE(0)); b.keys("n"); b.view.setPage("k2", 1, PAGE(1)); };
  const ended = (b) => { b.keys("down"); details(2)(b); b.keys("3"); };
  const controls = [
    ...["r Refresh", "/ Search", "p Profile", "t Status", "s Sort", "TIME", "PROFILE", "TITLE", "DURATION", "COST", "[Focus]", "Session 1", "enter Details", "space Focus", "c Copy ID", "q Close"].map((label) => [label, () => {}]),
    ["0 Clear", filtered], ["[Resume]", filtered], ["Session 3", (b) => { filtered(b); b.keys("down"); }],
    ...["space Resume", "f Fork", "c Copy ID", "x Delete", "enter Details", "q Close"].map((label) => [label, down(1)]),
    ...["enter Details", "c Copy ID", "q Close"].flatMap((label) => [[label, down(3)], [label, down(4)]]),
    ...["‹ Back", "1 Overview", "2 Trace", "4 Context", "5 Tasks", "6 Data", "esc Back", "space Resume", "f Fork", "c Copy ID", "x Delete", "q Close"].map((label) => [label, ended]),
    ...["3 Prompt", "p Previous", "n Next"].map((label) => [label, onData]),
  ];
  // What a click changes: what is asked for, the view, the selection, and Delete's question.
  const after = (at, prepare, label) => {
    const b = open(KINDS, at);
    prepare(b);
    b.done.length = 0;
    if (label) b.click(label);
    return { done: b.done.map(([what, of]) => (what === "ask" ? what : [what, of])), state: b.view.state, chosen: b.view.chosen, asks: b.lines().join("").includes("Delete for good?") };
  };
  for (const [label, prepare] of controls) {
    const wide = after({ columns: 130, rows: 45 }, prepare, label);
    assert.notDeepEqual(wide, after({ columns: 130, rows: 45 }, prepare), label + " does something");
    for (const panel of PANELS) assert.deepEqual(after(panel, prepare, label), wide, `${label} at ${size(panel)}`);
  }
});

test("P6: the selected session is on the screen of a panel, wherever the selection goes", () => {
  const list = [...KINDS, ...Array.from({ length: 20 }, (_, i) => session(i + 10))];
  for (const panel of [...PANELS, { columns: 36, rows: 7 }, { columns: 36, rows: 4 }, { columns: 36, rows: 2 }, { columns: 24, rows: 20 }]) {
    const b = open(list, panel);
    const keysAt = () => b.lines().findIndex((l) => l.includes("enter Details"));
    const first = keysAt();
    const selected = (what) => {
      const { chosen } = b.view, at = b.lines().findIndex((l) => l.startsWith("›"));
      assert.ok(at >= 0 && at + 1 < panel.rows, `${what} at ${size(panel)}: both rows of ${chosen}`);
      fits(b, panel, what);
      assert.equal(keysAt(), first, `${what} at ${size(panel)}: the keys stay where they are`);
    };
    for (const key of [...Array(list.length).fill("down"), "home", "pagedown", "pagedown", "up", "end", "pageup", ...Array(6).fill("up")]) { b.keys(key); selected(key); }
    b.view.wheel(1);
    b.keys("down");
    selected("a key after the wheel");
    b.keys("end");
    b.view.resize(panel.columns, panel.rows);
    selected("a resize");
    b.view.setScan({ project: { name: "app" }, sessions: [session(0), ...list] });
    selected("a refresh");
  }
});

test("a session takes two rows in a panel: its title and button, and the rest below", () => {
  const b = open([LIVE, session(2, { title: "Fix the login redirect", duration: 7920000, cost: 36.88, partial: true }), OLD, LOCKED], { columns: 36, rows: 45 });
  const lines = b.lines(), at = (what) => lines.findIndex((l) => l.includes(what));
  assert.match(lines[at("Session 1")], /^›● Session 1 +\[Focus\] $/);
  assert.match(lines[at("Session 1") + 1], /^ {3}now +1m +– default/);
  assert.match(lines[at("Fix the login redirect")], /^ {3}Fix the login redirect +\[Resume\] $/);
  assert.match(lines[at("Fix the login redirect") + 1], /^ {3}(\d\d:\d\d {2}|\w{3} [ \d]\d ) 2h12 \$36\.88\+ work/);
  assert.match(lines[at("fix the login")], / prompts only $/);
  assert.match(lines[at("Locked away")], / can't be read $/);
  b.view.click(5, at("Fix the login redirect") + 1);
  assert.deepEqual(b.done, [["open", "id-2"]], "a click on the second row opens it too");
  assert.match(open([session(1)], { columns: 14, rows: 30 }).lines().find((l) => l.startsWith("›")), /^› {2}Session 1/, "the title goes before the button");
  const long = open(many(40), { columns: 36, rows: 20 });
  long.view.wheel(1);
  assert.match(long.lines().find((l) => l.includes("[Resume]")), /Session 3 /, "the wheel goes about three rows at a time");
});

test("in a panel the time is a short one when the profiles need its room", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 3, 12, 0).getTime() });
  const ends = [new Date(2026, 0, 3, 9, 5), new Date(2025, 11, 31, 22, 26), new Date(2025, 0, 5, 8, 0), new Date(2024, 5, 1, 8, 0)].map((d) => d.getTime());
  const under = (profiles, columns = 36) => {
    const list = ends.map((end, i) => session(i + 1, { end, profile: profiles[i % 2], duration: 7920000, cost: 21.4, partial: true }));
    const b = open([...list, session(9, { status: "live", profile: profiles[0], duration: null, cost: null })], { columns, rows: 45 }), lines = b.lines();
    return lines.flatMap((l, i) => (/\[(Focus|Resume)\]/.test(l) ? [lines[i + 1].trimEnd()] : []));
  };
  assert.deepEqual(under(["customer-one", "customer-two"]), [
    "   now        –       – customer-one",
    "   09:05   2h12 $21.40+ customer-one",
    "   Dec 31  2h12 $21.40+ customer-two",
    "   2025-01 2h12 $21.40+ customer-one",
    "   2024-06 2h12 $21.40+ customer-two",
  ]);
  assert.equal(under(["personal", "personal-2"])[2], "   Dec 31  2h12 $21.40+ personal-2");
  assert.equal(under(["work", "home"])[1], "   Jan  3 09:05  2h12  $21.40+  work", "the whole of it when there's room");
  assert.equal(under(["customer-one", "customer-two"], 41)[2], "   2025-12-31   2h12 $21.40+ customer-two", "and in a wider panel");
});

// The digits of figures.js, to read what a tall block draws large.
const SHAPES = ["🬚🬓🬲▌", "🬩 🬷🬏", "🬋🬓🬴🬐", "🬋🬓🬯▌", "🬓🬓🬂▌", "🬚🬃🬰▌", "🬚🬃🬴▌", "🬋🬓 ▌", "🬚🬓🬴▌", "🬚🬓🬰▌"];
const DRAWN = /[\u{1fb00}-\u{1fb3b}▌▐█]/u;
// The rows with large numbers: where they start, how many there are in a band, and the numbers of
// every band.
function large(lines) {
  const at = lines.findIndex((l) => DRAWN.test(l)), rows = lines.slice(at).findIndex((l) => !DRAWN.test(l));
  if (at < 0) return { rows: 0, numbers: [] };
  const numbers = [];
  for (let y = at; DRAWN.test(lines[y]); y += rows + 1) {
    // By characters: those of the digits are two of a string's units long.
    const both = lines.slice(y, y + 2).map((l) => [...l]);
    let read = "";
    for (let x = 0; x < Math.max(...both.map((l) => l.length));) {
      const digit = SHAPES.indexOf(both.map((l) => l.slice(x, x + 2).join("").padEnd(2)).join(""));
      read += digit >= 0 ? digit : both.map((l) => l[x] ?? "").join("").trim() || " ";
      x += digit >= 0 ? 2 : 1;
    }
    numbers.push(...read.trim().split(/ +/));
  }
  return { at, rows, numbers };
}
const lots = (n) => [LIVE, ...Array.from({ length: n - 1 }, (_, i) => session(i + 2, { cost: 100, prs: [{ number: i, url: "u" + i }] }))];

test("the stats are the largest part of the view when it opens, at every width", () => {
  const at = (columns, rows = 45) => open(lots(26), { columns, rows }).lines();
  for (const [columns, numbers, below] of [
    [36, ["26", "26", "1", "~$2,500", "25"], [/^ sessions +full +live +cost +PRs *$/]],
    [60, ["26", "26", "1", "~$2,500", "25"], [/^ sessions +full +live +cost +PRs *$/]],
    [130, ["26", "26", "1", "~$2,500", "25"], [/^ sessions +full transcripts +live +cost +pull requests *$/]],
  ]) {
    const lines = at(columns), found = large(lines);
    assert.deepEqual(found, { at: 1, rows: 2, numbers }, "right below the project's name at " + columns);
    below.forEach((want, i) => assert.match(lines[3 + i], want));
    assert.match(lines[3 + below.length], /^─+$/);
    assert.ok(lines.slice(4 + below.length).every((l) => !DRAWN.test(l)), "nothing else is that large");
  }
  assert.equal(large(at(36, 24)).rows, 2, "from 24 rows on");
  assert.equal(large(at(36, 23)).rows, 0, "a shorter block has more use for the rows");
  assert.match(at(36, 23).slice(0, 3).join("|"), /^ app {2}26 sessions .*\| 26 full · 1 live · ~\$2,500 · 25 PRs\|/);
});

test("the live count is green while a session is live, large and as text", () => {
  for (const [sessions, live, label] of [[[LIVE, session(2)], "32", "32"], [[session(2)], "1", "90"]]) {
    for (const rows of [45, 23]) {
      const pieces = open(sessions, { columns: 130, rows }).view.frame().slice(0, 5).flat().filter(Array.isArray);
      const at = pieces.findIndex(([text]) => /^ *live *$/.test(text));
      assert.equal(pieces[at][1], label, "its label at " + rows);
      // Large, the count is in the rows above, as many pieces before it as there are figures.
      assert.equal(pieces[rows === 45 ? at - 5 : at - 1][1], live, "the count at " + rows);
    }
  }
});

test("the time, the cost and the profile each have a color of their own, in both layouts", () => {
  const list = [session(2), LIVE, session(3, { cost: null })];
  for (const columns of [130, 58]) {
    const b = open(list, { columns, rows: 45 }), rows = b.view.frame();
    // The style of what reads `text` in the row of a session, or in the one below it.
    const style = (title, text) => {
      const at = b.lines().findIndex((l) => l.includes(title));
      return rows.slice(at, at + (columns < 60 ? 2 : 1)).flat().find((p) => Array.isArray(p) && p[0].trim() === text)?.[1];
    };
    const time = b.lines().join("\n").match(/[A-Z][a-z]{2} [ \d]\d \d\d:\d\d/)[0];
    assert.equal(b.view.selected().id, "id-1", "the live one is selected");
    assert.deepEqual([time, "2m", "$2.00", "work"].map((text) => style("Session 2", text)), ["34", "90", "33", "35"], "at " + columns);
    assert.equal(style("Session 1", "now"), "32", "live stays green");
    assert.equal(style("Session 3", "–"), "90", "a cost that isn't known has no color");
    if (columns === 130) assert.equal(style("Session 1", "default"), "1;35", "the selected one is bold too");
  }
});

test("no number of the stats is cut in a panel", () => {
  const list = lots(1234);
  for (const columns of [20, 24, 30, 36, 39, 45, 50, 59, 60, 65]) {
    for (const rows of [45, 23]) {
      const b = open(list, { columns, rows }), lines = b.lines(), filters = lines.findIndex((l) => l.includes("/ Search")), { numbers } = large(lines);
      b.view.setReading();
      assert.equal(b.lines().findIndex((l) => l.includes("/ Search")), filters, "reading again moves no row at " + columns);
      const top = lines.slice(0, filters).join("\n"), all = ["1,234 sessions", "1,234 full", "1 live", "~$123,300", "1,233 PRs"];
      if (rows === 45 && columns >= 30) assert.equal(numbers.length, 5, "all large at " + columns);
      // All of them large, or none.
      if (numbers.length) assert.deepEqual(numbers.map((n) => n.replace("~$123.3k", "~$123,300")), all.map((part) => part.split(" ")[0]), "at " + columns);
      else for (const part of all) assert.ok(top.includes(part), `${part} at ${columns}: ${top}`);
    }
  }
});

test("large numbers are whole or not there, and nothing moves below them", () => {
  const long = "word ".repeat(60);
  for (const list of [[LIVE], lots(40), lots(1234)]) {
    for (let columns = 12; columns <= 140; columns += columns < 40 && list.length < 1000 ? 1 : 9) {
      for (const rows of [24, 26, 45]) {
        for (const query of ["", "session"]) {
          const b = open(list, { columns, rows, state: { query } }), what = `${list.length} at ${columns}×${rows} "${query}"`;
          const above = () => b.view.aroundList().top.length, first = above();
          fits(b, { columns, rows }, what);
          const { rows: high } = large(b.lines());
          assert.ok(high === 0 || high === 2, what);
          assert.ok(b.lines().some((l) => l.startsWith("›")), what + ": a session shows");
          b.keys("down");
          assert.equal(above(), first, what + ": the selection moves");
          if (high) { b.view.note(long); assert.equal(above(), first, what + ": a note"); assert.equal(large(b.lines()).rows, 2, what); }
        }
      }
    }
  }
});

test("every key does the same below large numbers as without them", () => {
  const after = (rows, key) => {
    const b = open(KINDS, { columns: 36, rows });
    b.keys("down", key);
    return { done: b.done.map(([what, of]) => (what === "ask" ? what : [what, of])), state: b.view.state, chosen: b.view.chosen, asks: b.lines().join("").includes("Delete for good?") };
  };
  for (const key of ["up", "down", "k", "j", "home", "end", "enter", "space", "f", "c", "x", "/", "p", "t", "s", "o", "r", "q"]) assert.deepEqual(after(45, key), after(23, key), key);
});

test("a session's numbers open its overview as the project's open the list", () => {
  const overview = (columns, rows, more, s = session(2, { duration: 22080000, cost: 31.32, partial: true })) => {
    const b = open([s], { columns, rows });
    b.keys("enter");
    b.view.setDetail("k2", read(s, more));
    fits(b, { columns, rows }, "the overview");
    return b.lines();
  };
  const narrow = overview(36, 45), wide = overview(130, 45);
  assert.deepEqual(large(narrow).numbers, ["6h08", "~$31.32+", "2", "2", "1"], "all as large, in two bands");
  assert.match(narrow[large(narrow).at - 1], /^─+$/, "at the top of the tab");
  assert.match(narrow.join("\n"), /^ duration +cost +turns *\n.*\n.*\n prompts +PR *$/m);
  assert.deepEqual(large(wide).numbers, ["6h08", "~$31.32+", "2", "2", "1"]);
  assert.match(wide.join("\n"), /^ duration +cost +turns +prompts +pull request *$/m);
  for (const lines of [narrow, wide, overview(36, 23)]) assert.match(lines.join("\n"), /Duration\n? +6h08, of which 2m working/, "what they mean stays below");
  assert.equal(large(overview(36, 23)).rows, 0);
  const b = open([session(2)], { columns: 36, rows: 23 });
  details(2)(b);
  for (const [rows, high] of [[23, 0], [24, 2], [23, 0]]) { b.view.resize(36, rows); assert.equal(large(b.lines()).rows, high, "after a resize to " + rows); }
  // Nothing was said in it yet: no numbers, and no rows for them.
  const empty = overview(36, 30, { turns: 0, prompts: [], prs: [] }, session(2, { duration: null, cost: null }));
  assert.equal(large(empty).rows, 0);
  assert.match(empty.join("\n"), /─\n *\n {2}Title/);
});

test("a panel's footer grows with a note, and the selected session stays above it", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const long = "Can't go to its pane: one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen";
  for (const rows of [12, 16, 45]) {
    const b = open(many(40), { columns: 36, rows });
    const here = () => b.lines().findIndex((l) => l.startsWith("›"));
    // The last one on the screen.
    b.keys("end", "home");
    while (b.view.top === 0) b.keys("down");
    b.view.note(long);
    fits(b, { columns: 36, rows }, "a note");
    assert.ok(here() >= 0, "with a note at " + rows);
    const at = b.lines().findIndex((l) => l.startsWith(" Can't go"));
    assert.match(b.lines().slice(at, at + 3).join("|"), /^ Can't go to its pane: one two[^|]*\|[^|]+\|[^|]+…$/, "three rows of it");
    t.mock.timers.tick(9000);
    assert.ok(here() >= 0, "and after it");
    // The wheel took the selected one off the screen: a note doesn't bring it back.
    b.keys("home");
    for (let i = 0; i < 5; i++) b.view.wheel(1);
    b.view.note("Copied");
    assert.equal(here(), -1);
    t.mock.timers.tick(9000);
  }
});

test("what explains something is wrapped in a panel, and the prompt's title leaves room to type", () => {
  const said = (b) => b.lines().map((l) => l.trim()).join(" ").replace(/ +/g, " ");
  const b = open([session(1)], { columns: 36, rows: 20 });
  b.view.answer("zzz");
  assert.match(said(b), /No session matches\. Press 0 to show them all\./);
  assert.match(said(open([], { columns: 36, rows: 20 })), /No Claude Code session was started in this project yet\./);
  b.keys("/");
  assert.deepEqual(b.done.at(-1), ["ask", { title: "Search", text: "zzz" }]);
  const gone = open([OLD], { columns: 36, rows: 45 });
  gone.keys("enter");
  gone.view.setDetail("k9", { ...read(OLD), agents: [], gone: true });
  for (const key of "156") { gone.keys(key); assert.match(said(gone), /Its transcript is gone, so only what was kept of it shows\./, "tab " + key); }
});

test("each tab can be read in a panel", () => {
  const s = session(2, { title: "Review pull request 148 and answer it", id: "00000000-0000-4000-8000-000000000002", duration: 7920000, cost: 21.4 });
  const more = {
    usage: { "claude-opus-5-6": { input: 1200, output: 220000, cacheRead: 12300000, cacheWrite: 345600, cost: 20.4 }, "claude-haiku-5-5": { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 1 } },
    tools: { Bash: 12, "mcp__claude-in-chrome__navigate": 6 },
    trace: [{ at: T, kind: "prompt", text: "word ".repeat(40) }, { at: T, kind: "tool", name: "Read", text: "/work/app/src/a.js", ms: 2000 }, { at: T, kind: "error", name: "Bash", text: "no such file or directory" }, { at: T, kind: "reply", text: "All of the comments have an answer." }],
    agents: [{ id: "a", type: "Explore", description: "Find every caller of the login handler", model: "claude-haiku-5-5", state: "completed", start: T, end: T + 120000 }, { id: "b", type: null, description: null, model: null, state: "failed", start: null, end: null }],
  };
  for (const panel of PANELS) {
    const b = open([s], panel);
    b.keys("enter");
    b.view.setDetail("k2", read(s, more));
    assert.match(b.lines()[0], /^ ‹ Back +ended $/);
    assert.match(b.lines()[1], /^ Review pull request 148/);
    // All of a tab, whatever fits at a time.
    const tab = (key) => {
      b.keys(key);
      if (key === "6") b.view.setPage("k2", 0, PAGE(0));
      const rows = [];
      for (let i = 0; i < 80; i++) { fits(b, panel, "tab " + key); rows.push(...b.lines()); b.keys("down"); }
      return [...new Set(rows)].filter((l) => !/\d of \d|esc Back|q Close/.test(l)).join("\n");
    };
    const has = (text, ...wanted) => { for (const w of wanted) assert.match(text, w, size(panel)); };
    has(tab("1"), /^00000000-0000-4000-8000-000000000002$/m, /^ {2}Status +ended$/m, /^ {2}Cost\n {4}~\$21\.40, Claude Code's own\n {4}estimate$/m, /^ {2}Effort +high$/m, /^ {2}Pull requests\n {4}#5\n {4}https:\/\/github\.com\/o\/r\/pull\/5$/m, /^ {5,}5\.4 MB {2}transcript$/m, /subagents \(2 files\)$/m);
    has(tab("2"), /^ 10:00:05 ❯ word word word word word\n {12}word word word word word\n {12}word.*…$/m, /^ 10:00:05 {3}Read src\/a\.js +2s $/m, /^ 10:00:05 ✗ Bash: no such file or\n {12}directory$/m, /^ 10:00:05 {3}All of the comments have\n {12}an answer\.$/m);
    has(tab("3"), /you\n {2}first line/);
    has(tab("4"), /^ {2}opus-5-6 +\$20\.40$/m, /^ {4}1\.2k in, 220\.0k out$/m, /^ {4}12\.3M read from cache \(97%\)$/m, /^ {4}345\.6k written to it$/m, /^ {2}all +\$21\.40$/m, /^ {4}5\.0k tokens of context$/m, /^ {4}Bash +12 █+$/m, /^ {4}mcp__claude-in-chrome__navigate\n {9,}6 █+$/m);
    has(tab("5"), /^ {2}✓ Find every caller of the login\n {4}handler\n {4}completed · Explore · haiku-5-5\n {4}2m$/m, /^ {2}✗ –\n {4}failed$/m);
    has(tab("6"), /^ {2}#1 {2}system\/turn$/m, /9\.0 KB$/m, /… and 5\.0 KB more/);
  }
});

test("below 60 columns the block is a panel, and from 60 on a table", () => {
  const lines = (columns) => open(KINDS, { columns, rows: 30 }).lines();
  assert.ok(lines(59).some((l) => l.startsWith(" TIME↓ PROFILE TITLE DURATION COST")));
  assert.ok(lines(60).some((l) => /^ {3}TIME↓ +TITLE/.test(l)));
  // Keys, filters and tabs that don't fit go on: none is cut at 60 either.
  const all = lines(60).join("\n");
  for (const label of ["s Sort: time ↓", "enter Details", "q Close"]) assert.ok(all.includes(label), label);
  for (let columns = 20; columns < 90; columns++) {
    const controls = lines(columns).filter((l) => / (Search|Profile:|Status:|Sort:|Details|Focus|Copy ID|Close)( |$)/.test(l) && !l.includes("[Focus]"));
    assert.ok(controls.length > 1 && controls.every((l) => !l.includes("…")), `at ${columns}: ${controls.join("|")}`);
  }
  const b = open(KINDS, { columns: 80, rows: 30 });
  b.keys("down");
  details(2)(b);
  b.keys("4");
  assert.match(b.lines().join("\n"), /opus-5-6 +\$3\.00/, "the table of the Context tab stacks when its last columns would be cut");
});

test("the tables of the details can be read from 60 columns on", () => {
  const tool = "mcp__claude-in-chrome__tabs_context_mcp", description = "Find every caller of the login handler";
  const agents = [["general-purpose", "claude-haiku-4-5-20251001"], ["Explore", "claude-opus-5-6"]].map(([type, model], i) => ({ id: "a" + i, type, model, description, state: "completed", start: T, end: T + 120000 }));
  for (let columns = 60; columns <= 130; columns++) {
    const b = open([session(2)], { columns, rows: 60 });
    b.keys("enter");
    b.view.setDetail("k2", read(session(2), { tools: { [tool]: 1234, Bash: 12 }, agents }));
    b.keys("4");
    const tools = b.lines().join("\n");
    assert.match(tools, /mcp__claude-in-chrome__\S* +1234 █{7,}$/m, "tools at " + columns);
    assert.match(tools, /Bash +12 █$/m, "tools at " + columns);
    b.keys("5");
    const tasks = b.lines().map((l) => l.trim()).join(" ");
    assert.equal(tasks.split("Find every caller").length - 1, 2, "tasks at " + columns);
  }
});

test("in a panel each tool of an MCP server shows its whole name, with its count", () => {
  const tools = { "mcp__claude-in-chrome__navigate": 40, "mcp__claude-in-chrome__computer": 30, "mcp__claude-in-chrome__read_page": 20, "mcp__claude_ai_Google_Calendar__list_events": 9, "mcp__claude_ai_Google_Calendar__create_event": 8, Bash: 7 };
  for (let columns = 20; columns < 60; columns++) {
    const b = open([session(2)], { columns, rows: 80 });
    b.keys("enter");
    b.view.setDetail("k2", read(session(2), { tools }));
    b.keys("4");
    const lines = b.lines(), rows = lines.slice(lines.findIndex((l) => /^ {2}Tools *$/.test(l)) + 1);
    // A name goes on over as many rows as it takes, up to the one with its count and bar.
    const shown = {};
    let name = "";
    for (const row of rows) {
      const [, text, n] = /^ {4}(\S*) +(\d+) █+ *$/.exec(row) ?? [null, row.trim()];
      name += text;
      if (n) { shown[name] = Number(n); name = ""; }
      if (Object.keys(shown).length === 6) break;
    }
    assert.deepEqual(shown, tools, "at " + columns);
  }
});

test("in a panel a tool call of the trace shows which tool it was, and what for", () => {
  const at = { at: T, kind: "tool", ms: 20 }, chrome = "mcp__claude-in-chrome__";
  const trace = [
    { ...at, name: "Read", text: "/work/app/sessions/test/view.test.js", ms: 2000 }, { ...at, name: "Read", text: "/work/app/sessions/test/helper.test.js" },
    { ...at, name: "Edit", text: "/work/other/a very/long folder name/with/many/parts/in/it/and/then/some/reader.js", ms: 3720000 },
    { ...at, name: chrome + "navigate", text: "https://a.io/b", ms: 3000 }, { ...at, name: chrome + "tabs_context_mcp", text: "" },
    { ...at, name: "Bash", text: "node --test sessions/test/view.test.js | grep -v something" }, { ...at, name: "Bash", text: "List" },
    { ...at, kind: "error", name: chrome + "tabs_context_mcp", text: "No tab is open" },
  ];
  const rows = (columns) => {
    const b = open([session(2)], { columns, rows: 80 });
    b.keys("enter");
    b.view.setDetail("k2", read(session(2), { trace }));
    b.keys("2");
    fits(b, { columns, rows: 80 }, "the trace at " + columns);
    const lines = b.lines().map((l) => l.trimEnd()), from = lines.findIndex((l) => l.includes("Fri Jan 02 2026")) + 1;
    return lines.slice(from, lines.indexOf("", from));
  };
  assert.deepEqual(rows(36), [
    " 10:00:05   Read                 2s", "            sessions/test/view.test.", "            js",
    " 10:00:05   Read", "            sessions/test/helper.tes", "            t.js",
    " 10:00:05   Edit               1h02", "            …e/with/many/parts/in/it", "            /and/then/some/reader.js",
    " 10:00:05   …in-chrome__navigate 3s", "            https://a.io/b",
    " 10:00:05   …hrome__tabs_context_mcp",
    " 10:00:05   Bash", "            node --test", "            sessions/test/view.test…",
    " 10:00:05   Bash List",
    " 10:00:05 ✗ …ome__tabs_context_mcp:", "            No tab is open",
  ]);
  for (let columns = 20; columns < 60; columns++) {
    // Each call as one text, from the row with its time to the next.
    const calls = rows(columns).join("\n").split(/^ 10:00:05 /m).slice(1).map((call) => call.replace(/\s+/g, ""));
    const wanted = [/^Read.*view\.test\.js/, /^Read.*helper\.test\.js$/, /^Edit.*reader\.js/, /avigate.*https:\/\//, /ext_mcp$/, /^Bashnode--/, /^BashList$/, /^✗.*t_mcp:No/];
    assert.equal(calls.length, wanted.length);
    wanted.forEach((want, i) => assert.match(calls[i], want, "at " + columns));
    [[0, "2s"], [2, "1h02"], [3, "3s"]].forEach(([i, took]) => assert.ok(calls[i].includes(took), took + " at " + columns));
  }
});

test("a block of any size is drawn, and one that can't be says so", () => {
  for (let columns = 1; columns <= 62; columns++) {
    for (const rows of [1, 2, 3, 5, 8, 12, 45]) {
      const b = open(KINDS, { columns, rows });
      fits(b, { columns, rows }, `the list at ${columns}×${rows}`);
      b.keys("down");
      details(2)(b);
      for (const key of "123456") { b.keys(key, "end"); if (key === "6") b.view.setPage("k2", 0, PAGE(0)); fits(b, { columns, rows }, `tab ${key} at ${columns}×${rows}`); }
    }
  }
  const b = open(KINDS, { columns: 36, rows: 12 });
  details(1)(b);
  // What can't be drawn is told by frame() alone, where the helper catches it.
  const broken = (what) => {
    b.view.resize(...what);
    b.view.show();
    assert.throws(() => b.view.frame(), Error);
    b.view.setBroken("Can't show this");
    b.view.resize(36, 12);
    assert.match(b.lines().join("\n"), /Can't show this/);
  };
  broken([-5, 12]);
  b.view.setScan({ project: { name: "app" }, sessions: [session(1, { prs: null })] });
  broken([36, 12]);
});

test("the details leave out what isn't known of a session", () => {
  const b = open([OLD], { rows: 40 });
  b.keys("enter");
  b.view.setDetail("k9", { ...read(OLD), duration: null, cost: null, added: null, turns: 0 });
  assert.doesNotMatch(b.lines().join("\n"), /false|Duration|Cost|Lines/);
});

test("a note shows for a while", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const b = open([session(1)]);
  b.view.note("Copied");
  assert.match(b.lines().at(-2), /^ Copied/);
  t.mock.timers.tick(9000);
  assert.ok(!b.lines().at(-2).includes("Copied"));
});

test("a note that doesn't fit beside the list's place takes its row, and up to three", () => {
  // How many words, the rows they take, and whether the place shows.
  for (const [words, rows, place] of [[4, 1, true], [11, 1, false], [13, 2, false], [40, 3, false]]) {
    const size = { columns: 60, rows: 14 }, b = open(many(30), size), keys = b.lines().slice(-2);
    b.keys("end");
    b.view.note(Array(words).fill("word").join(" "));
    fits(b, size, words + " words");
    const lines = b.lines(), said = lines.filter((l) => l.startsWith(" word"));
    assert.equal(said.length, rows, words + " words");
    assert.equal(said.join("").match(/word/g).length, Math.min(words, 33), words + " words");
    assert.equal(said[0].endsWith("of 30 "), place, words + " words");
    assert.equal(b.chosen(), "Session 30");
    assert.deepEqual(lines.slice(-2), keys, "the keys stay where they are");
  }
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
  assert.deepEqual([4, 6, 1, 0].map((max) => text.fitEnd("日本語", max)), ["…語", "日本語", "…", ""]);
  // As Rex 1.1 counts them.
  assert.deepEqual(["✅", "⚡", "🟢", "✔", "✔\u{fe0f}", "🇫🇷", "👍🏽", "e\u{301}", "a", "─", "한"].map(text.width), [2, 2, 2, 1, 2, 2, 2, 1, 1, 1, 2]);
  assert.equal(text.fit("🇫🇷🇫🇷🇫🇷", 5), "🇫🇷🇫🇷…");
  assert.equal(text.width("हिन्दी"), 4);
  for (const word of ["ကြေးနန်း🇲🇲", "日本語", "👍🏽👍🏽", "e\u{301}e\u{301}e\u{301}"]) {
    for (const columns of [0, 1, 2, 3]) assert.equal(text.wrap(word, columns).join(""), word, "every row takes something");
  }
});
