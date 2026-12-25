"use strict";
// What a rex-sessions block shows, and what its keys and clicks do. It has no Rex, files or
// processes: helper.js gives it the sessions and `io`, what it can ask for.
//
//   io.draw()                      the frame changed
//   io.refresh()                   read the sessions again
//   io.ask({ title, text })        ask for a line of text, which comes back to answer()
//   io.act(what, session)          "focus", "resume", "fork", "copy" or "delete"
//   io.open(session)               read all of it, which comes back to setDetail()
//   io.page(session, n)            read a page of its records, which comes back to setPage()
//   io.quit()                      close the block
//
// A frame is a list of rows, a row a list of pieces: text, or [text, SGR codes]. The codes
// are those rex_sessions_block.lua knows.
const { stats, plain } = require("./reader.js");
const { TABS, some } = require("./detail.js");
const { width, fit, wrap, padEnd, padStart, when, lasted, dollars } = require("./text.js");

const BOLD = "1", REVERSE = "7", DIM = "90", RED = "31", GREEN = "32", YELLOW = "33", CYAN = "36";
// How long Delete waits for its second press, and how long a note stays. A second press
// sooner than SURE_MS is a double click or a key held down, whose first repeat comes after
// half a second, and not an answer.
const ARMED_MS = 8000, NOTE_MS = 8000, SURE_MS = 1000;

// One row, filled from the left. A piece can have something a click on it does.
class Row {
  constructor(room) { this.room = room; this.x = 0; this.pieces = []; this.hits = []; }
  add(text, style = "", act = null) {
    // The one place all text goes through: none of it can hold a control character after.
    text = fit(plain(text), this.room - this.x);
    if (!text) return this;
    const w = width(text);
    if (act) this.hits.push([this.x, this.x + w, act]);
    this.pieces.push(style ? [text, style] : text);
    this.x += w;
    return this;
  }
  to(x) { return this.add(" ".repeat(Math.max(0, x - this.x))); }
}

const nameOf = (s) => s.title ?? s.firstPrompt ?? "(no prompt yet)";
const STATUS = { live: "live", done: "ended", prompts: "prompts only", locked: "can't be read" };
const STATUSES = [null, "live", "done", "prompts", "locked"];

// The table's columns: what a sort compares, and whether the most comes first.
const COLUMNS = {
  time: { label: "TIME", of: (s) => (s.status === "live" ? Infinity : s.end), down: true },
  profile: { label: "PROFILE", of: (s) => s.profile.toLowerCase(), down: false },
  title: { label: "TITLE", of: (s) => nameOf(s).toLowerCase(), down: false },
  duration: { label: "DURATION", of: (s) => s.duration, down: true },
  cost: { label: "COST", of: (s) => s.cost, down: true },
};
const ORDER = Object.keys(COLUMNS);

// What a search looks in: a session's titles, prompts, ID, profile, branches and pull requests.
const searched = (s) => [s.title, s.firstPrompt, ...(s.typed ?? []).map((p) => p.text), s.id, s.profile, ...s.branches, ...s.prs.map((p) => "#" + p.number)]
  .filter(Boolean).join("\n").toLowerCase();

class View {
  constructor(io, { columns, rows, state } = {}) {
    this.io = io;
    this.columns = columns;
    this.rows = rows;
    const { sort, down, profile, status, query, open, tab } = state ?? {};
    this.sort = COLUMNS[sort] ? sort : "time";
    this.down = typeof down === "boolean" ? down : COLUMNS[this.sort].down;
    this.profile = typeof profile === "string" ? profile : null;
    this.status = STATUSES.includes(status) ? status : null;
    this.query = typeof query === "string" ? query : "";
    this.scan = null;
    this.error = null;
    this.reading = true;
    this.chosen = null; // the selected session's key
    this.top = 0;
    this.armed = null; // the session whose Delete was pressed once
    this.said = null;
    this.hits = [];
    // The session in the detail view: { key, tab, top, data, page }, or null for the list.
    this.detail = typeof open === "string" ? { key: open, tab: TABS[tab] ? tab : 0, top: 0, data: null, page: null, asked: null } : null;
  }

