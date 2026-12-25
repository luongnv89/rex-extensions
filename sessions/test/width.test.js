"use strict";
// The panel's width, with a tab of Rex made up here and the time run by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { world } = require("./fixtures.js");
const { Width, savedWidth, COLUMNS } = require("../width.js");

const PANEL = "block:panel", AGENT = "block:agent";

// A tab `total` columns wide with the panel at its right edge, and the panel's Width on it.
// `ratio` is where the border on the panel's left is, and `moves` every move Width made of it.
function tab(t, more = {}) {
  world(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const at = {
    total: 176, frame: 2, ratio: 0.5, blocks: [AGENT, PANEL], moves: [], looks: 0, fails: [],
    // Columns follow the ratio over the tab, less a pane's frame.
    cols: (share) => Math.round(at.total * share) - at.frame,
    layout: () => ({ rect: [0, 0, 1, 1], split: { split_id: "split:root", direction: "horizontal", ratio: at.ratio, before: { rect: [0, 0, at.ratio, 1], block_id: AGENT }, after: { rect: [at.ratio, 0, 1 - at.ratio, 1], block_id: PANEL } } }),
    ...more,
  };
  // The columns the panel's block told of last: it's told of a new size a moment later.
  let told = at.cols(1 - at.ratio);
  const api = async (method, args, scope) => {
    if (method === "session.view") at.looks++;
    if (at.fails.includes(method)) return null;
    if (method === "session.view") {
      assert.equal(scope, PANEL);
      return { session_id: "session:s", windows: [{ layers: [{ kind: "tiled", blocks: [{ block_id: "block:elsewhere" }] }] }, { layers: [{ kind: "floating", blocks: [] }, { kind: "tiled", layout: at.layout(), blocks: at.blocks.map((block_id) => ({ block_id })) }] }] };
    }
    if (method === "block.method") return args.method === "size" && args.block_id === AGENT ? { columns: at.cols(at.ratio), rows: 40 } : null;
    assert.equal(method, "session.resize_pane");
    at.moves.push(args);
    at.border(args.ratio);
    return {};
  };
  const width = new Width({ api, block: PANEL, columns: () => told });
  t.after(() => width.close());
  const size = () => setTimeout(() => { if (told !== at.cols(1 - at.ratio)) { told = at.cols(1 - at.ratio); width.resized(); } }, 400);
  return Object.assign(at, {
    width,
    // Moves the border, as a drag does and the app when it evens out the splits.
    border(ratio) { at.ratio = ratio; size(); },
    resizeWindow(total) { at.total = total; size(); },
    panel: () => at.cols(1 - at.ratio),
    async pass(ms) {
      for (let gone = 0; gone < ms; gone += 50) {
        t.mock.timers.tick(50);
        await new Promise((resolve) => { setImmediate(resolve); });
      }
    },
    async open() { width.resized(); await at.pass(5000); },
  });
}
const near = (columns, want) => assert.ok(Math.abs(columns - want) <= 1, `${columns} columns, not ${want}`);
const kept = () => fs.existsSync(path.join(process.env.XDG_STATE_HOME, "rex-sessions", "width"));
const save = (text) => { const dir = path.join(process.env.XDG_STATE_HOME, "rex-sessions"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "width"), text); };

test("the panel is fitted to its width when it opens", async (t) => {
  const at = tab(t);
  await at.open();
  near(at.panel(), 36);
  assert.deepEqual({ ...at.moves[0], ratio: null }, { session_id: "session:s", direction: "horizontal", before_block_id: AGENT, after_block_id: PANEL, ratio: null });
  const moves = at.moves.length;
  at.width.resized();
  await at.pass(5000);
  assert.equal(at.moves.length, moves, "already that wide: nothing moves");
  assert.equal(kept(), false, "and a fit saves nothing");
});

test("whatever a pane's frame takes, the panel gets its width", async (t) => {
  for (const frame of [0, 1, 4]) {
    await t.test(frame + " columns", async (t) => {
      const at = tab(t, { frame, total: 300 });
      await at.open();
      near(at.panel(), 36);
    });
  }
});

