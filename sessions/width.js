"use strict";
// Keeps the panel's width, by the rules of rex-github's panel.js.
//
// Rex's app can even out a tab's splits when a pane is added or closed, which leaves the
// panel half the tab wide: it's fitted to its width when it opens and when the panes of its
// tab change. Its width is COLUMNS until you drag the border on its left: then it's the
// width you dragged it to, kept in a file so it outlasts a restart. A resize of Rex's window
// saves no width. All of it is best effort: when Rex doesn't answer, the split stays as it is.
const fs = require("node:fs");
const path = require("node:path");
const { stateDir } = require("./reader.js");

// The width until it's dragged to another: about Rex's sidebar (291pt at 8pt a column). A
// saved one outside MIN_COLUMNS..MAX_COLUMNS is ignored.
const COLUMNS = 36, MIN_COLUMNS = 10, MAX_COLUMNS = 400;
// The most it takes of its split, so the other side stays usable.
const MAX_SHARE = 0.5;
// Columns each pane spends on its frame. A guess: fit() corrects what it misses.
const CHROME = 2;
// How long after the last resize the size counts as settled, and how far apart the two looks
// are that find new panes with the border unmoved.
const SETTLE_MS = 500, AGAIN_MS = 2000;
// Less than this isn't a move of the border.
const STILL = 0.002;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ── Layout ──────────────────────────────────────────────────────────────────

// A window's blocks, in its tiled and floating layers alike.
const blocksOf = (window) => (window?.layers ?? []).flatMap((l) => l.blocks ?? []);
// The window holding `block` in a session.view result.
const windowOf = (view, block) => (view?.windows ?? []).find((w) => blocksOf(w).some((b) => b.block_id === block)) ?? null;
// Which panes a window holds: when that changes, the app evens out its splits.
const panesOf = (window) => blocksOf(window).map((b) => b.block_id).sort().join(" ");

// The first leaf in a layout node, depth first.
const firstLeaf = (node) => (node?.block_id ? node : node?.split ? firstLeaf(node.split.before) ?? firstLeaf(node.split.after) : null);

// The left/right split whose right part is `block` alone, as { ratio, width, mine, left,
// leftWidth }: the split's and the block's width as a share of the tab, and a block left of
// the border with its width. Rex moves that border given any block on each side of it.
function splitLeft(node, block) {
  const s = node?.split;
  if (!s) return null;
  if (s.direction === "horizontal" && s.after?.block_id === block) {
    const left = firstLeaf(s.before);
    return left ? { ratio: s.ratio, width: node.rect[2], mine: s.after.rect[2], left: left.block_id, leftWidth: left.rect[2] } : null;
  }
  return splitLeft(s.before, block) ?? splitLeft(s.after, block);
}

// The split ratio that gives the panel `want` columns in a split `width` of the tab wide.
// `columns` and `share` measure one pane: its columns and its width as a share of the tab. A
// wide pane measures best.
function ratioFor({ columns, share, width }, want) {
  if (!columns || !share || !width) return null;
  const part = Math.min(MAX_SHARE, ((want + CHROME) * share) / (columns + CHROME) / width);
  return Math.min(0.99, 1 - part);
}

// ── The width kept ──────────────────────────────────────────────────────────

const widthFile = () => path.join(stateDir(), "width");

// The width the panel was last dragged to, or COLUMNS.
function savedWidth() {
  try {
    const n = Number(fs.readFileSync(widthFile(), "utf8").trim());
    if (Number.isInteger(n) && n >= MIN_COLUMNS && n <= MAX_COLUMNS) return n;
  } catch {} // never dragged
  return COLUMNS;
}

function saveWidth(columns) {
  if (columns < MIN_COLUMNS || columns > MAX_COLUMNS) return;
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(widthFile(), String(columns), { mode: 0o600 });
}

// ── One panel ───────────────────────────────────────────────────────────────

// What `read` gives once it stops changing: the same three reads 100ms apart, or the last
// after 2s. Rex sizes a pane after it moved the border, so one that still is what it was
// `before` gets a second to change.
async function settled(read, before = null) {
  let last = await read(), same = 1;
  for (let t = 0; t < 20 && (same < 3 || (last === before && t < 10)); t++) {
    await sleep(100);
    const now = await read();
    same = now === last ? same + 1 : 1;
    last = now;
  }
  return last;
}

class Width {
  // `api(method, args, scope)` calls Rex and gives null when that fails, and `columns()` is how
  // wide `block` is now.
  constructor({ api, block, columns }) {
    this.api = api;
    this.block = block;
    this.columns = columns;
    this.opened = false; // whether it was fitted for the first time
    // What was last seen of the tab: its panes, and the ratio of the border on the panel's
    // left. A settle that finds the same panes but the border moved saw a drag.
    this.panes = this.border = null;
    this.pending = null; // new panes seen once with the border unmoved: { panes, at }
    this.fitting = false;
  }

  close() { this.closed = true; clearTimeout(this.settling); clearTimeout(this.looking); }