  // What is saved with the block, so it looks the same after the server restarts.
  get state() {
    return { sort: this.sort, down: this.down, profile: this.profile, status: this.status, query: this.query, open: this.detail?.key ?? null, tab: this.detail?.tab ?? 0 };
  }

  // ── What it is told ───────────────────────────────────────────────────────

  resize(columns, rows) { this.columns = columns; this.rows = rows; this.show(); }

  setScan(scan) {
    const before = this.shown(), at = before.findIndex((s) => s.key === this.chosen);
    const seen = at < 0 || (at >= this.top && at < this.top + this.room()), first = before[this.top]?.key;
    this.scan = scan;
    this.error = null;
    this.reading = false;
    // The selected session can be gone: then the one that took its place.
    const list = this.shown();
    if (!list.some((s) => s.key === this.chosen)) this.chosen = (list[Math.min(Math.max(at, 0), list.length - 1)] ?? null)?.key ?? null;
    if (this.detail) {
      const s = this.current(), known = this.detail.data;
      if (!s) this.back();
      else if (!known || known.size !== s.size || known.end !== s.end || known.status !== s.status) {
        this.io.open(s);
        // The page it's on, read again where it is. On another tab, it's read when Data opens.
        if (this.onData) this.ask(s, this.detail.asked ?? 0);
        else this.detail.page = this.detail.asked = null;
      }
    }
    // The rows stay where they are, under the pointer too, unless the list is at its start.
    const same = this.top > 0 ? list.findIndex((s) => s.key === first) : 0;
    if (same >= 0) this.top = same;
    if (seen) this.show();
    else this.io.draw();
  }

  get onData() { return Boolean(this.detail) && TABS[this.detail.tab][0] === "Data"; }

  // The frame couldn't be drawn. The list can, where the details were the trouble.
  setBroken(message) { this.detail = null; this.setError(message); }

  setDetail(key, data) {
    if (this.detail?.key !== key) return; // another was opened meanwhile
    this.detail.data = data;
    this.io.draw();
  }

  // Page `n` of the records, or { error }.
  setPage(key, n, page) {
    if (this.detail?.key !== key || this.detail.asked !== n) return; // another was asked for meanwhile
    this.detail.page = page;
    this.detail.asked = page.page ?? n; // past the last, it's the last
    this.io.draw();
  }

  setError(message) { this.error = message; this.reading = false; this.show(); }
  setReading() { this.reading = true; this.io.draw(); }

  // A line above the keys, for a while.
  note(text, style = "") {
    clearTimeout(this.said?.timer);
    const timer = setTimeout(() => { this.said = null; this.io.draw(); }, NOTE_MS);
    timer.unref?.();
    this.said = { text, style, timer };
    this.io.draw();
  }

  // The text `io.ask` asked for, or null when the prompt was left.
  answer(text) {
    if (text === null) return;
    this.query = text.trim();
    this.first();
  }

  // ── The list ──────────────────────────────────────────────────────────────

  shown() {
    if (!this.scan) return [];
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    const { of } = COLUMNS[this.sort];
    const missing = (v) => v === null || v === undefined;
    return this.scan.sessions
      .filter((s) => (!this.profile || s.profile === this.profile) && (!this.status || s.status === this.status))
      .filter((s) => { const text = words.length ? searched(s) : ""; return words.every((w) => text.includes(w)); })
      .map((s) => [of(s), s])
      .sort(([a, x], [b, y]) => {
        // One without a value comes last, whichever way the rest goes.
        if (missing(a) || missing(b)) return missing(a) - missing(b) || (y.end ?? 0) - (x.end ?? 0);
        const by = a === b ? 0 : a < b ? -1 : 1;
        return (this.down ? -by : by) || (y.end ?? 0) - (x.end ?? 0);
      })
      .map(([, s]) => s);
  }

  get filtered() { return Boolean(this.query || this.profile || this.status); }
  selected() { const list = this.shown(); return list.find((s) => s.key === this.chosen) ?? list[0] ?? null; }

  // After the list changed: its first row.
  first() { this.chosen = this.shown()[0]?.key ?? null; this.top = 0; this.armed = null; this.io.draw(); }

  // Draws with the selected row in view.
  show() {
    const at = this.shown().findIndex((s) => s.key === this.chosen);
    if (at >= 0) this.top = Math.min(Math.max(this.top, at - this.room() + 1), at);
    this.io.draw();
  }