test("a drag is kept, also for the next panel and after the panes change", async (t) => {
  const at = tab(t);
  await at.open();
  const moves = at.moves.length;
  at.border(0.7);
  await at.pass(3000);
  assert.equal(at.moves.length, moves, "nothing moves the border back");
  assert.equal(savedWidth(), at.panel());
  near(at.panel(), 51);
  // A pane opens and Rex evens out the splits.
  at.blocks.push("block:new");
  at.border(0.5);
  await at.pass(5000);
  near(at.panel(), 51);
  assert.equal(savedWidth(), 51, "which isn't a drag");
});

test("a saved width is the one a panel opens at, when it makes sense", async (t) => {
  const at = tab(t);
  for (const bad of ["", "abc", "5", "9999", "40.5", "-40", "Infinity"]) {
    save(bad);
    assert.equal(savedWidth(), COLUMNS, JSON.stringify(bad));
  }
  save("60\n");
  await at.open();
  near(at.panel(), 60);
});

test("a resize of Rex's window saves no width", async (t) => {
  const at = tab(t);
  await at.open();
  const moves = at.moves.length;
  at.resizeWindow(240);
  await at.pass(3000);
  assert.equal(kept(), false);
  assert.equal(at.moves.length, moves);
});

test("the panel takes at most half of its split, also when dragged past it", async (t) => {
  const at = tab(t);
  await at.open();
  at.border(0.2);
  await at.pass(3000);
  near(at.panel(), 139);
  near(savedWidth(), at.cols(0.5));
  at.blocks.push("block:new");
  at.border(0.6);
  await at.pass(5000);
  near(at.panel(), at.cols(0.5));
});

test("a width saved in a wider tab is cut to half of this one, in one move", async (t) => {
  const at = tab(t);
  save("139");
  at.border(0.6);
  await at.open();
  assert.deepEqual([at.moves.length, at.ratio], [1, 0.5]);
});

test("P7: after a split that leaves the border unmoved, the next drag is saved and not fitted back", async (t) => {
  const at = tab(t);
  await at.open();
  const moves = at.moves.length;
  at.blocks.push("block:new");
  at.width.split();
  await at.pass(2500);
  at.border(0.7);
  await at.pass(3000);
  assert.equal(at.moves.length, moves, "nothing moves the border back");
  near(at.panel(), 51);
  assert.equal(savedWidth(), at.panel());
});

test("P7: after a split that Rex evens out, the panel is fitted again and nothing is saved", async (t) => {
  const at = tab(t);
  await at.open();
  at.blocks.push("block:new");
  at.width.split();
  await at.pass(300);
  at.border(0.5);
  await at.pass(5000);
  near(at.panel(), 36);
  assert.equal(kept(), false);
});

test("P7: splits evened out just before the second look are fitted, not kept", async (t) => {
  const at = tab(t);
  await at.open();
  at.blocks.push("block:new");
  at.width.split();
  await at.pass(1700);
  at.border(0.5);
  await at.pass(5000);
  near(at.panel(), 36);
  assert.equal(kept(), false);
});

test("P7: a look of the timer just after a split's first isn't the second", async (t) => {
  const at = tab(t);
  await at.open();
  at.blocks.push("block:new");
  at.width.split();
  await at.pass(100);
  at.width.look();
  await at.pass(100);
  at.width.look();
  await at.pass(100);
  // Only now does Rex even out the splits. Had the panes been kept, that were a drag.
  at.border(0.5);
  await at.pass(5000);
  near(at.panel(), 36);
  assert.equal(kept(), false);
});

test("P7: panes someone else opened are found by the timer's look, and one 2 seconds later", async (t) => {
  const at = tab(t);
  await at.open();
  const moves = at.moves.length;
  at.blocks.push("block:new");
  at.width.look();
  await at.pass(2500);
  at.border(0.7);
  await at.pass(3000);
  assert.equal(at.moves.length, moves);
  assert.equal(savedWidth(), at.panel());
  // Two looks that find different panes aren't two of the same.
  at.blocks.push("block:third");
  at.width.look();
  await at.pass(1000);
  at.blocks.push("block:fourth");
  await at.pass(1500);
  at.border(0.5);
  await at.pass(5000);
  near(at.panel(), 51);
});