  // The panel opened or has another size.
  resized() { clearTimeout(this.settling); this.settling = this.later(SETTLE_MS, () => (this.fitting ? this.resized() : this.settle())); }

  // A pane was opened from the panel: whether the app evens out the splits shows in a moment.
  split() { this.lookIn(AGAIN_MS); this.look(); }

  // Looks for panes that came or went without a resize of the panel.
  look() { this.quietly(() => this.notePanes()); }

  lookIn(ms) { clearTimeout(this.looking); this.looking = this.later(ms, () => this.notePanes()); }
  later(ms, work) { const timer = setTimeout(() => this.quietly(work), ms); timer.unref?.(); return timer; }
  // What fails here leaves the split as it is: it's nothing to stop the sessions for.
  async quietly(work) { if (!this.closed) try { await work(); } catch {} }

  // The panel's tab now, or null.
  async see() {
    const view = this.closed ? null : await this.api("session.view", {}, this.block), window = windowOf(view, this.block);
    if (this.closed || !window) return null;
    const layout = window.layers.find((l) => l.kind === "tiled" && l.layout)?.layout;
    return { session: view.session_id, panes: panesOf(window), split: splitLeft(layout, this.block) };
  }

  keep(seen) { this.panes = seen.panes; this.border = seen.split?.ratio ?? null; this.pending = null; }
  moved(split) { return this.border !== null && Math.abs(split.ratio - this.border) >= STILL; }

  // Once a resize settles: the first time, and after a change in the tab's panes, the panel is
  // fitted. Otherwise a border that moved was dragged, so the panel keeps the width it has. The
  // panes come first, as Rex evening out its splits moves the border too.
  async settle() {
    if (!this.opened) { this.opened = true; return this.fit(); }
    const seen = await this.see();
    if (!seen || this.fitting) return;
    if (this.panes === null) return this.keep(seen); // the first time it could be read
    if (seen.panes !== this.panes) return this.fit();
    if (!seen.split) return;
    const dragged = this.moved(seen.split);
    this.border = seen.split.ratio;
    if (!dragged) return;
    const columns = await settled(this.columns);
    if (this.closed || !columns) return;
    // Past MAX_SHARE of the split it's the width a fit can bring back.
    const most = Math.floor((MAX_SHARE * seen.split.width * (columns + CHROME)) / seen.split.mine) - CHROME;
    saveWidth(Math.min(columns, most));
  }

  // A pane that came or went and left the border where it was fires no resize, so no settle
  // sees it. The new panes are kept once two looks in a row, AGAIN_MS apart, find them with the
  // border unmoved. A border that moved is the settle's to fit. Without this, the next drag
  // would be taken for a change of panes.
  async notePanes() {
    const asked = Date.now(), seen = this.fitting ? null : await this.see();
    if (!seen || this.fitting) return;
    if (this.panes === null) return this.keep(seen);
    if (seen.panes === this.panes || !seen.split || this.border === null || this.moved(seen.split)) { this.pending = null; return; }
    if (this.pending?.panes !== seen.panes) this.pending = { panes: seen.panes, at: Date.now() };
    // A look can come sooner, from the timer: then this one doesn't count.
    const left = this.pending.at + AGAIN_MS - asked;
    if (left > 0) this.lookIn(Math.min(left, AGAIN_MS));
    else this.keep(seen);
  }

  // Fits the panel to its width by moving the border on its left. A panel that isn't the right
  // part of a left/right split is left as it is.
  async fit() {
    this.fitting = true;
    try {
      const target = savedWidth();
      // Aim off by what the last move missed: the frame is a guess, and columns round.
      let aim = 0, columns = await settled(this.columns);
      for (let i = 0; i < 3; i++) {
        const seen = await this.see();
        if (!seen) return;
        this.keep(seen);
        const { session, split } = seen;
        if (!split || !columns || columns === target) return;
        const left = await settled(async () => (await this.api("block.method", { session_id: session, block_id: split.left, method: "size", args: {} }, session))?.columns ?? null);
        const measure = left > columns ? { columns: left, share: split.leftWidth } : { columns, share: split.mine };
        const want = ratioFor({ ...measure, width: split.width }, target + aim);
        if (this.closed || want === null || Math.abs(want - split.ratio) < STILL) return;
        await this.api("session.resize_pane", { session_id: session, direction: "horizontal", before_block_id: split.left, after_block_id: this.block, ratio: want }, session);
        // As wide as before when that failed.
        const now = await settled(this.columns, columns);
        if (now === columns || now === target) return;
        aim = Math.max(-3, Math.min(3, aim + target - now));
        columns = now;
      }
    } finally {
      // The border as the fit left it: the next drag is measured from here. The panes stay
      // those the fit saw, so a pane opened meanwhile still fits the panel again.
      this.border = (await this.see())?.split?.ratio ?? null;
      this.fitting = false;
    }
  }
}

module.exports = { Width, blocksOf, windowOf, savedWidth, COLUMNS };