  move(by) {
    const list = this.shown();
    if (!list.length) return;
    const at = list.findIndex((s) => s.key === this.chosen);
    this.chosen = list[Math.min(Math.max((at < 0 ? 0 : at) + (at < 0 ? 0 : by), 0), list.length - 1)].key;
    this.show();
  }

  sortBy(column) {
    if (this.sort === column) this.down = !this.down;
    else { this.sort = column; this.down = COLUMNS[column].down; }
    this.first();
  }

  nextOf(list, value, by = 1) { return list[(list.indexOf(value) + by + list.length) % list.length]; }

  filterProfile() {
    const all = [...new Set((this.scan?.sessions ?? []).map((s) => s.profile))].sort();
    this.profile = this.nextOf([null, ...all], this.profile);
    this.first();
  }

  filterStatus() { this.status = this.nextOf(STATUSES, this.status); this.first(); }
  clear() { this.query = ""; this.profile = this.status = null; this.first(); }
  search() { this.io.ask({ title: "Search titles, prompts, IDs, branches and #PRs", text: this.query }); }
  refresh() { this.io.refresh(); }

  // ── The detail view ───────────────────────────────────────────────────────

  // The session it shows, as the last scan has it.
  current() { return this.scan?.sessions.find((s) => s.key === this.detail?.key) ?? null; }

  open(s) {
    if (!s) return;
    this.chosen = s.key;
    this.armed = null;
    this.detail = { key: s.key, tab: 0, top: 0, data: null, page: null, asked: null };
    this.io.open(s);
    this.io.draw();
  }

  back() { this.detail = null; this.armed = null; this.show(); }

  goTo(tab) {
    const d = this.detail;
    d.tab = (tab + TABS.length) % TABS.length;
    d.top = 0;
    if (this.onData && !d.page) this.turn(0);
    this.io.draw();
  }

  // Goes to a page of the Data tab.
  turn(page) {
    const s = this.current(), { page: now } = this.detail;
    if (!s || (now && !now.error && (page < 0 || page >= now.pages))) return;
    this.detail.top = 0;
    this.ask(s, page);
  }

  // Has a page of its records read, if there are any to read.
  ask(s, page) {
    if (!s.file || s.status === "locked" || this.detail.data?.gone) return;
    this.detail.asked = page;
    this.io.page(s, page);
  }

  // The rows of the tab, built again only when what they show changed.
  body() {
    const d = this.detail, made = this.made;
    if (made && made.data === d.data && made.tab === d.tab && made.page === d.page && made.columns === this.columns) return made.rows;
    const rows = d.data ? TABS[d.tab][1](d.data, this.columns, d.page) : [[], [["  Reading…", DIM]]];
    this.made = { data: d.data, tab: d.tab, page: d.page, columns: this.columns, rows };
    return rows;
  }

  scroll(by) {
    const d = this.detail, end = Math.max(0, this.body().length - this.room());
    d.top = Math.min(Math.max(d.top + by, 0), end);
    this.io.draw();
  }

