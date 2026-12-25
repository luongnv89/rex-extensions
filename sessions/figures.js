"use strict";
// The numbers a view opens with. A cell has one size, so where there's room they are drawn three
// rows high in half blocks, larger than all the text around them, and else as bold text. A figure
// is { value, label, short, bare, main, style }: `short` is its label where there's less room, a
// `bare` one needs none in text, and a `main` one stays large longest. A row is a list of pieces,
// [text, SGR codes].
const { width } = require("./text.js");

const BOLD = "1", DIM = "90";

// The digits, 3 cells wide. They stand on the bottom of their rows, so that the label is close
// below and the half row above keeps them off what is over them.
const DIGITS = [
  ["▄▄▄", "█ █", "█▄█"], ["▄▄ ", " █ ", "▄█▄"], ["▄▄▄", "▄▄█", "█▄▄"], ["▄▄▄", " ▄█", "▄▄█"], ["▄ ▄", "█▄█", "  █"],
  ["▄▄▄", "█▄▄", "▄▄█"], ["▄▄▄", "█▄▄", "█▄█"], ["▄▄▄", "  █", "  █"], ["▄▄▄", "█▄█", "█▄█"], ["▄▄▄", "█▄█", "▄▄█"],
];
const HIGH = 3;
// What is drawn at the top of its number, as on a price tag. The rest stands at its foot.
const RAISED = "~$+";

// A value as rows of the same width. What isn't a digit stays one cell of text, which also is
// the gap between the digits beside it.
function large(value) {
  const rows = Array(HIGH).fill("");
  let digit = false;
  for (const ch of value) {
    const shape = DIGITS[ch], at = RAISED.includes(ch) ? 0 : HIGH - 1;
    for (let y = 0; y < HIGH; y++) rows[y] += shape ? (digit ? " " : "") + shape[y] : y === at ? ch : " ";
    digit = Boolean(shape);
  }
  return rows;
}

// Figures side by side over their labels, or null when they don't fit in `columns`.
function beside(figures, columns, gap) {
  const all = figures.map((f) => ({ ...f, rows: large(f.value) })).map((f) => ({ ...f, size: Math.max(width(f.rows[0]), width(f.label)) }));
  if (1 + all.reduce((sum, f) => sum + f.size + gap, -gap) > columns) return null;
  const line = (of) => all.flatMap((f, i) => {
    const [text, style] = of(f);
    return [[" ".repeat(i ? gap : 1) + text + " ".repeat(f.size - width(text)), style]];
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

// Figures with as many of them large as fit side by side: all, else the main ones, with the rest
// as text below. Null when not even the first fits, or without a main one.
function band(figures, columns) {
  if (!figures.some((f) => f.main)) return null;
  const all = beside(figures, columns, 4) ?? beside(figures.map((f) => ({ ...f, label: f.short ?? f.label })), columns, 3);
  if (all) return all;
  for (const main = figures.filter((f) => f.main); main.length; main.pop()) {
    const big = beside(main, columns, 4) ?? beside(main, columns, 2);
    if (big) return [...big, ...small(figures.filter((f) => !main.includes(f)), columns - 1).filter((row) => row.length).map((row) => [[" "], ...row])];
  }
  return null;
}

module.exports = { band, small };
