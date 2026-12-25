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
  const io = { draw() {}, refresh: () => done.push(["refresh"]), ask: (a) => done.push(["ask", a]), act: (what, s) => done.push([what, s.id]), quit: () => done.push(["quit"]) };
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
  assert.ok(!head(72).includes("COST") && head(72).includes("DURATION"), "a narrow block leaves out the cost first");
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
  b.view.setScan({ project: { name: "app" }, sessions: many(30).filter((s) => s.id !== "id-8") });
  assert.equal(b.chosen(), "Session 10", "when it's gone, the one in its place is selected");
  b.click("Session 12");
  assert.equal(b.chosen(), "Session 12", "a click selects");
});

test("each session offers what can be done with it", () => {
  const b = open([LIVE, session(2), OLD]);
  const offered = () => b.lines().at(-1).trim().split(/ {2,}/).join(" | ");
  assert.equal(offered(), "space Focus | c Copy ID | q Close");
  b.keys("f", "x", "x", "space");
  assert.deepEqual(b.done, [["focus", "id-1"]], "a live one isn't resumed, forked or deleted");
  b.keys("down");
  assert.equal(offered(), "space Resume | f Fork | c Copy ID | x Delete | q Close");
  b.keys("space", "f", "c");
  assert.deepEqual(b.done.splice(0), [["focus", "id-1"], ["resume", "id-2"], ["fork", "id-2"], ["copy", "id-2"]]);
  b.keys("down");
  assert.equal(offered(), "c Copy ID | q Close");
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
  assert.match(b.lines().at(-1), /x again deletes it for good/);
  b.keys("down", "x");
  assert.deepEqual(b.done, [], "another key takes the first press back");
  b.view.setScan({ project: { name: "app" }, sessions: [session(1), session(2)] });
  b.keys("x");
  assert.deepEqual(b.done, [["delete", "id-2"]], "a refresh doesn't");
  b.keys("x");
  t.mock.timers.tick(7000);
  b.keys("x");
  assert.equal(b.done.length, 1, "after a while the first press is forgotten");
  b.click("x again deletes");
  assert.equal(b.done.length, 2, "it's a button too");
});

test("errors have a way to try again", () => {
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
});