test("P4: a failed look or move leaves the split as it is, and isn't tried over and over", async (t) => {
  for (const fails of [["session.view"], ["session.resize_pane"], ["block.method", "session.resize_pane"]]) {
    await t.test(fails.join(" and "), async (t) => {
      const at = tab(t, { fails });
      await at.open();
      await at.pass(20000);
      assert.equal(at.ratio, 0.5);
      assert.ok(at.looks <= 4, at.looks + " looks");
      assert.equal(kept(), false);
      // Once Rex answers again, a drag is one.
      at.fails = [];
      at.width.look();
      await at.pass(1000);
      at.border(0.7);
      await at.pass(3000);
      near(savedWidth(), 51);
    });
  }
});

test("a tab that can be read only later is taken as it is then", async (t) => {
  const at = tab(t, { fails: ["session.view"] });
  await at.open();
  at.fails = [];
  at.resizeWindow(240);
  await at.pass(5000);
  assert.deepEqual([at.moves, kept()], [[], false], "the first look has nothing to compare it with");
  at.border(0.7);
  await at.pass(3000);
  assert.equal(savedWidth(), at.panel(), "the next does");
});

test("without the left pane's size, the panel's own measures the tab", async (t) => {
  const at = tab(t, { fails: ["block.method"] });
  await at.open();
  near(at.panel(), 36);
});

test("a panel that isn't right of a border is left alone", async (t) => {
  for (const layout of [
    { rect: [0, 0, 1, 1], block_id: PANEL },
    { rect: [0, 0, 1, 1], split: { split_id: "s", direction: "vertical", ratio: 0.5, before: { rect: [0, 0, 1, 0.5], block_id: AGENT }, after: { rect: [0, 0.5, 1, 0.5], block_id: PANEL } } },
    { rect: [0, 0, 1, 1], split: { split_id: "s", direction: "horizontal", ratio: 0.5, before: { rect: [0, 0, 0.5, 1], block_id: PANEL }, after: { rect: [0.5, 0, 0.5, 1], block_id: AGENT } } },
  ]) {
    await t.test(JSON.stringify(layout).slice(0, 80), async (t) => {
      const at = tab(t, { layout: () => layout });
      await at.open();
      at.border(0.7);
      await at.pass(3000);
      assert.deepEqual([at.moves, kept()], [[], false]);
    });
  }
});

test("a panel right of nested splits is measured by a pane left of its border", async (t) => {
  const at = tab(t);
  // The agent's part is split in two rows, and all of it is the left part of another panel's split.
  at.layout = () => {
    const w = 0.8, left = w * at.ratio;
    return { rect: [0, 0, 1, 1], split: { split_id: "o", direction: "horizontal", ratio: w, after: { rect: [w, 0, 1 - w, 1], block_id: "block:other" }, before: { rect: [0, 0, w, 1], split: { split_id: "i", direction: "horizontal", ratio: at.ratio,
      before: { rect: [0, 0, left, 1], split: { split_id: "r", direction: "vertical", ratio: 0.5, before: { rect: [0, 0, left, 0.5], block_id: AGENT }, after: { rect: [0, 0.5, left, 0.5], block_id: "block:below" } } },
      after: { rect: [left, 0, w - left, 1], block_id: PANEL } } } } };
  };
  at.cols = (share) => Math.round(at.total * 0.8 * share) - 2;
  await at.open();
  near(at.panel(), 36);
});

test("nothing is asked of Rex once the panel is closed", async (t) => {
  const at = tab(t);
  at.width.resized();
  await at.pass(600);
  at.width.close();
  const { looks } = at;
  at.width.split();
  at.width.resized();
  await at.pass(5000);
  assert.deepEqual([at.looks, at.moves], [looks, []]);
});
