"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { band, small } = require("../figures.js");

const draw = (rows) => rows.map((row) => row.map(([text]) => text).join("").trimEnd());
const styles = (rows, what) => rows.flat().filter(([text]) => text.includes(what)).map(([, style]) => style);
const SESSIONS = { value: "144", label: "sessions", main: true };
const COST = { value: "~$21.40+", label: "cost", bare: true, main: true };
const FULL = { value: "1,238", label: "full transcripts", short: "full" };
const LIVE = { value: "1", label: "live", style: "32" };

test("a number is drawn three rows high over its label", () => {
  assert.deepEqual(draw(band([{ value: "0123456789", label: "digits", main: true }], 60)), [
    " ▄▄▄ ▄▄  ▄▄▄ ▄▄▄ ▄ ▄ ▄▄▄ ▄▄▄ ▄▄▄ ▄▄▄ ▄▄▄",
    " █ █  █  ▄▄█  ▄█ █▄█ █▄▄ █▄▄   █ █▄█ █▄█",
    " █▄█ ▄█▄ █▄▄ ▄▄█   █ ▄▄█ █▄█   █ █▄█ ▄▄█",
    " digits",
  ]);
  assert.deepEqual(draw(band([COST, { value: "6h08", label: "duration", main: true }], 60)), [
    " ~$▄▄▄ ▄▄  ▄ ▄ ▄▄▄+    ▄▄▄ ▄▄▄ ▄▄▄",
    "   ▄▄█  █  █▄█ █ █     █▄▄ █ █ █▄█",
    "   █▄▄ ▄█▄.  █ █▄█     █▄█h█▄█ █▄█",
    " cost                  duration",
  ], "what isn't a digit is a cell of text: a currency at the top, a unit at the foot");
});

test("as many figures are large as fit, and the rest is text below, none cut", () => {
  const all = [SESSIONS, FULL, LIVE, COST], last = (columns) => draw(band(all, columns)).slice(3);
  assert.deepEqual(last(80), [" sessions       full transcripts    live    cost"]);
  assert.deepEqual(last(60), [" sessions      full              live   cost"], "with the short labels first");
  assert.deepEqual(last(36), [" sessions       cost", " 1,238 full · 1 live"], "then the main ones");
  assert.deepEqual(last(20), [" sessions", " 1,238 full · 1 live", " ~$21.40+"], "then the first");
  assert.equal(band(all, 11), null);
  assert.equal(draw(band(all, 12))[3], " sessions");
});

test("without a main figure there is nothing to draw", () => {
  assert.equal(band([], 80), null);
  assert.equal(band([FULL, LIVE], 80), null);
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
