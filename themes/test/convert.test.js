"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { convert, toGhostty, resolve, normHex, hsl, hueDist, contrast, SLOTS, SELECTION_CONTRAST } = require("../convert.js");
const { listThemes } = require("../install.js");

const DIR = path.join(__dirname, "..");

// A pi theme in the shape pi-extensions' themes take.
const fixture = {
  name: "fixture",
  vars: { bg: "#101010", fg: "#e0e0e0", accent: "#ff79c6", red: "#ff5555", green: "#50fa7b", yellow: "#f1fa8c", blue: "#6272ff", purple: "#bd93f9", cyan: "#8be9fd", gray: "#6272a4", sel: "#44475a", panel: "#1a1a1a" },
  colors: { text: "fg", accent: "accent", error: "red", success: "green", warning: "yellow", muted: "gray", selectedBg: "sel", toolPendingBg: "panel" },
};

// palette N -> color, and the other keys, from a Ghostty theme file.
function parseGhostty(text) {
  const out = { palette: [] };
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const m = /^([a-z-]+) = (.+)$/.exec(line);
    assert.ok(m, `bad line: ${line}`);
    if (m[1] === "palette") {
      const [, i, c] = /^(\d+)=(#[0-9a-f]{6})$/.exec(m[2]);
      out.palette[Number(i)] = c;
    } else out[m[1]] = m[2];
  }
  return out;
}

test("resolve follows var names to a hex", () => {
  assert.equal(resolve(fixture, "fg"), "#e0e0e0");
  assert.equal(resolve(fixture, "#ABC"), "#aabbcc");
  assert.equal(resolve(fixture, ""), null);
  assert.equal(resolve({ vars: { a: "b", b: "a" } }, "a"), null);
  assert.equal(normHex("nope"), null);
});

test("convert uses the theme's own named colors", () => {
  const t = convert(fixture);
  assert.equal(t.appearance, "dark");
  assert.equal(t.background, "#101010");
  assert.equal(t.foreground, "#e0e0e0");
  assert.equal(t.cursor, "#ff79c6");
  assert.equal(t.selectionBackground, "#44475a");
  assert.deepEqual(t.palette.slice(1, 7), ["#ff5555", "#50fa7b", "#f1fa8c", "#6272ff", "#bd93f9", "#8be9fd"]);
  assert.equal(t.palette.length, 16);
});

test("a selection too close to the page is moved toward the accent", () => {
  const t = convert({ ...fixture, vars: { ...fixture.vars, sel: "#121212" } });
  assert.notEqual(t.selectionBackground, "#121212");
  assert.ok(contrast(t.selectionBackground, t.background) >= SELECTION_CONTRAST);
});

test("a light theme is marked light, with dark text in palette 0", () => {
  const t = convert({ ...fixture, vars: { ...fixture.vars, bg: "#fafafa", fg: "#202020" } });
  assert.equal(t.appearance, "light");
  assert.equal(t.palette[0], "#202020");
});

test("a theme without a hue gets one made at that hue", () => {
  const t = convert({ name: "mono", vars: { bg: "#000000", fg: "#ffffff" }, colors: { text: "fg", accent: "#7a33ff" } });
  // #7a33ff (hue 261) sits between blue and magenta, too far from either to stand in.
  t.palette.slice(1, 7).forEach((c, i) => assert.ok(hueDist(hsl(c)[0], SLOTS[i].hue) < 2, `slot ${i + 1}: ${c}`));
});

test("convert refuses a file that isn't a pi theme", () => {
  assert.throws(() => convert({ name: "x" }), /not a pi theme/);
  assert.throws(() => convert({ name: "x", colors: {} }), /text and background/);
});

test("toGhostty writes 16 palette entries and the six colors", () => {
  const g = parseGhostty(toGhostty(convert(fixture)));
  assert.equal(g.palette.filter(Boolean).length, 16);
  for (const k of ["background", "foreground", "cursor-color", "cursor-text", "selection-background", "selection-foreground"]) assert.match(g[k], /^#[0-9a-f]{6}$/);
});

test("every shipped theme is a complete Ghostty theme with six distinct hues", () => {
  const names = listThemes(DIR);
  assert.ok(names.length >= 8, names.join(","));
  for (const name of names) {
    const text = fs.readFileSync(path.join(DIR, name), "utf8");
    assert.match(text.split("\n")[0], /\((dark|light)\)/, name);
    const g = parseGhostty(text);
    assert.equal(g.palette.filter(Boolean).length, 16, name);
    assert.ok(g.background && g.foreground, name);
    const hues = g.palette.slice(1, 7);
    assert.equal(new Set(hues).size, 6, `${name}: ${hues}`);
    // Selected text shows: the selection stands out from the page, and the text reads on it.
    assert.ok(contrast(g["selection-background"], g.background) >= SELECTION_CONTRAST, `${name}: selection too close to the page`);
    assert.ok(contrast(g["selection-background"], g["selection-foreground"]) >= 4.5, `${name}: text unreadable on the selection`);
  }
});
