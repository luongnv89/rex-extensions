"use strict";
// The tabs of the detail view: each turns what reader.js knows of a session into rows, as
// view.js draws them. A row is a list of pieces, [text, SGR codes], cut to the width there.
const { width, fit, wrap, padEnd, padStart, clock, when, lasted, dollars, count, bytes } = require("./text.js");
const { plain, clean, home } = require("./reader.js");

const BOLD = "1", DIM = "90", RED = "31", GREEN = "32", YELLOW = "33", MAGENTA = "35", CYAN = "36";

const seconds = (ms) => `${clock(ms)}:${String(new Date(ms).getSeconds()).padStart(2, "0")}`;
const day = (ms) => new Date(ms).toDateString();
const some = (n, one, more = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const most = (counts) => Object.entries(counts).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
const model = (name) => (name ?? "–").replace(/^claude-/, "");
const nothing = (text) => [[], [["  " + text, DIM]]];
const GONE = "Its transcript is gone, so only what was kept of it shows.", LOCKED = "Its transcript can't be read, so only what was kept of it shows.";
const missing = (d) => (d.status === "locked" ? LOCKED : GONE);

// A label, and its text beside it on as many rows as it takes.
function field(rows, label, text, columns, style = "") {
  if (text === null || text === undefined || text === "") return;
  wrap(plain(text), columns - 18).forEach((line, i) => rows.push([[padEnd(i ? "" : "  " + label, 17), DIM], [line, style]]));
}

const sum = (usage, key) => Object.values(usage).reduce((n, u) => n + u[key], 0);

function overview(d, columns) {
  const rows = [[]];
  const add = (label, text, style) => field(rows, label, text, columns, style);
  if (d.gone) rows.push([["  " + missing(d), YELLOW]], []);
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
  d.prs.forEach((p, i) => add(i ? "" : "Pull requests", `#${p.number}  ${p.url}`));
  add("Continues", d.from && `${d.from.id}${d.from.via ? `, after /${d.from.via}` : ""}`);
  add("Claude Code", d.version);
  if (d.files.length) rows.push([]);
  add("Transcript", d.file);
  d.files.forEach((f, i) => add(i ? "" : "Sizes", `${padStart(bytes(f.bytes), 9)}  ${f.name}${f.name === "transcript" ? "" : ` (${some(f.files, "file")})`}`));
  return rows;
}

function trace(d, columns) {
  if (!d.trace.length) return nothing("Nothing happened in it yet.");
  const rows = [];
  // Paths as short as they can be, so that their ends fit.
  const near = (text) => (d.folder ? text.replaceAll(d.folder + "/", "") : text).replaceAll(home() + "/", "~/");
  let last = null;
  for (const e of d.trace) {
    if (e.at && day(e.at) !== last) { last = day(e.at); rows.push([["  " + last, BOLD]]); }
    const time = [padEnd(e.at ? "  " + seconds(e.at) : "", 12), DIM];
    if (e.kind === "prompt") rows.push([time, ["❯ " + e.text, "1;36"]]);
    if (e.kind === "reply") rows.push([time, ["  " + e.text]]);
    if (e.kind === "error") rows.push([time, ["✗ " + (e.name ? clean(e.name) + ": " : "") + (e.text || "failed"), RED]]);
    if (e.kind === "turn") rows.push([time, ["⏱ turn of " + lasted(e.ms), DIM]]);
    if (e.kind === "recap") rows.push([time, ["※ " + e.text, MAGENTA]]);
    if (e.kind === "compact") rows.push([time, ["≡ context compacted", YELLOW]]);
    if (e.kind === "tool") {
      // How long it took, at the end of the row, when it was a second or more.
      const took = e.ms >= 1000 ? " " + lasted(e.ms) + " " : "";
      const name = padEnd("  " + fit(clean(e.name) || "?", 14), 17), room = Math.max(0, columns - 12 - 17 - width(took));
      rows.push([time, [name, GREEN], [padEnd(fit(near(e.text), room), room), DIM], [took, YELLOW]]);
    }
  }
  return rows;
}

function prompts(d, columns) {
  const all = [...d.prompts.map((p) => ({ ...p, by: "you" })), ...d.recaps.map((r) => ({ ...r, by: "recap" }))].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (!all.length) return nothing("No prompt was typed in it yet.");
  const rows = [];
  for (const p of all) {
    rows.push([], [["  " + (p.at ? when(p.at) : "–"), DIM], ["  " + p.by, p.by === "you" ? "1;36" : MAGENTA]]);
    for (const line of p.text.split("\n").flatMap((l) => wrap(plain(l), columns - 4))) rows.push([["  " + line]]);
  }
  return rows;
}

function context(d, columns) {
  const rows = [[]];
  const cell = (values, style) => rows.push([["  " + padEnd(fit(values[0], 20), 22), style], ...values.slice(1).map((v) => [padStart(v, 12), style])]);
  const line = (name, u) => {
    const asked = u.input + u.cacheRead + u.cacheWrite;
    return [name, count(u.input), count(u.cacheWrite), count(u.cacheRead), asked ? Math.round((u.cacheRead / asked) * 100) + "%" : "–", count(u.output), dollars(u.cost)];
  };
  const models = Object.entries(d.usage).sort(([, a], [, b]) => (b.cost ?? 0) - (a.cost ?? 0) || b.output - a.output);
  if (models.length) {
    cell(["MODEL", "INPUT", "CACHE WRITE", "CACHE READ", "FROM CACHE", "OUTPUT", "COST"], DIM);
    for (const [name, u] of models) cell(line(model(name), u), "");
    if (models.length > 1) {
      const all = Object.fromEntries(["input", "cacheWrite", "cacheRead", "output"].map((k) => [k, sum(d.usage, k)]));
      cell(line("all", { ...all, cost: models.some(([, u]) => u.cost !== null) ? sum(d.usage, "cost") : null }), BOLD);
    }
    if (d.partial || d.cost === null) rows.push([["  Without subagents, which Claude Code adds when the session closes.", DIM]]);
    rows.push([]);
  }
  if (d.context) field(rows, "Last reply", `${count(d.context)} tokens of context`, columns);
  field(rows, "Skills", most(d.skills).map(([name, n]) => name + (n > 1 ? ` ×${n}` : "")).join(", ") || "none", columns);
  rows.push([]);
  const tools = most(d.tools), widest = Math.max(4, ...tools.map(([name]) => Math.min(40, width(name))));
  const top = tools[0]?.[1] ?? 1, room = Math.max(0, Math.min(40, columns - widest - 14));
  for (const [i, [name, n]] of tools.entries()) {
    rows.push([[padEnd(i ? "" : "  Tools", 17), DIM], [padEnd(fit(clean(name), widest), widest)], [padStart(String(n), 7) + " "], ["█".repeat(Math.max(1, Math.round((n / top) * room))), CYAN]]);
  }
  if (!tools.length) field(rows, "Tools", "none", columns);
  return rows;
}

const STATES = { completed: ["✓", GREEN], running: ["●", CYAN], failed: ["✗", RED], killed: ["✗", RED], stopped: ["■", YELLOW] };

function tasks(d) {
  if (!d.agents.length) return nothing(d.gone ? missing(d) : "It started no subagents.");
  const cells = d.agents.map((a) => [clean(a.state) || "unknown", clean(a.type) || "–", model(clean(a.model) || null), a.start ? lasted((a.state === "running" ? Date.now() : a.end) - a.start) : "–", clean(a.description) || "–"]);
  const head = ["STATE", "TYPE", "MODEL", "TIME", "DESCRIPTION"];
  const sizes = head.map((h, i) => Math.min(24, Math.max(width(h), ...cells.map((c) => width(c[i])))));
  const row = (c, mark, style) => [["  " + mark + " ", style], [padEnd(c[0], sizes[0] + 2), style], ...[1, 2, 3].map((i) => [padEnd(fit(c[i], sizes[i]), sizes[i] + 2), style === DIM ? DIM : ""]), [c[4], style === DIM ? DIM : BOLD]];
  return [[], row(head, " ", DIM), ...cells.map((c) => row(c, ...(STATES[c[0]] ?? ["?", YELLOW])))];
}

function data(d, columns, page) {
  if (d.gone) return nothing(missing(d));
  if (!page) return nothing("Reading…");
  if (page.error) return nothing("Can't read the records: " + clean(page.error));
  const rows = [];
  for (const r of page.records) {
    rows.push([["  #" + r.n, BOLD], ["  " + clean(r.type), CYAN], [`  ${r.at ? `${when(r.at)}:${seconds(r.at).slice(-2)}  ` : ""}${bytes(r.bytes)}`, DIM]]);
    for (const line of wrap(plain(r.text), columns - 4)) rows.push([["  " + line]]);
    if (r.cut) rows.push([[`  … and ${bytes(r.cut)} more`, YELLOW]]);
    rows.push([]);
  }
  return rows;
}

const TABS = [["Overview", overview], ["Trace", trace], ["Prompt", prompts], ["Context", context], ["Tasks", tasks], ["Data", data]];

module.exports = { TABS, some };
