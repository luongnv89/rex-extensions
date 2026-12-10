#!/usr/bin/env node
// Converts a pi theme (https://pi.dev/schemas/theme.schema.json) into a Ghostty
// theme file, the format Rex's "Import Theme File" reads.
//
//   node convert.js ../../pi-extensions/themes/*.json      write each next to this file
//   node convert.js --out DIR theme.json ...               write them to DIR
//   node convert.js --stdout theme.json                    print one instead
//
// A pi theme colors an agent's UI, not a terminal: it names semantic colors
// (text, error, success, syntax…) and has no 16-color palette. This picks the
// terminal colors from those names, and from the theme's own vars when it has
// a plain red, blue, cyan and so on.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

// A color as #rrggbb, lower case.
function normHex(value) {
  const m = HEX.exec(String(value).trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return `#${h}`;
}

// A pi color value: a hex, or a var name that leads to one. Other forms
// (256-color indexes, "" for the terminal default) give null.
function resolve(theme, value, seen = new Set()) {
  if (value === undefined || value === null || value === "") return null;
  const hex = normHex(value);
  if (hex) return hex;
  if (typeof value !== "string" || seen.has(value)) return null;
  seen.add(value);
  return resolve(theme, theme.vars?.[value], seen);
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
// a moved toward b by t (0..1).
const mix = (a, b, t) => toHex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
// WCAG relative luminance.
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Hue (0..360), saturation and lightness (0..1).
function hsl(hex) {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
function fromHsl(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return toHex([r, g, b].map((v) => (v + m) * 255));
}
const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

// ANSI red, green, yellow, blue, magenta, cyan: the hue each slot aims at, and the
// pi tokens and var names that mean that color, which win a near tie.
const SLOTS = [
  { hue: 0, names: ["c:error", "v:red", "v:urgent", "v:errRed", "v:diffRed"] },
  { hue: 125, names: ["c:success", "v:green", "v:neonGreen", "v:successGreen", "v:diffGreen"] },
  { hue: 48, names: ["c:warning", "v:yellow", "v:softyellow"] },
  { hue: 220, names: ["v:blue", "v:funcBlue"] },
  { hue: 295, names: ["v:purple", "v:neonMagenta", "v:pink", "c:syntaxKeyword"] },
  { hue: 185, names: ["v:cyan", "v:neonCyan"] },
];
// How far from a slot's hue a color may be: further when the theme names it for that slot.
const TOLERANCE = 32;
const NAMED_TOLERANCE = 45;
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// Every color the theme names, resolved, with the names that lead to it.
function pool(theme) {
  const byHex = new Map();
  const add = (hex, name) => {
    if (!hex) return;
    if (!byHex.has(hex)) byHex.set(hex, new Set());
    byHex.get(hex).add(name);
  };
  for (const k of Object.keys(theme.vars || {})) add(resolve(theme, theme.vars[k]), `v:${k}`);
  for (const k of Object.keys(theme.colors || {})) add(resolve(theme, theme.colors[k]), `c:${k}`);
  return byHex;
}

// The six chromatic ANSI colors. Each slot takes the theme's own color nearest its
// hue, a color used once only, so no two slots match. A slot no color comes near
// gets one made at its hue, with the saturation and lightness of the theme's accents.
function pickHues(theme, page) {
  const pageL = hsl(page)[2];
  const candidates = [...pool(theme)]
    .map(([hex, names]) => ({ hex, names, hsl: hsl(hex) }))
    // Saturated enough to read as a hue, not near white or black, and readable on the page.
    .filter((c) => c.hsl[1] >= 0.2 && c.hsl[2] >= 0.2 && c.hsl[2] <= 0.88 && contrast(c.hex, page) >= 2.5);
  const pairs = [];
  SLOTS.forEach((slot, i) => {
    for (const c of candidates) {
      const d = hueDist(c.hsl[0], slot.hue);
      const named = slot.names.findIndex((n) => c.names.has(n));
      if (d > (named >= 0 ? NAMED_TOLERANCE : TOLERANCE)) continue;
      // An unnamed grayish color (a border, a muted text) only stands in for a hue it clearly has.
      if (named < 0 && c.hsl[1] < 0.35) continue;
      // A color the theme names for this slot counts as 12° nearer.
      pairs.push({ i, c, score: d - (named >= 0 ? 12 - named : 0) });
    }
  });
  pairs.sort((a, b) => a.score - b.score);
  const out = SLOTS.map(() => null);
  const used = new Set();
  for (const p of pairs) {
    if (out[p.i] || used.has(p.c.hex)) continue;
    out[p.i] = p.c.hex;
    used.add(p.c.hex);
  }
  const chosen = candidates.length ? candidates : [{ hsl: [0, 0.6, pageL < 0.5 ? 0.65 : 0.4] }];
  const s = chosen.reduce((a, c) => a + c.hsl[1], 0) / chosen.length;
  const l = chosen.reduce((a, c) => a + c.hsl[2], 0) / chosen.length;
  return out.map((hex, i) => hex || fromHsl(SLOTS[i].hue, Math.min(1, Math.max(0.45, s)), l));
}

// The first of these that resolves: a pi color token (colors.X) or a var name.
function first(theme, candidates) {
  for (const c of candidates) {
    const [kind, name] = c.split(":");
    const v = kind === "c" ? resolve(theme, theme.colors?.[name]) : resolve(theme, theme.vars?.[name]);
    if (v) return v;
  }
  return null;
}

// The selection color. pi's selectedBg marks a list row, often too close to the
// page to show selected text, so a faint one is moved toward the accent until it shows.
const SELECTION_CONTRAST = 1.6;
function selection(theme, page, fg) {
  const own = first(theme, ["v:selection", "c:selectedBg"]);
  if (own && contrast(own, page) >= SELECTION_CONTRAST) return own;
  const toward = first(theme, ["c:accent"]) || fg;
  let c = page;
  for (let t = 0.15; t <= 0.6 && contrast(c, page) < SELECTION_CONTRAST; t += 0.05) c = mix(page, toward, t);
  return c;
}

// The text on a selection: the theme's text, or a brighter (darker, on a light
// theme) text where that doesn't read on it.
function selectionText(theme, sel, fg, dark) {
  if (contrast(sel, fg) >= 4.5) return fg;
  const options = dark
    ? [first(theme, ["v:brightFg", "v:brightWhite"]), mix(fg, "#ffffff", 0.6), "#ffffff"]
    : [mix(fg, "#000000", 0.6), "#000000"];
  return options.filter(Boolean).find((o) => contrast(sel, o) >= 4.5) || options.at(-1);
}

function convert(theme) {
  if (!theme || typeof theme !== "object" || !theme.colors) throw new Error("not a pi theme: no colors");
  const fg = first(theme, ["c:text", "v:fg", "v:text"]);
  // pi's HTML export names the page background; else the theme's own bg var.
  const page = resolve(theme, theme.export?.pageBg) || first(theme, ["v:bg", "v:darkBg", "v:lightBg", "c:toolPendingBg", "c:userMessageBg"]);
  if (!fg || !page) throw new Error(`${theme.name}: can't find its text and background colors`);
  const dark = luminance(page) < luminance(fg);

  const [red, green, yellow, blue, magenta, cyan] = pickHues(theme, page);
  const muted = first(theme, ["c:muted", "c:dim"]) || mix(fg, page, 0.5);
  const raised = first(theme, ["c:toolPendingBg", "c:userMessageBg"]) || mix(page, fg, 0.1);

  // Bright variants: a step toward white on a dark theme, toward black on a light one,
  // so they stay readable on the background.
  const brighten = (c) => (dark ? mix(c, "#ffffff", 0.2) : mix(c, "#000000", 0.15));
  const black = dark ? raised : fg;
  const white = dark ? mix(fg, page, 0.15) : mix(fg, page, 0.55);
  const brightBlack = dark ? muted : mix(fg, page, 0.35);
  const brightWhite = dark ? first(theme, ["v:brightFg", "v:brightWhite"]) || mix(fg, "#ffffff", 0.5) : raised;

  const palette = [black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brighten(red), brighten(green), brighten(yellow), brighten(blue), brighten(magenta), brighten(cyan), brightWhite];

  const sel = selection(theme, page, fg);
  return {
    name: theme.name,
    appearance: dark ? "dark" : "light",
    background: page,
    foreground: fg,
    cursor: first(theme, ["c:accent"]) || fg,
    cursorText: page,
    selectionBackground: sel,
    selectionForeground: selectionText(theme, sel, fg, dark),
    palette,
  };
}

// The theme as a Ghostty theme file.
function toGhostty(t, source) {
  const lines = [
    `# ${t.name}: a Rex theme (${t.appearance}), converted from the pi theme ${source || t.name}`,
    "# by rex-extensions/themes/convert.js. Install it with: node install.js " + t.name,
    ...t.palette.map((c, i) => `palette = ${i}=${c}`),
    `background = ${t.background}`,
    `foreground = ${t.foreground}`,
    `cursor-color = ${t.cursor}`,
    `cursor-text = ${t.cursorText}`,
    `selection-background = ${t.selectionBackground}`,
    `selection-foreground = ${t.selectionForeground}`,
  ];
  return lines.join("\n") + "\n";
}

function main(argv) {
  let out = __dirname;
  let toStdout = false;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i];
    else if (argv[i] === "--stdout") toStdout = true;
    else if (argv[i] === "-h" || argv[i] === "--help") {
      process.stdout.write("usage: node convert.js [--out DIR | --stdout] PI_THEME.json...\n");
      return;
    } else files.push(argv[i]);
  }
  if (!files.length) {
    process.stderr.write("usage: node convert.js [--out DIR | --stdout] PI_THEME.json...\n");
    process.exitCode = 2;
    return;
  }
  for (const f of files) {
    try {
      const theme = JSON.parse(fs.readFileSync(f, "utf8"));
      theme.name ||= path.basename(f, ".json");
      const text = toGhostty(convert(theme), path.basename(f));
      if (toStdout) process.stdout.write(text);
      else {
        const dest = path.join(out, theme.name);
        fs.writeFileSync(dest, text);
        process.stdout.write(`${f} -> ${dest}\n`);
      }
    } catch (e) {
      process.stderr.write(`${f}: ${e.message}\n`);
      process.exitCode = 1;
    }
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { convert, toGhostty, resolve, normHex, luminance, contrast, mix, hsl, hueDist, SLOTS, SELECTION_CONTRAST };
