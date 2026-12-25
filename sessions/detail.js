"use strict";
// The tabs of the detail view: each turns what reader.js knows of a session into rows, as
// view.js draws them. A row is a list of pieces, [text, SGR codes], cut to the width there. In
// a narrow block they stack what is side by side in a wide one.
const { NARROW, width, fit, fitEnd, wrap, clip, joined, padEnd, padStart, clock, when, lasted, dollars, count, bytes } = require("./text.js");
const { plain, clean, home } = require("./reader.js");
const { band } = require("./figures.js");

const BOLD = "1", DIM = "90", RED = "31", GREEN = "32", YELLOW = "33", MAGENTA = "35", CYAN = "36";

const seconds = (ms) => `${clock(ms)}:${String(new Date(ms).getSeconds()).padStart(2, "0")}`;
const day = (ms) => new Date(ms).toDateString();
const some = (n, one, more = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const most = (counts) => Object.entries(counts).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
const model = (name) => (name ?? "–").replace(/^claude-/, "");
const told = (text, columns, style = DIM) => wrap(text, columns - 2).map((line) => [["  " + line, style]]);
const nothing = (text, columns) => [[], ...told(text, columns)];
const GONE = "Its transcript is gone, so only what was kept of it shows.", LOCKED = "Its transcript can't be read, so only what was kept of it shows.";
const missing = (d) => (d.status === "locked" ? LOCKED : GONE);

// A label, and its text beside it on as many rows as it takes, or several texts one under the
// other. Nothing without a text. In a narrow block, one that doesn't fit beside goes below.
function field(rows, label, text, columns, style = "") {
  const texts = [text].flat().filter(Boolean).map(plain);
  if (columns >= NARROW || texts.every((one) => width(one) <= columns - 18)) {
    texts.forEach((one, n) => wrap(one, columns - 18).forEach((line, i) => rows.push([[padEnd(n || i ? "" : "  " + label, 17), DIM], [line, style]])));
    return;
  }
  rows.push([["  " + label, DIM]]);
  for (const one of texts) {
    // One word as wide as the block, such as an ID, stays whole with less of an indent.
    const spare = columns - width(one), indent = one.includes(" ") || spare < 0 ? 4 : Math.min(4, spare);
    for (const line of wrap(one, columns - indent)) rows.push([[" ".repeat(indent) + line, style]]);
  }
}

const sum = (usage, key) => Object.values(usage).reduce((n, u) => n + u[key], 0);

// What a session comes to, as the list's numbers are drawn, or no rows without a duration or a cost.
function headline(d, columns) {
  const of = (n, one, short = one) => n > 0 && { value: n.toLocaleString("en-US"), label: n === 1 ? one : one + "s", short: n === 1 ? short : short + "s" };
  return band([
    d.duration !== null && { value: lasted(d.duration), label: "duration", main: true },
    d.cost !== null && { value: "~" + dollars(d.cost, d.partial), label: "cost", main: true },
    of(d.turns, "turn"), of(d.prompts.length, "prompt"), of(d.prs.length, "pull request", "PR"),
  ].filter(Boolean), columns) ?? [];
}

function overview(d, columns, page, tall) {
  const rows = [...(tall ? headline(d, columns) : []), []];
  const add = (label, text, style) => field(rows, label, text, columns, style);
  if (d.gone) rows.push(...told(missing(d), columns, YELLOW), []);
  add("Title", d.title ?? d.firstPrompt);
  add("ID", d.id, BOLD);
  add("Profile", `${d.profile} (${d.dir})`);
  const state = d.live && [d.live.state, `process ${d.live.pid}`, d.live.entrypoint].filter(Boolean).join(", ");
  add("Status", d.status === "live" ? `live (${state})` : d.status === "done" ? "ended" : d.status === "locked" ? "can't be read" : "prompts only", d.status === "live" ? GREEN : "");
  add("Active", d.start && `${when(d.start)} to ${when(d.end)}`);
  add("Duration", d.duration !== null && lasted(d.duration) + (d.turns ? `, of which ${lasted(d.worked)} working in ${some(d.turns, "turn")}` : ""));
  rows.push([]);
  add("Models", d.models.map(model).join(", "));
  add("Effort", d.effort);
  add("Cost", d.cost !== null && `~${dollars(d.cost, d.partial)}, Claude Code's own estimate` + (d.partial ? ", without what was done since it last closed" : ""));
  if (Object.keys(d.usage).length) add("Tokens", `${count(sum(d.usage, "input"))} in, ${count(sum(d.usage, "output"))} out, ${count(sum(d.usage, "cacheRead"))} read from cache, ${count(sum(d.usage, "cacheWrite"))} written to it`);
  add("Lines", d.added !== null && `+${d.added.toLocaleString("en-US")} −${(d.removed ?? 0).toLocaleString("en-US")}`);
  add("Files edited", d.edited ? String(d.edited) : null);
  add("Prompts", String(d.prompts.length));
  add("Errors", d.errors ? some(d.errors, "tool call") + " failed" : null);
  add("Compacted", d.compactions ? some(d.compactions, "time") : null);
  rows.push([]);
  add("Folder", d.folder);
  add("Branches", d.branches.join(", "));
  add("Pull requests", d.prs.map((p) => `#${p.number}  ${p.url}`));
  add("Continues", d.from && `${d.from.id}${d.from.via ? `, after /${d.from.via}` : ""}`);
  add("Claude Code", d.version);
  if (d.files.length) rows.push([]);
  add("Transcript", d.file);
  add("Sizes", d.files.map((f) => `${padStart(bytes(f.bytes), 9)}  ${f.name}${f.name === "transcript" ? "" : ` (${some(f.files, "file")})`}`));
  return rows;
}

// A tool's name in `room` cells. The tools of an MCP server differ only at the end of theirs.
const called = (name, room) => (name.startsWith("mcp__") ? fitEnd : fit)(name, room);

// What a tool was given, on up to two rows of `max` cells. A path that's longer loses its start:
// its end is what tells two files of a folder apart.
function given(text, max, isPath) {
  if (!isPath) return clip(text, max, 2);
  let size = 2 * max, rows;
  do rows = wrap(fitEnd(text, size--), max); while (rows.length > 2);
  return rows;
}

function trace(d, columns) {
  if (!d.trace.length) return nothing("Nothing happened in it yet.", columns);
  const rows = [], narrow = columns < NARROW;
  // Paths as short as they can be, so that their ends fit.
  const near = (text) => (d.folder ? text.replaceAll(d.folder + "/", "") : text).replaceAll(home() + "/", "~/");
  let last = null;
  for (const e of d.trace) {
    if (e.at && day(e.at) !== last) { last = day(e.at); rows.push([["  " + last, BOLD]]); }
    const time = narrow ? [padEnd(e.at ? " " + seconds(e.at) : "", 10), DIM] : [padEnd(e.at ? "  " + seconds(e.at) : "", 12), DIM];
    // What was said is cut to a row, or to three in a narrow block.
    const say = (mark, text, style) => (narrow ? clip(plain(text), columns - 12, 3) : [text])
      .forEach((line, i) => rows.push([i ? [" ".repeat(10)] : time, [(i ? " " : mark) + " " + line, style]]));
    if (e.kind === "prompt") say("❯", e.text, "1;36");
    if (e.kind === "reply") say(" ", e.text);
    if (e.kind === "error") say("✗", (e.name ? (narrow ? called(clean(e.name), columns - 14) : clean(e.name)) + ": " : "") + (e.text || "failed"), RED);
    if (e.kind === "turn") rows.push([time, ["⏱ turn of " + lasted(e.ms), DIM]]);
    if (e.kind === "recap") say("※", e.text, MAGENTA);
    if (e.kind === "compact") rows.push([time, ["≡ context compacted", YELLOW]]);
    if (e.kind === "tool") {
      // How long it took, at the end of the row, when it was a second or more.
      const took = e.ms >= 1000 ? " " + lasted(e.ms) + " " : "", tool = clean(e.name) || "?";
      if (!narrow) {
        const name = padEnd("  " + fit(tool, 14), 17), room = Math.max(0, columns - width(time[0]) - width(name) - width(took));
        rows.push([time, [name, GREEN], [padEnd(fit(near(e.text), room), room), DIM], [took, YELLOW]]);
        continue;
      }
      // In a narrow block, what it was given goes below its name when it doesn't fit beside it,
      // and so does how long it took when that leaves too little of the name.
      const all = Math.max(2, columns - 12), text = plain(near(e.text)), tight = all - width(took) < Math.min(12, width(tool)), end = tight ? "" : took;
      const name = called(tool, all - width(end)), room = Math.max(0, all - width(name) - width(end)), beside = width(text) < room;
      rows.push([time, ["  " + name, GREEN], [padEnd(beside ? " " + text : "", room), DIM], [end, YELLOW]]);
      if (!beside && text) for (const line of given(text, all, /^(Read|Edit|MultiEdit|Write|NotebookEdit)$/.test(tool) || /^\/\S*$/.test(e.text))) rows.push([[" ".repeat(12) + line, DIM]]);
      if (tight && took) rows.push([[" ".repeat(11) + took, YELLOW]]);
    }
  }
  return rows;
}

function prompts(d, columns) {
  const all = [...d.prompts.map((p) => ({ ...p, by: "you" })), ...d.recaps.map((r) => ({ ...r, by: "recap" }))].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (!all.length) return nothing("No prompt was typed in it yet.", columns);
  const rows = [];
  for (const p of all) {
    rows.push([], [["  " + (p.at ? when(p.at) : "–"), DIM], ["  " + p.by, p.by === "you" ? "1;36" : MAGENTA]]);
    for (const line of p.text.split("\n").flatMap((l) => wrap(plain(l), columns - 4))) rows.push([["  " + line]]);
  }
  return rows;
}

function context(d, columns) {
  const rows = [[]], narrow = columns < NARROW;
  // The table's columns, or without room for them all, a few short rows for each model.
  const table = columns >= 2 + 22 + 6 * 12;
  const stack = ([name, input, write, read, share, output, cost], style) => {
    const title = fit(name, columns - 4 - width(cost));
    rows.push([["  " + title, style || BOLD], [padStart(cost, columns - 3 - width(title)), style]]);
    for (const line of [`${input} in, ${output} out`, `${read} read from cache${share === "–" ? "" : ` (${share})`}`, `${write} written to it`]) rows.push([["    " + line]]);
    rows.push([]);
  };
  const cell = (values, style) => (table ? rows.push([["  " + padEnd(fit(values[0], 20), 22), style], ...values.slice(1).map((v) => [padStart(v, 12), style])]) : stack(values, style));
  const line = (name, u) => {
    const asked = u.input + u.cacheRead + u.cacheWrite;
    return [name, count(u.input), count(u.cacheWrite), count(u.cacheRead), asked ? Math.round((u.cacheRead / asked) * 100) + "%" : "–", count(u.output), dollars(u.cost)];
  };
  const models = Object.entries(d.usage).sort(([, a], [, b]) => (b.cost ?? 0) - (a.cost ?? 0) || b.output - a.output);
  if (models.length) {
    if (table) cell(["MODEL", "INPUT", "CACHE WRITE", "CACHE READ", "FROM CACHE", "OUTPUT", "COST"], DIM);
    for (const [name, u] of models) cell(line(model(name), u), "");
    if (models.length > 1) {
      const all = Object.fromEntries(["input", "cacheWrite", "cacheRead", "output"].map((k) => [k, sum(d.usage, k)]));
      cell(line("all", { ...all, cost: models.some(([, u]) => u.cost !== null) ? sum(d.usage, "cost") : null }), BOLD);
    }
    if (d.partial || d.cost === null) rows.push(...told("Without subagents, which Claude Code adds when the session closes.", columns), []);
    else if (table) rows.push([]);
  }
  if (d.context) field(rows, "Last reply", `${count(d.context)} tokens of context`, columns);
  field(rows, "Skills", most(d.skills).map(([name, n]) => name + (n > 1 ? ` ×${n}` : "")).join(", ") || "none", columns);
  rows.push([]);
  // The tools' names, how often each was used, and a bar for that, which a long name leaves room
  // for. In a narrow block their label is above them, and so is a name too long for that, whole:
  // the tools of an MCP server differ only at the end.
  const tools = most(d.tools), top = tools[0]?.[1] ?? 1, before = narrow ? 4 : 17, number = narrow ? String(top).length + 2 : 7;
  const beside = Math.max(4, Math.min(narrow ? Infinity : 40, columns - before - number - 9)), above = (name) => narrow && width(clean(name)) > beside;
  const widest = Math.max(4, ...tools.map(([name]) => (above(name) ? 0 : Math.min(beside, width(name)))));
  const room = Math.max(0, Math.min(40, columns - widest - before - number - 2));
  if (narrow && tools.length) rows.push([["  Tools", DIM]]);
  for (const [i, [name, n]] of tools.entries()) {
    if (above(name)) for (const line of wrap(clean(name), columns - before)) rows.push([[" ".repeat(before) + line]]);
    rows.push([[padEnd(narrow || i ? "" : "  Tools", before), DIM], [padEnd(above(name) ? "" : fit(clean(name), widest), widest)], [padStart(String(n), number) + " "], ["█".repeat(Math.max(1, Math.round((n / top) * room))), CYAN]]);
  }
  if (!tools.length) field(rows, "Tools", "none", columns);
  return rows;
}

const STATES = { completed: ["✓", GREEN], running: ["●", CYAN], failed: ["✗", RED], killed: ["✗", RED], stopped: ["■", YELLOW] };

function tasks(d, columns) {
  if (!d.agents.length) return nothing(d.gone ? missing(d) : "It started no subagents.", columns);
  const cells = d.agents.map((a) => [clean(a.state) || "unknown", clean(a.type) || "–", model(clean(a.model) || null), a.start ? lasted((a.state === "running" ? Date.now() : a.end) - a.start) : "–", clean(a.description) || "–"]);
  const head = ["STATE", "TYPE", "MODEL", "TIME", "DESCRIPTION"];
  const sizes = head.map((h, i) => Math.min(24, Math.max(width(h), ...cells.map((c) => width(c[i])))));
  // Without room for about 20 cells of the descriptions, they go above the rest.
  const room = columns - 4 - sizes.slice(0, 4).reduce((sum, size) => sum + size + 2, 0);
  if (columns < NARROW || room < Math.min(20, sizes[4])) {
    return cells.flatMap(([state, type, name, time, description]) => {
      const [mark, style] = STATES[state] ?? ["?", YELLOW];
      return [[],
        ...wrap(description, columns - 5).map((line, i) => [[i ? "    " : `  ${mark} `, style], [line, BOLD]]),
        ...joined([state, type, name, time].filter((one) => one !== "–"), columns - 5).map((line) => [["    " + line, DIM]])];
    });
  }
  const row = (c, mark, style) => [["  " + mark + " ", style], [padEnd(c[0], sizes[0] + 2), style], ...[1, 2, 3].map((i) => [padEnd(fit(c[i], sizes[i]), sizes[i] + 2), style === DIM ? DIM : ""]), [c[4], style === DIM ? DIM : BOLD]];
  return [[], row(head, " ", DIM), ...cells.map((c) => row(c, ...(STATES[c[0]] ?? ["?", YELLOW])))];
}

function data(d, columns, page) {
  if (d.gone) return nothing(missing(d), columns);
  if (!page) return nothing("Reading…", columns);
  if (page.error) return nothing("Can't read the records: " + clean(page.error), columns);
  const rows = [];
  for (const r of page.records) {
    const name = [["  #" + r.n, BOLD], ["  " + clean(r.type), CYAN]], size = [`  ${r.at ? `${when(r.at)}:${seconds(r.at).slice(-2)}  ` : ""}${bytes(r.bytes)}`, DIM];
    if (columns < NARROW) rows.push(name, [size]);
    else rows.push([...name, size]);
    for (const line of wrap(plain(r.text), columns - 4)) rows.push([["  " + line]]);
    if (r.cut) rows.push([[`  … and ${bytes(r.cut)} more`, YELLOW]]);
    rows.push([]);
  }
  return rows;
}

const TABS = [["Overview", overview], ["Trace", trace], ["Prompt", prompts], ["Context", context], ["Tasks", tasks], ["Data", data]];

module.exports = { TABS, some };
