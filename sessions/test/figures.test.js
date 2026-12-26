"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { band, small } = require("../figures.js");
const { width } = require("../text.js");

const draw = (rows) => rows.map((row) => row.map(([text]) => text).join("").trimEnd());
const styles = (rows, what) => rows.flat().filter(([text]) => text.includes(what)).map(([, style]) => style);
const SESSIONS = { value: "144", label: "sessions" };
const COST = { value: "~$21.40+", label: "cost", bare: true };
const FULL = { value: "1,238", label: "full transcripts", short: "full" };
const LIVE = { value: "1", label: "live", style: "32" };

test("a number is drawn two rows high over its label", () => {
  assert.deepEqual(draw(band([{ value: "0123456789", label: "digits" }], 60)), [
    " 🬚🬓🬩 🬋🬓🬋🬓🬓🬓🬚🬃🬚🬃🬋🬓🬚🬓🬚🬓",
    " 🬲▌🬷🬏🬴🬐🬯▌🬂▌🬰▌🬴▌ ▌🬴▌🬰▌",
    " digits",
  ]);
  assert.deepEqual(draw(band([COST, { value: "6h08", label: "duration" }], 60)), [
    " ~$🬋🬓🬩  🬓🬓🬚🬓+    🬚🬃 🬚🬓🬚🬓",
    "   🬴🬐🬷🬏.🬂▌🬲▌     🬴▌h🬲▌🬴▌",
    " cost            duration",
  ], "what isn't a digit is a cell of text: a currency at the top, a unit at the foot");
});

test("figures are all drawn large, in one row or two, or none is", () => {
  const all = [SESSIONS, { ...FULL, value: "38" }, LIVE, { ...COST, value: "~$1,617", brief: "~$1.6k" }, { value: "31", label: "pull requests", short: "PRs" }];
  const labels = (columns, figures = all) => band(figures, columns) && draw(band(figures, columns)).filter((row) => /[a-z]{3}/i.test(row)).map((row) => row.trim().split(/ +/).join(" "));
  const costs = (columns) => (draw(band(all, columns))[1].includes("k") ? "brief" : "whole");
  assert.deepEqual([labels(80), costs(80)], [["sessions full transcripts live cost pull requests"], "whole"]);
  assert.deepEqual([labels(45), costs(45)], [["sessions full live cost PRs"], "whole"], "with the short labels first");
  assert.deepEqual([labels(35), costs(35)], [["sessions full live cost PRs"], "brief"], "then the brief values");
  assert.deepEqual([labels(30), costs(30)], [["sessions full live", "cost PRs"], "whole"], "then in two bands");
  assert.equal(labels(15), null, "not in three");
  for (let columns = 1; columns < 90; columns++) for (const row of band(all, columns) ?? []) assert.ok(row.reduce((sum, [text]) => sum + width(text), 0) <= columns, "at " + columns);
  assert.equal(band([], 80), null);
});

test("a number is bold and its label dim, unless the figure has a style of its own", () => {
  for (const rows of [band([SESSIONS, LIVE], 80), small([SESSIONS, LIVE], 80)]) {
    assert.deepEqual(styles(rows, "sessions"), ["90"]);
    assert.deepEqual(styles(rows, "live"), ["32"]);
  }
  assert.deepEqual(styles(small([SESSIONS, LIVE], 80), "144"), ["1"]);
  assert.deepEqual(band([SESSIONS, LIVE], 80)[1].map(([, style]) => style), ["1", "32"]);
});

test("figures as text take the rows they need, the first with a width of its own", () => {
  const all = [SESSIONS, FULL, LIVE, COST];
  assert.deepEqual(draw(small(all, 80)), ["144 sessions · 1,238 full · 1 live · ~$21.40+"]);
  assert.deepEqual(draw(small(all, 29, 12)), ["144 sessions", "1,238 full · 1 live", "~$21.40+"]);
  assert.deepEqual(draw(small(all, 29, 5)), ["", "144 sessions · 1,238 full", "1 live · ~$21.40+"], "none when not even the first fits");
});