  detailKey(name) {
    const { tab, page } = this.detail, turns = this.onData && page && !page.error;
    const most = Math.max(1, this.room() - 1);
    if (/^[1-9]$/.test(name) && TABS[name - 1]) return this.goTo(name - 1);
    switch (name) {
      case "escape": case "backspace": return this.back();
      case "tab": case "right": return this.goTo(tab + 1);
      case "shift+tab": case "left": return this.goTo(tab - 1);
      case "up": case "k": return this.scroll(-1);
      case "down": case "j": return this.scroll(1);
      case "pageup": return this.scroll(-most);
      case "pagedown": return this.scroll(most);
      case "home": return this.scroll(-Infinity);
      case "end": return this.scroll(Infinity);
      case "n": return turns ? this.turn(page.page + 1) : undefined;
      case "p": return turns ? this.turn(page.page - 1) : undefined;
      case "r": return this.refresh();
      default: return this.actionKey(name, this.current());
    }
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  // What can be done with a session: [key, label, action].
  actions(s) {
    return [
      s.status === "live" && ["space", "Focus", "focus"],
      s.status === "done" && ["space", "Resume", "resume"],
      s.status === "done" && ["f", "Fork", "fork"],
      ["c", "Copy ID", "copy"],
      s.status === "done" && ["x", "Delete", "delete"],
    ].filter(Boolean);
  }

  act(what, s = this.selected()) {
    if (!s || !this.actions(s).some(([, , name]) => name === what)) return;
    if (what === "delete" && this.isArmed(s) && !this.isSure()) { this.armed.at = Date.now(); this.drawIn(SURE_MS + 10); return; }
    if (what === "delete" && !this.isArmed(s)) {
      this.armed = { key: s.key, at: Date.now(), until: Date.now() + ARMED_MS };
      this.drawIn(SURE_MS + 10);
      this.drawIn(ARMED_MS + 10);
      return this.io.draw();
    }
    this.armed = null;
    this.io.act(what, s);
    this.io.draw();
  }

  drawIn(ms) { setTimeout(() => this.io.draw(), ms).unref?.(); }
  isSure() { return Date.now() - this.armed.at >= SURE_MS; }
  isArmed(s) { return this.armed?.key === s.key && Date.now() < this.armed.until; }

  // ── Input ─────────────────────────────────────────────────────────────────

  key(name) {
    if (name === "q") return this.io.quit();
    if (this.error) { if (name === "r") this.refresh(); return; }
    // Any other key takes the first press of Delete back.
    if (name !== "x" && this.armed) { this.armed = null; this.io.draw(); }
    if (this.detail) this.detailKey(name);
    else this.listKey(name);
  }

  listKey(name) {
    const page = Math.max(1, this.room() - 1);
    switch (name) {
      case "up": case "k": return this.move(-1);
      case "down": case "j": return this.move(1);
      case "pageup": return this.move(-page);
      case "pagedown": return this.move(page);
      case "home": return this.move(-Infinity);
      case "end": return this.move(Infinity);
      case "enter": return this.open(this.selected());
      case "/": return this.search();
      case "p": return this.filterProfile();
      case "t": return this.filterStatus();
      case "s": return this.sortBy(this.nextOf(ORDER, this.sort));
      case "o": return this.sortBy(this.sort);
      case "0": case "escape": return this.filtered ? this.clear() : undefined;
      case "r": return this.refresh();
      default: return this.actionKey(name, this.selected());
    }
  }

  actionKey(name, s) {
    const action = s && this.actions(s).find(([key]) => key === name);
    if (action) this.act(action[2], s);
  }

  // A click on cell `x` of row `y`, both from 0.
  click(x, y) {
    const hit = this.hits[y]?.find(([from, to]) => x >= from && x < to);
    if (hit) hit[2]();
  }

  wheel(by) {
    if (this.error) return;
    if (this.detail) return this.scroll(Math.sign(by) * 3);
    const most = Math.max(0, this.shown().length - this.room());
    this.top = Math.min(Math.max(this.top + Math.sign(by) * 3, 0), most);
    this.io.draw();
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  // The rows left between the three above and the two below, in the list and the detail view.
  room() { return Math.max(1, this.rows - 5); }

  frame() {
    const rows = this.error ? this.errorRows() : this.detail ? this.detailRows() : this.listRows();
    this.hits = rows.slice(0, this.rows).map((r) => r.hits);
    return rows.slice(0, this.rows).map((r) => r.pieces);
  }

  row() { return new Row(this.columns); }

  errorRows() {
    const rows = [this.row().add(" Claude Code sessions", BOLD), this.row().add(" r try again", CYAN, () => this.refresh()).add(" · ", DIM).add("q close", CYAN, () => this.io.quit())];
    for (const line of wrap(plain(this.error), this.columns - 2)) rows.push(this.row().add(" " + line, RED));
    return rows;
  }

  // A row with `left` cut to leave room for `right` at its end.
  ends(left, right) {
    const line = this.row(), end = this.columns - right.reduce((w, [text]) => w + width(text), 0);
    line.room = Math.max(0, end - 1);
    for (const piece of left) line.add(...piece);
    line.room = this.columns;
    line.to(end);
    for (const piece of right) line.add(...piece);
    return line;
  }

  statsRow() {
    const right = this.reading ? [["Reading… ", DIM]] : [["r Refresh ", CYAN, () => this.refresh()]];
    if (!this.scan) return this.ends([[" Claude Code sessions", BOLD]], right);
    const n = stats(this.scan.sessions);
    const long = [some(n.sessions, "session"), some(n.full, "full transcript"), `${n.live} live`, n.cost === null ? null : `~${dollars(n.cost)}`, some(n.prs, "pull request")].filter(Boolean).join(" · ");
    const short = [some(n.sessions, "session"), `${n.full} full`, `${n.live} live`, n.cost === null ? null : `~${dollars(n.cost)}`, some(n.prs, "PR")].filter(Boolean).join(" · ");
    const name = " " + this.scan.project.name + "  ";
    const room = this.columns - width(right[0][0]) - 1 - width(name);
    return this.ends([[name, BOLD], [width(long) <= room ? long : short]], right);
  }

  filterRow() {
    const line = this.row();
    const item = (key, text, on, act) => line.add(" ").add(key, CYAN, act).add(" " + text + " ", on ? BOLD : "", act).add(" ");
    item("/", this.query ? `"${fit(this.query, 24)}"` : "Search", this.query, () => this.search());
    item("p", "Profile: " + (this.profile ?? "all"), this.profile, () => this.filterProfile());
    item("t", "Status: " + (this.status ? STATUS[this.status] : "all"), this.status, () => this.filterStatus());
    item("s", `Sort: ${this.sort} ${this.down ? "↓" : "↑"}`, false, () => this.sortBy(this.nextOf(ORDER, this.sort)));
    if (this.filtered) item("0", "Clear", false, () => this.clear());
    return line;
  }

  // Where each column goes: [name, start, width]. A narrow block leaves out the cost, then the
  // duration, then the profile, so there's always room for the title.
  layout() {
    const names = Math.min(14, Math.max(7, ...(this.scan?.sessions ?? []).map((s) => width(s.profile))));
    const sizes = { time: 12, profile: names, duration: 9, cost: 8, action: 13 };
    const has = ["time", "profile", "duration", "cost", "action"];
    const rest = () => this.columns - 4 - has.reduce((sum, c) => sum + sizes[c] + 2, 0);
    for (const c of ["cost", "duration", "profile", "time"]) if (rest() < 20) has.splice(has.indexOf(c), 1);
    sizes.title = Math.max(1, rest());
    let x = 3;
    return ["time", "profile", "title", "duration", "cost", "action"].filter((c) => sizes[c] && (c === "title" || has.includes(c))).map((c) => {
      const at = [c, x, sizes[c]];
      x += sizes[c] + 2;
      return at;
    });
  }

  headRow(columns) {
    const line = this.row();
    for (const [c, x, w] of columns) {
      if (!COLUMNS[c]) continue;
      const label = COLUMNS[c].label + (this.sort === c ? (this.down ? "↓" : "↑") : "");
      line.to(x).add(c === "duration" || c === "cost" ? padStart(label, w) : padEnd(label, w), this.sort === c ? BOLD : DIM, () => this.sortBy(c));
    }
    return line;
  }

  sessionRow(s, columns) {
    const on = s.key === this.chosen, line = this.row(), style = on ? BOLD : "";
    // A click opens the session. One on its button does what the button says.
    const press = (action) => { this.chosen = s.key; this.armed = null; this.act(action, s); };
    line.add(on ? "›" : " ", CYAN).add(s.status === "live" ? "●" : " ", GREEN);
    for (const [c, x, w] of columns) {
      line.to(x);
      if (c === "time") line.add(padEnd(s.status === "live" ? "now" : when(s.end), w), s.status === "live" ? GREEN : style || DIM);
      if (c === "profile") line.add(padEnd(fit(s.profile, w), w), style);
      if (c === "title") line.add(padEnd(fit(nameOf(s), w), w), style || (s.file && s.status !== "locked" ? "" : DIM));
      if (c === "duration") line.add(padStart(lasted(s.duration), w), style || DIM);
      if (c === "cost") line.add(padStart(dollars(s.cost, s.partial), w), style || DIM);
      if (c !== "action") continue;
      const [action] = this.actions(s);
      if (!action || action[2] === "copy") line.add(STATUS[s.status], DIM);
      else line.add(`[${action[1]}]`, on ? REVERSE : CYAN, () => press(action[2]));
    }
    line.to(this.columns);
    line.hits.push([0, this.columns, () => this.open(s)]);
    return line;
  }

  listRows() {
    const columns = this.layout(), list = this.shown(), room = this.room();
    this.top = Math.min(this.top, Math.max(0, list.length - room));
    if (list.length && !list.some((s) => s.key === this.chosen)) this.chosen = list[0].key;
    const rows = [this.statsRow(), this.filterRow(), this.headRow(columns)];
    const part = list.slice(this.top, this.top + room);
    for (const s of part) rows.push(this.sessionRow(s, columns));
    if (this.scan && !list.length) rows.push(this.row().add(this.filtered ? "   No session matches. Press 0 to show them all." : "   No Claude Code session was started in this project yet.", DIM));
    while (rows.length < this.rows - 2) rows.push(this.row());
    const total = this.scan?.sessions.length ?? 0;
    const place = !list.length ? "" : `${this.top + 1}–${this.top + part.length} of ${list.length}` + (list.length < total ? ` (${total - list.length} hidden)` : "");
    rows.push(this.noteRow(place), this.keysRow(this.selected(), [["enter", "Details", () => this.open(this.selected())]]));
    return rows;
  }

  detailRows() {
    const d = this.detail, s = this.current() ?? d.data;
    const live = s?.status === "live";
    const rows = [this.ends([[" ‹ Back ", CYAN, () => this.back()], [" " + (s ? nameOf(s) : ""), BOLD]], s ? [[live ? "● live " : STATUS[s.status] + " ", live ? GREEN : DIM]] : [])];
    const tabs = this.row();
    TABS.forEach(([name], i) => tabs.add(` ${i + 1} ${name} `, i === d.tab ? REVERSE : "", () => this.goTo(i)));
    rows.push(tabs, this.row().add("─".repeat(this.columns), DIM));
    const body = this.body(), room = this.room();
    d.top = Math.min(d.top, Math.max(0, body.length - room));
    for (const pieces of body.slice(d.top, d.top + room)) {
      const line = this.row();
      for (const [text, style] of pieces) line.add(text, style);
      rows.push(line);
    }
    while (rows.length < this.rows - 2) rows.push(this.row());
    const more = [];
    let place = body.length > room ? `${d.top + 1}–${Math.min(d.top + room, body.length)} of ${body.length}` : "";
    if (this.onData && d.page && !d.page.error && !d.data?.gone) {
      place = `page ${d.page.page + 1} of ${d.page.pages} · ${some(d.page.total, "record")}`;
      if (d.page.page > 0) more.push(["p", "Previous", () => this.turn(d.page.page - 1)]);
      if (d.page.page < d.page.pages - 1) more.push(["n", "Next", () => this.turn(d.page.page + 1)]);
    }
    rows.push(this.noteRow(place), this.keysRow(this.current(), [["esc", "Back", () => this.back()], ...more]));
    return rows;
  }

  noteRow(place) { return this.ends(this.said ? [[" " + this.said.text, this.said.style]] : [], place ? [[place + " ", DIM]] : []); }

  // The last row: `first`, then what can be done with the session, each with its key.
  keysRow(s, first) {
    const line = this.row();
    for (const [key, label, act] of s ? first : []) line.add(" ").add(key, CYAN, act).add(` ${label} `, "", act).add(" ");
    for (const [key, label, what] of s ? this.actions(s) : []) {
      const sure = what === "delete" && this.isArmed(s);
      if (sure) line.add(" ").add(this.isSure() ? " x again deletes" : "Delete for good?", this.isSure() ? "7;31" : RED, () => this.act(what, s)).add(" ");
      else line.add(" ").add(key, CYAN, () => this.act(what, s)).add(` ${label} `, "", () => this.act(what, s)).add(" ");
    }
    return line.add(" ").add("q", CYAN, () => this.io.quit()).add(" Close", "", () => this.io.quit());
  }
}

module.exports = { View, Row, nameOf, STATUS, BOLD, REVERSE, DIM, RED, GREEN, YELLOW, CYAN };
