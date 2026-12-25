"use strict";
// Text on a screen of cells: how wide it is, cut or wrapped to a width, and the short forms
// of times, durations, costs and sizes.

// Display width of one code point: 0 for combining marks, 2 for wide CJK and emoji.
function cellWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}
const width = (text) => { let w = 0; for (const ch of text) w += cellWidth(ch.codePointAt(0)); return w; };

// Cut to `max` cells, ending in "…" when something was dropped.
function fit(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  let out = "", w = 0;
  for (const ch of text) {
    const cw = cellWidth(ch.codePointAt(0));
    if (w + cw > max - 1) break;
    out += ch;
    w += cw;
  }
  return out + "…";
}

const padEnd = (text, w) => text + " ".repeat(Math.max(0, w - width(text)));
const padStart = (text, w) => " ".repeat(Math.max(0, w - width(text))) + text;

// The rows `text` takes at `max` cells: broken at its newlines, then at spaces, and inside a
// word only when the word is longer than a row.
function wrap(text, max) {
  max = Math.max(2, max);
  const rows = [];
  for (const line of text.split("\n")) {
    let row = "", w = 0;
    for (let word of line.split(/(?<= )/)) {
      let size = width(word);
      if (w && w + width(word.trimEnd()) > max) { rows.push(row.trimEnd()); row = ""; w = 0; }
      while (size > max && width(word.trimEnd()) > max) {
        let head = "", hw = 0;
        for (const ch of word) {
          const cw = cellWidth(ch.codePointAt(0));
          if (hw + cw > max) break;
          head += ch;
          hw += cw;
        }
        rows.push(head);
        word = word.slice(head.length);
        size -= hw;
      }
      row += word;
      w += size;
    }
    rows.push(row.trimEnd());
  }
  return rows;
}

const two = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };

// "Dec 24 23:05", or "2025-12-24" for another year. At most 12 cells.
function when(ms, now = Date.now()) {
  if (!ms) return "–";
  const d = new Date(ms);
  if (d.getFullYear() !== new Date(now).getFullYear()) return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2)} ${clock(ms)}`;
}

// "45s", "12m", "1h04" or "2d3h".
function lasted(ms) {
  if (ms === null || ms === undefined) return "–";
  const s = Math.round(ms / 1000), m = Math.round(s / 60), h = Math.floor(m / 60);
  if (s < 60) return s + "s";
  if (m < 60) return m + "m";
  if (h < 24) return `${h}h${two(m % 60)}`;
  return `${Math.floor(h / 24)}d${h % 24}h`;
}

// "$0.05", "$21.40" or "$1,234". `more` when it's known to be higher than that.
function dollars(usd, more = false) {
  if (usd === null || usd === undefined) return "–";
  return "$" + (usd >= 100 ? Math.round(usd).toLocaleString("en-US") : usd.toFixed(2)) + (more ? "+" : "");
}

// "812", "12.0k" or "3.4M".
function count(n) {
  if (n === null || n === undefined) return "–";
  if (n < 1000) return String(n);
  if (n < 999950) return (n / 1000).toFixed(1) + "k";
  return (n / 1e6).toFixed(1) + "M";
}

// "812 B", "12.0 KB" or "3.4 MB".
function bytes(n) {
  if (n < 1000) return n + " B";
  for (const unit of ["KB", "MB"]) { n /= 1000; if (n < 999.95) return n.toFixed(1) + " " + unit; }
  return (n / 1000).toFixed(1) + " GB";
}

module.exports = { width, fit, wrap, padEnd, padStart, clock, when, lasted, dollars, count, bytes };
