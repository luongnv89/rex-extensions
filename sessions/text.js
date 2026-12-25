"use strict";
// Text on a screen of cells: how wide it is, cut or wrapped to a width, and the short forms
// of times, durations, costs and sizes.

// Narrower than this, a block is laid out as a side panel: more rows, and nothing beside another
// that needs the width.
const NARROW = 60;

// The characters Rex 1.1 draws two cells wide, as its rex.text.width says.
const WIDE = `
  1100-115e 231a-231b 2329-232a 23e9-23ec 23f0 23f3 25fd-25fe 2614-2615 2630-2637 2648-2653 267f 268a-268f 2693
  26a1 26aa-26ab 26bd-26be 26c4-26c5 26ce 26d4 26ea 26f2-26f3 26f5 26fa 26fd 2705 270a-270b 2728 274c 274e
  2753-2755 2757 2795-2797 27b0 27bf 2b1b-2b1c 2b50 2b55 2e3a-2e3b 2e80-2e99 2e9b-2ef3 2f00-2fd5 2ff0-3029
  302e-303e 3041-3096 309b-30ff 3105-312f 3131-3163 3165-318e 3190-31e5 31ef-321e 3220-3247 3250-a48c a490-a4c6
  a960-a97c ac00-d7a3 f900-faff fe10-fe19 fe30-fe52 fe54-fe66 fe68-fe6b ff01-ff60 ffe0-ffe6 16fe0-16fe3
  16ff0-16ff6 17000-18cda 18cff-18d20 18d80-18df2 18e00-19191 191a0-191d2 1aff0-1aff3 1aff5-1affb 1affd-1affe
  1b000-1b128 1b132 1b150-1b152 1b155 1b164-1b168 1b170-1b2fb 1d300-1d356 1d360-1d376 1f004 1f0cf 1f18e
  1f191-1f19a 1f1ae 1f1e6-1f202 1f210-1f23b 1f240-1f248 1f250-1f251 1f260-1f265 1f300-1f320 1f32d-1f335
  1f337-1f37c 1f37e-1f393 1f3a0-1f3ca 1f3cf-1f3d3 1f3e0-1f3f0 1f3f4 1f3f8-1f43e 1f440 1f442-1f4fc 1f4ff-1f53d
  1f54b-1f54e 1f550-1f567 1f57a 1f595-1f596 1f5a4 1f5fb-1f64f 1f680-1f6c5 1f6cc 1f6d0-1f6d2 1f6d5-1f6d9
  1f6dc-1f6df 1f6eb-1f6ec 1f6f4-1f6fc 1f7da 1f7e0-1f7eb 1f7f0 1f90c-1f93a 1f93c-1f945 1f947-1f9ff 1fa70-1fa7c
  1fa80-1fac6 1fac8 1facc-1fadd 1fadf-1faeb 1faef-1fafa 20000-2fffd 30000-3fffd
`.trim().split(/\s+/).map((r) => { const [from, to] = r.split("-"); return [parseInt(from, 16), parseInt(to ?? from, 16)]; });
const NO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}\u{1160}-\u{11ff}]$/u;
function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x7f) return cp < 32 ? 0 : 1;
  if (NO_WIDTH.test(ch)) return 0;
  let low = 0, high = WIDE.length - 1;
  while (low <= high) {
    const at = (low + high) >> 1;
    if (cp < WIDE[at][0]) high = at - 1;
    else if (cp > WIDE[at][1]) low = at + 1;
    else return 2;
  }
  return 1;
}

// What a text is drawn in, one by one, as [characters, cells]. An accent, a flag, a skin tone
// or a vowel sign makes one of several characters, which is never wider than 2.
const JOINED = /\p{M}|\u{200d}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u{1100}-\u{11ff}]/u;
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
function* cells(text) {
  if (!JOINED.test(text)) { for (const ch of text) yield [ch, charWidth(ch)]; return; }
  for (const { segment } of segmenter.segment(text)) {
    let w = 0;
    for (const ch of segment) w += charWidth(ch);
    yield [segment, segment.includes("\u{fe0f}") ? 2 : Math.min(2, w)];
  }
}
function width(text) {
  if (/^[ -~]*$/.test(text)) return text.length;
  let w = 0;
  for (const [, size] of cells(text)) w += size;
  return w;
}

// Cut to `max` cells, ending in "…" when something was dropped.
function fit(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  let out = "", w = 0;
  for (const [ch, size] of cells(text)) {
    if (w + size > max - 1) break;
    out += ch;
    w += size;
  }
  return out + "…";
}

// The same, with the start dropped instead of the end.
function fitEnd(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  let out = "", w = 0;
  for (const [ch, size] of [...cells(text)].reverse()) {
    if (w + size > max - 1) break;
    out = ch + out;
    w += size;
  }
  return "…" + out;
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
        for (const [ch, cw] of cells(word)) {
          if (head && hw + cw > max) break;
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

// The same, with what doesn't fit in `most` rows left out of the last, which ends in "…".
function clip(text, max, most) {
  const rows = wrap(text, max);
  return rows.length > most ? [...rows.slice(0, most - 1), fit(rows.slice(most - 1).join(" "), max)] : rows;
}

// `parts` with a dot between them, on as many rows of `max` cells as they take, each whole.
function joined(parts, max) {
  const rows = [];
  for (const part of parts) {
    const row = rows.length ? `${rows.at(-1)} · ${part}` : part;
    if (rows.length && width(row) <= max) rows[rows.length - 1] = row;
    else rows.push(part);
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

module.exports = { NARROW, width, fit, fitEnd, wrap, clip, joined, padEnd, padStart, clock, when, lasted, dollars, count, bytes };
