"use strict";
// The numbers a view opens with. A cell has one size, so where there's room they are drawn two
// rows high in sixths of a cell, larger than the text around them, and else as bold text: all of
// them one way, never some large and some not. A figure is { value, brief, label, short, bare,
// style }: `brief` and `short` are its value and its label where there's less room, and a `bare`
// one needs no label in text. A row is a list of pieces, [text, SGR codes].
const { width } = require("./text.js");

const BOLD = "1", DIM = "90";

// The digits, 3 dots wide and 5 high. A cell holds 2 by 3 dots, so one takes 2 cells by 2 rows:
// the half cell left on its right is the gap to the next, and the dots left on top keep it off
// what is over it, with the label close below.
const DOTS = [
  "### #.# #.# #.# ###", "##. .#. .#. .#. ###", "### ..# ### #.. ###", "### ..# .## ..# ###", "#.# #.# ### ..# ..#",
  "### #.. ### ..# ###", "### #.. ### #.# ###", "### ..# ..# ..# ..#", "### #.# ### #.# ###", "### #.# ### ..# ###",
];
const HIGH = 2;
// The character with these dots, a bit for each from the top left. Unicode has them in this order
// from U+1FB00 on, without the four that were characters already.
const OLD = { 0: " ", 21: "▌", 42: "▐", 63: "█" };
const sixths = (bits) => OLD[bits] ?? String.fromCodePoint(0x1fb00 + bits - 1 - (bits > 21) - (bits > 42));
const DIGITS = DOTS.map((dots) => {
  const lines = ["...", ...dots.split(" ")];
  const cell = (x, y) => sixths([0, 1, 2, 3, 4, 5].reduce((bits, i) => bits | (lines[y + (i >> 1)][x + (i & 1)] === "#" ? 1 << i : 0), 0));
  return [0, 3].map((y) => cell(0, y) + cell(2, y));
});
// What is drawn at the top of its number, as on a price tag. The rest stands at its foot.
const RAISED = "~$+";

// A value as rows of the same width. What isn't a digit stays one cell of text.
function large(value) {
  const rows = Array(HIGH).fill("");
  for (const ch of value) {
    const shape = DIGITS[ch], at = RAISED.includes(ch) ? 0 : HIGH - 1;
    for (let y = 0; y < HIGH; y++) rows[y] += shape ? shape[y] : y === at ? ch : " ";
  }
  return rows;
}

// Figures side by side over their labels, or null when they don't fit in `columns`. The gaps are
// `most` cells, or as many as there's room for but at least `least`, the wider ones on the right:
// the first label is the long one, which its number leaves room beside.
function beside(figures, columns, most, least = most) {
  const all = figures.map((f) => ({ ...f, rows: large(f.value) })).map((f) => ({ ...f, size: Math.max(width(f.rows[0]), width(f.label)) }));
  const spare = columns - 1 - all.reduce((sum, f) => sum + f.size, 0), gaps = all.length - 1;
  if (spare < gaps * least) return null;
  const gap = (i) => Math.min(most, Math.floor((spare + i - 1) / gaps));
  const line = (of) => all.flatMap((f, i) => {
    const [text, style] = of(f);
    return [[" ".repeat(i ? gap(i) : 1) + text + " ".repeat(f.size - width(text)), style]];
  });
  return [...Array.from({ length: HIGH }, (_, y) => line((f) => [f.rows[y], f.style ?? BOLD])), line((f) => [f.label, f.style ?? DIM])];
}

// How a figure reads in a row of text.
const words = ({ value, label, short = label, bare }) => (bare ? value : `${value} ${short}`);

// Figures as text, none cut, on as many rows as they take: the first has `first` cells.
function small(figures, columns, first = columns) {
  const rows = [[]];
  let x = 0, room = first;
  for (const f of figures) {
    const text = words(f), size = width(text);
    if (x + (x ? 3 : 0) + size > room && (x || rows.length === 1)) { rows.push([]); x = 0; room = columns; }
    if (x) { rows.at(-1).push([" · ", DIM]); x += 3; }
    rows.at(-1).push([f.value, f.style ?? BOLD], [text.slice(f.value.length), f.style ?? DIM]);
    x += size;
  }
  return rows;
}

// All figures large: side by side, with the short labels and then the brief values when they need
// to, else in two bands. Null when that takes more, or without any.
function band(figures, columns) {
  if (!figures.length) return null;
  const short = figures.map((f) => ({ ...f, label: f.short ?? f.label })), brief = short.map((f) => ({ ...f, value: f.brief ?? f.value }));
  const one = beside(figures, columns, 4) ?? beside(short, columns, 3, 1) ?? beside(brief, columns, 3, 1);
  if (one) return one;
  const rows = [];
  for (let rest = short; rest.length;) {
    let n = rest.length;
    while (n && !beside(rest.slice(0, n), columns, 3, 2)) n--;
    if (!n || rows.length > HIGH + 1) return null;
    rows.push(...beside(rest.slice(0, n), columns, 3, 2));
    rest = rest.slice(n);
  }
  return rows;
}

module.exports = { band, small };
