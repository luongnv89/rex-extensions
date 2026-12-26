#!/usr/bin/env node
// The open pull requests and issues of the repo you're in, read with `gh` (GitHub)
// or `glab` (GitLab), in a side pane of Rex: the Rex twin of herdr-github's panel.
// It follows the last focused pane of its own tab. Enter or a click opens a row in
// the browser.
//
// rex-github.lua starts it as `node panel.js --target BLOCK --cwd DIR`: the pane
// it opened beside, and that pane's folder. When panel.js is under $HOME, the path
// is resolved under the $HOME of the machine the pane runs on, through `sh -c`.
// Rex sets REX_BLOCK, the panel's pane; older Rex also set REX_SESSION.
//
// With `--block` it runs behind a Rex block instead of in a terminal (block-helper.js):
// it sends its lines as styled pieces, and gets keys, clicks and sizes as messages.
"use strict";
// oxlint-disable no-control-regex -- matching terminal escapes and control characters is on purpose here
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// Agent profiles: a copy of herdr-github's profiles module, with Rex's store path.
const P = require(path.join(__dirname, "profiles.cjs"));

const REX = process.env.REX_GITHUB_REX || "rex";
const SELF = process.env.REX_BLOCK || null;
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "rex-github");
const STALE = 120000;
const LIMIT = 50;
const POLL = 2000;
// GitHub's own status (#86): githubstatus.com's summary, read again once the last
// answer is STATUS_POLL old, and given up on after STATUS_TIMEOUT.
const STATUS_URL = "https://www.githubstatus.com/api/v2/status.json";
const STATUS_POLL = 60000;
const STATUS_TIMEOUT = 10000;
// The panel's width in columns until the user drags it to another (#16): about
// Rex's sidebar (291pt at 8pt a column). It takes at most MAX_SHARE of its split,
// so the other side stays usable. A saved width outside MIN_COLUMNS..MAX_COLUMNS
// is ignored.
const COLUMNS = 36;
const MIN_COLUMNS = 10, MAX_COLUMNS = 400;
const MAX_SHARE = 0.5;
// Columns each pane spends on its frame.
const CHROME = 2;

// ── Terminal ────────────────────────────────────────────────────────────────

const ESC = "\x1b[";
const sgr = (code) => (text) => `${ESC}${code}m${text}${ESC}0m`;
const bold = sgr("1"), invert = sgr("7");
// A role's color: the theme's own by its number, or, once the terminal has said what its
// colors are, that one made readable on its background (see toneFrom).
const role = (name, code) => (text) => ui.tone ? `${ESC}38;2;${ui.tone[name].join(";")}m${text}${ESC}0m` : `${ESC}${code}m${text}${ESC}0m`;
const muted = role("dim", "2"), dim = role("dim", "90"), green = role("green", "32"), red = role("red", "31"), yellow = role("yellow", "33"), accent = role("accent", "36");
// The lines between rows: fainter than any text.
const rule = role("line", "90");
// Text over a background that lasts through the resets inside it.
const over = (rgb, text) => { const on = `${ESC}48;2;${rgb.join(";")}m`; return on + text.replaceAll(`${ESC}0m`, `${ESC}0m${on}`) + `${ESC}0m`; };
// A button while it is pressed: a grey behind it, or underlined where the colors aren't known.
// Nothing else puts a background behind a button.
const pressed = (text) => ui.tone ? over(ui.tone.chip, bold(text)) : `${ESC}1;4m${text}${ESC}0m`;

// The colors a terminal answers OSC 10, 11 and 4 with, made into the panel's: the row
// selected and a label's chip are its background a little nearer its text, and each
// color that writes words is moved towards the text until it has 4.5:1 on all of them.
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const light = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function toneFrom({ fg, bg, red: r, green: g, yellow: y, accent: a }) {
  if (![fg, bg, r, g, y, a].every(Boolean)) return null;
  const row = mix(bg, fg, 0.07), chip = mix(bg, fg, 0.15);
  const readable = (c) => { for (let t = 0; t < 1; t += 0.05) { const m = mix(c, fg, t); if ([bg, row, chip].every((b) => contrast(m, b) >= 4.5)) return m; } return fg; };
  return { bg, fg, row, chip, line: mix(bg, fg, 0.25), dim: readable(mix(bg, fg, 0.55)), red: readable(r), green: readable(g), yellow: readable(y), accent: readable(a) };
}
const COLORS = { 10: "fg", 11: "bg", "4;1": "red", "4;2": "green", "4;3": "yellow", "4;6": "accent" };
const ASK_COLORS = Object.keys(COLORS).map((c) => `\x1b]${c};?\x1b\\`).join("");
const answered = {};
// Asked at start, and when the tab comes back into view, as the theme can have changed.
let asked = 0, awaited = 0;
function askColors() {
  asked = Date.now();
  awaited = Object.keys(COLORS).length;
  process.stdout.write(ASK_COLORS);
}
// How long an answer may take, and how long an esc that may be its first byte waits.
const ANSWER_MS = 1000, ESC_MS = 60;
// Takes the terminal's answers out of what it sends, so none of it is read as keys. One
// cut between two chunks waits for its rest.
let partial = "";
function takeColors(str) {
  str = partial + str;
  partial = "";
  let heard = false;
  str = str.replace(/\x1b\](1[01]|4;\d+);rgba?:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)[^\x07\x1b]*(?:\x07|\x1b\\)/gi, (_, code, ...hexes) => {
    awaited--;
    if (COLORS[code]) { answered[COLORS[code]] = hexes.slice(0, 3).map((h) => Math.round((parseInt(h, 16) / (16 ** h.length - 1)) * 255)); heard = true; }
    return "";
  });
  const cut = str.match(/\x1b\](?:[14][0-9a-frgb;:/]{0,60}\x1b?)?$/i);
  if (cut) { partial = cut[0]; str = str.slice(0, cut.index); }
  // An answer cut after its first byte: that byte alone is esc, which closes the panel.
  // While answers are due it waits a moment for the rest, then counts as the key.
  else if (str.endsWith("\x1b") && awaited > 0 && Date.now() - asked < ANSWER_MS) {
    partial = "\x1b";
    str = str.slice(0, -1);
    setTimeout(() => { if (partial === "\x1b") { partial = ""; awaited = 0; onInput(Buffer.from("\x1b")); } }, ESC_MS);
  }
  if (heard) { const tone = toneFrom(answered); if (tone) { ui.tone = tone; draw(); } }
  return str;
}
const rgb = (hex) => {
  const n = parseInt(hex, 16);
  return /^[0-9a-f]{6}$/i.test(hex) ? sgr(`38;2;${n >> 16};${(n >> 8) & 255};${n & 255}`) : dim;
};
// An OSC 8 hyperlink: the terminal opens it on the machine you're sitting at, so
// Ctrl-click (or Cmd-click) works even when the panel runs on a remote host. Only a
// plain http(s) URL becomes a link; added after fit and wrap, it takes no cells.
// A visible URL, and a mode that is on: underlined, so neither rests on color alone.
const urlStyle = (text) => `${ESC}4m${accent(text)}`, switchedOn = (text) => `${ESC}1;4m${accent(text)}`;
const linkable = (u) => typeof u === "string" && /^https?:\/\//i.test(u) && !/[\x00-\x1f\x7f-\x9f]/.test(u);
const link = (u, text) => linkable(u) ? `\x1b]8;;${u}\x1b\\${text}\x1b]8;;\x1b\\` : text;

// Display width of one code point: 0 for combining marks, 2 for wide CJK and emoji.
function cellWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}
// A line as a terminal shows it, without colors or links.
const bare = (text) => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;[^\x07\x1b]*(?:\x1b\\|\x07)/g, "");
// A line with SGR codes and links, as the pieces the Rex block draws (rex_github_block.lua):
// a plain string, or [text, style, url]. The style is the codes in force, with a color given
// by its parts as #rrggbb: "1;4;#d73a4a". The url is there for a link only.
function spans(line) {
  const out = [];
  let codes = [], url = "", at = 0;
  const push = (text) => { if (text) out.push(url ? [text, codes.join(";"), url] : codes.length ? [text, codes.join(";")] : text); };
  for (const m of line.matchAll(/\x1b\[([0-9;]*)m|\x1b\]8;[^;]*;([^\x07\x1b]*)(?:\x1b\\|\x07)/g)) {
    push(line.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] !== undefined) { url = m[2]; continue; }
    const given = m[1].replace(/38;2;(\d+);(\d+);(\d+)/g, (_, r, g, b) => `#${[r, g, b].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`);
    for (const c of given.split(";")) {
      if (c === "" || c === "0") codes = [];
      else if (!codes.includes(c)) codes.push(c);
    }
  }
  push(line.slice(at));
  return out;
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
    out += ch; w += cw;
  }
  return out + "…";
}

// Keep the end, to `max` cells, starting with "…" when something was dropped: the
// view of a text field you type at the end of.
function tail(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  const chars = [...text];
  let out = "", w = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const cw = cellWidth(chars[i].codePointAt(0));
    if (w + cw > max - 1) break;
    out = chars[i] + out; w += cw;
  }
  return "…" + out;
}

// Word-wrap to at most `lines` lines of `max` cells; the last kept line ends in "…".
function wrap(text, max, lines) {
  max = Math.max(2, max);
  const out = [];
  let line = "";
  const push = () => { out.push(line); line = ""; };
  for (let word of text.split(" ").filter(Boolean)) {
    if (out.length > lines) break;
    if (line && width(line) + 1 + width(word) <= max) { line += " " + word; continue; }
    if (line) push();
    while (width(word) > max) {
      let head = "";
      for (const ch of word) { if (width(head + ch) > max) break; head += ch; }
      out.push(head); word = word.slice(head.length);
    }
    line = word;
  }
  if (line) push();
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  kept[lines - 1] = fit(kept[lines - 1] + "…", max);
  return kept;
}

// ── Row data (the same rules as the app panel) ──────────────────────────────

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))}mo`;
  return `${Math.floor(s / (86400 * 365))}y`;
}

// A PR's checks in one word: a failure beats pending beats pass.
const BAD = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];
function checks(rollup) {
  if (!rollup?.length) return null;
  if (rollup.some((c) => BAD.includes(c.conclusion) || BAD.includes(c.state))) return "fail";
  if (rollup.some((c) => (c.status && c.status !== "COMPLETED") || c.state === "PENDING" || c.state === "EXPECTED")) return "pending";
  return "pass";
}

// The first line of a CLI's error, past glab's boxed "ERROR" heading.
const firstLine = (text) => (text || "").split("\n").map((l) => l.trim()).find((l) => l && l !== "ERROR") ?? "";
// Terminal text must not carry control characters from a title or body.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const clean = (text) => (text || "")
  .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  })
  .replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028\u2029\ufeff]+/g, " ");

// A PR or issue body as one line of prose: no template comments, headings,
// code blocks, images, link targets, list or emphasis marks.
function plain(md) {
  return clean((md || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?(details|summary|br|hr|img|picture|source|video|p|div|span|a|b|i|em|strong|sub|sup|code|pre|kbd|blockquote|center|table|thead|tbody|tr|td|th|ul|ol|li|h[1-6])\b[^>]*>/gi, " ")
    .replace(/^\s{0,3}#{1,6}\s.*$/gm, " ")
    .replace(/^\s*[-=|: ]{3,}\s*$/gm, " ")
    .replace(/^\s*(>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/\*+|__|~~|`|\|/g, ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 800);
}

// ── Forges: GitHub through `gh`, GitLab through `glab` ──────────────────────
// Each turns its CLI's JSON into one shape the rows draw from:
//   repo  { name, url, merges?, autoDelete?, defaultBranch? }
//   pr    { ref, number, title, body, author, branch, head?, cross?, base?, draft, review, checks, conflicts, clear?, labels, closes, createdAt, updatedAt, url }
//   issue { ref, number, title, body, author, labels: [{ name, color }], createdAt, updatedAt, url }
// `number` is the bare number an agent is handed; `ref` is only for display. For a
// pull request's Merge button (#13), `head` is its head commit and, on GitHub,
// `merges` says which merge methods the repo allows. For the branch a merge
// deletes (#39), on GitHub: `cross` says whether the pull request comes from
// another repo (a fork), null when gh didn't say; `base` is the branch
// it merges into; `autoDelete` says whether GitHub already deletes a merged pull
// request's branch itself; `defaultBranch` is the repo's default branch, or null.
// `conflicts` says the forge found merge conflicts, and `clear`, on GitLab, that
// nothing blocks a merge. `closes` is the numbers of this repo's issues a merge closes
// (#147), null when gh didn't say.

const hex = (color) => (color || "").replace(/^#/, "");
// The labels of a row, given as names (whose colors come from the project's) or as
// { name, color }. Names are cleaned here, as titles are: they are drawn and picked from.
const labelsOf = (list, colors = {}) => (list ?? []).map((l) => (typeof l === "string"
  ? { name: clean(l), color: hex(Object.hasOwn(colors, l) ? colors[l] : "") } : { name: clean(l.name), color: hex(l.color) }));

// The issues a GitHub pull request closes, by gh's word: those of its own repo only, as
// another repo's have numbers of their own.
function closedByGitHub(p) {
  if (!Array.isArray(p.closingIssuesReferences)) return null;
  const repo = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\//.exec(p.url ?? "")?.[1].toLowerCase();
  return p.closingIssuesReferences.filter((r) => repo && `${r.repository?.owner?.login}/${r.repository?.name}`.toLowerCase() === repo && isNumber(r.number)).map((r) => r.number);
}

// The issues a GitLab merge request closes: glab's list doesn't say, so they are read from
// its description by GitLab's own default closing pattern ("Closes #1, #2 and #3"), for
// the project's own #N only. A description is anyone's text: no part of either pattern
// can match the same characters in two ways, so a long one can't stall the panel.
const CLOSING = /\b(?:[Cc]los(?:e[sd]?|ing)|[Ff]ix(?:e[sd]|ing)?|[Rr]esolv(?:e[sd]?|ing)|[Ii]mplement(?:s|ed|ing)?):? +(?=(?:issues? +)?#\d)/g;
const CLOSED = /(?:issues? +)?#(\d+)(?!\w)(?: *,(?: +and +| *)| +(?:and +)?)?/y;
function closedByGitLab(description) {
  const text = description || "", found = new Set();
  for (const m of text.matchAll(CLOSING)) {
    CLOSED.lastIndex = m.index + m[0].length;
    for (let r; (r = CLOSED.exec(text));) if (isNumber(Number(r[1]))) found.add(Number(r[1]));
  }
  return [...found];
}
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "review" };
// GitLab's merge status says when changes are requested or approval is missing,
// but not when a merge request is approved; its pipeline isn't in the list output.
const MERGE_REVIEW = { requested_changes: "changes", not_approved: "review" };

const FORGES = {
  github: {
    name: "GitHub", cli: "gh", prs: "Pull requests", pr: "pull request",
    repoArgs: ["repo", "view", "--json", "nameWithOwner,url,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed,deleteBranchOnMerge,defaultBranchRef"],
    prArgs: ["pr", "list", "--limit", String(LIMIT), "--json", "number,title,body,author,isDraft,headRefName,headRefOid,isCrossRepository,baseRefName,updatedAt,url,reviewDecision,statusCheckRollup,mergeable,labels,createdAt,closingIssuesReferences"],
    issueArgs: ["issue", "list", "--limit", String(LIMIT), "--json", "number,title,body,author,labels,createdAt,updatedAt,url"],
    repo: (r) => ({
      name: r.nameWithOwner, url: r.url, merges: { squash: r.squashMergeAllowed, merge: r.mergeCommitAllowed, rebase: r.rebaseMergeAllowed },
      autoDelete: r.deleteBranchOnMerge === true, defaultBranch: typeof r.defaultBranchRef?.name === "string" ? r.defaultBranchRef.name : null,
    }),
    toPr: (p) => ({
      ref: `#${p.number}`, number: p.number, title: clean(p.title), body: plain(p.body), author: p.author?.login, branch: p.headRefName, head: p.headRefOid,
      cross: typeof p.isCrossRepository === "boolean" ? p.isCrossRepository : null, base: typeof p.baseRefName === "string" ? p.baseRefName : null,
      draft: Boolean(p.isDraft), review: REVIEW[p.reviewDecision] ?? null, checks: checks(p.statusCheckRollup), conflicts: p.mergeable === "CONFLICTING",
      labels: labelsOf(p.labels), closes: closedByGitHub(p), createdAt: p.createdAt, updatedAt: p.updatedAt, url: p.url,
    }),
    toIssue: (i) => ({
      ref: `#${i.number}`, number: i.number, title: clean(i.title), body: plain(i.body), author: i.author?.login,
      labels: labelsOf(i.labels), createdAt: i.createdAt, updatedAt: i.updatedAt, url: i.url,
    }),
    // Merging (#13): `gh pr merge` by the repo's method, then `gh pr view` for what
    // became of it: true when merged, false while still open (auto-merge or a merge
    // queue), null when it can't tell. Then, in the merge mode that deletes (#39),
    // `gh api` deletes the merged branch on GitHub: see branchDelete. The local
    // branch and checkout are git's, afterwards (#41): see localCleanup.
    mark: "#",
    mergeMethod: (repo) => MERGE_NAMES[mergeStrategy(repo)] ?? null,
    mergeArgs: (number, repo, head) => mergeArgs(number, mergeStrategy(repo), head),
    viewArgs: (number) => ["pr", "view", String(whole(number)), "--json", "state"],
    branchDelete: (repo, pr) => branchDelete(repo, pr),
    merged: (j) => (j?.state === "MERGED" ? true : j?.state === "OPEN" ? false : null),
    // Closing an issue (#27): `gh issue close`, by its number alone.
    closeArgs: (number) => ["issue", "close", String(whole(number))],
  },
  gitlab: {
    name: "GitLab", cli: "glab", prs: "Merge requests", pr: "merge request",
    repoArgs: ["repo", "view", "--output", "json"],
    prArgs: ["mr", "list", "--per-page", String(LIMIT), "--order", "updated_at", "--output", "json"],
    issueArgs: ["issue", "list", "--per-page", String(LIMIT), "--order", "updated_at", "--output", "json"],
    // The lists carry label names only; the colors come from the project's labels.
    labelArgs: ["label", "list", "--per-page", "100", "--output", "json"],
    repo: (r) => ({ name: r.path_with_namespace, url: r.web_url }),
    toPr: (m, colors) => ({
      ref: `!${m.iid}`, number: m.iid, title: clean(m.title), body: plain(m.description), author: m.author?.username, branch: m.source_branch, head: m.sha,
      draft: Boolean(m.draft ?? m.work_in_progress), review: MERGE_REVIEW[m.detailed_merge_status] ?? null, checks: m.detailed_merge_status === "ci_still_running" ? "pending" : null,
      conflicts: m.has_conflicts === true || m.detailed_merge_status === "conflict", clear: m.detailed_merge_status === "mergeable",
      labels: labelsOf(m.labels, colors), closes: closedByGitLab(m.description), createdAt: m.created_at, updatedAt: m.updated_at, url: m.web_url,
    }),
    toIssue: (i, colors) => ({
      ref: `#${i.iid}`, number: i.iid, title: clean(i.title), body: plain(i.description), author: i.author?.username,
      labels: labelsOf(i.labels, colors), createdAt: i.created_at, updatedAt: i.updated_at, url: i.web_url,
    }),
    // Merging (#13): `glab mr merge` by the project's own merge method, which glab
    // applies when no method is passed, then `glab mr view` for what became of it.
    // In the merge mode that deletes (#39), --remove-source-branch has GitLab delete
    // the branch once it merges: nothing is deleted by the panel itself.
    mark: "!",
    mergeMethod: () => "the project's merge method",
    mergeArgs: (iid, _repo, head, mode) => gitlabMergeArgs(iid, head, mode),
    viewArgs: (iid) => ["mr", "view", String(whole(iid)), "--output", "json"],
    merged: (j) => (j?.state === "merged" ? true : j?.state === "opened" ? false : null),
    // Closing an issue (#27): `glab issue close`, by its iid alone.
    closeArgs: (iid) => ["issue", "close", String(whole(iid))],
  },
};

// The host of a remote URL: https://host/x, ssh://git@host:22/x or git@host:x.
function remoteHost(url) {
  const m = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^:/]+)/i.exec(url) || /^(?:[^@/]*@)?([^:/]+):/.exec(url);
  return m ? m[1].toLowerCase() : null;
}

// `git remote -v` → the host of origin, else of the first remote.
function pickHost(remotes) {
  const urls = new Map();
  for (const line of remotes.split("\n")) {
    const [name, url] = line.split(/\s+/);
    if (name && url && !urls.has(name)) urls.set(name, url);
  }
  const url = urls.get("origin") ?? urls.values().next().value;
  return url ? remoteHost(url) : null;
}

// The forges to try for a host, most likely first; a self-hosted name says neither.
function forgesFor(host) {
  if (host.includes("github")) return ["github"];
  if (host.includes("gitlab")) return ["gitlab"];
  return ["github", "gitlab"];
}

// Resolves for any exit code; rejects only when the program can't start or times out.
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 32 << 20, timeout: 60000, ...opts }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(err);
      else resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

// ── State ───────────────────────────────────────────────────────────────────

// What a list is searched, filtered and sorted by (#147): `text` is the search, `tag` a
// label's name or NO_TAG, `time` a TIMES key, `status` a STATUSES word and `sort` a SORTS
// key; null is any, or the usual order. `at` is when it was set or the list last read: ages
// are counted from then, so no row comes or goes between a frame and the press on it.
const noQuery = () => ({ text: "", tag: null, time: null, status: null, sort: null, at: 0 });

const ui = {
  view: "prs", prs: [], issues: [], errors: {}, repo: null, forge: null, error: null,
  loading: false, fetched: false, fetchedAt: 0, context: null,
  sel: { prs: 0, issues: 0 }, top: { prs: 0, issues: 0 }, frame: 0,
  // Each list's own search, filters and sort (#147), kept until the repo changes and never
  // saved; whether the find buttons show; and whether the search field takes the keys, which
  // it does only while the lists are in front.
  query: { prs: noQuery(), issues: noQuery() }, find: false, typing: false,
  // Whether the frame drawn had room for the find buttons (findLines).
  findDrawn: false,
  rows: [], buttons: [], visible: true, notice: null,
  // Whether the frame being drawn has room for three-line buttons (TALL_ROWS).
  tall: true,
  root: null, tab: null, acting: null, settings: null,
  // The profile menu of a Resolve or Review press, while it's open: { view, number,
  // key, entries, sel, top, anchor }, anchor being "row": under that row's button, or
  // "keys", for a: at the bottom, just above the key hints (#28).
  menu: null,
  // A Merge or Close press that only asked (#13, #27): { kind, number, notice, at },
  // kind "close" for an issue's Close button and "merge" (or none) for a pull
  // request's Merge, the item whose button now reads Confirm merge or Confirm close,
  // the notice that says so, and when it asked; null otherwise.
  confirm: null,
  // The merge under way (#20): { root, number }, the pull request whose button reads
  // Merging #N… until the CLI has answered and the forge has said what became of it;
  // null otherwise. ui.acting says that something runs, not which pull request.
  merging: null,
  // The close under way (#27): { root, number }, the issue whose button reads
  // Closing #N… until the CLI has answered; null otherwise.
  closing: null,
  // Auto-pilot mode (#31): `on` while the issue rows show checkboxes, and `checked`,
  // the numbers (never the row indices) of the issues checked for Start.
  autopilot: { on: false, checked: new Set() },
  // The key list ? opens (#37), while it's open: { mode, top }, mode being a KEYMAP
  // table's name and top how far it's scrolled; null otherwise.
  help: null,
  // Between a paste's start and end marks, which can come in different chunks;
  // pasteCR when the last part ended in \r, so a \n starting the next is its \r\n.
  pasting: false, pasteCR: false,
  // Your labels for the Resolve, Review and Auto-pilot buttons, as the profiles file
  // held them when it was last read: { resolve, review, autopilot }, null for one
  // that shows its own name. Kept here so a draw doesn't read the file.
  labels: {},
  // GitHub's status (#86): { state, at }, a STATUS key and when it was read; null
  // until the first read. It's the site's, not the repo's, so a refresh keeps it.
  // statusing while a read runs.
  status: null, statusing: false,
  // The host of the repo's remote, as git names it: null until a refresh finds it.
  host: null,
  // The launch under way: { root, view, number } or, for Auto-pilot, { root, numbers }:
  // whose button reads Starting… until it's over; null otherwise.
  launching: null,
  // The button just pressed, { id, until }: drawn the other way round until then.
  pressed: null,
  // Settings' Display tab, as PREFS lists them, read when the panel starts and when
  // Settings opens; whether a phone is attached to the session; and whether the frame
  // being drawn has the touch layout.
  prefs: { touch: "auto", motion: "on" }, phone: false, touch: false,
  // The blank lines and rules of the last frame that count as the button next to them.
  slack: new Set(),
  // The terminal's colors, as toneFrom makes them; null until it says them.
  tone: null,
  // The rows of the notice in the last frame.
  noticeRows: [],
  // Set by a press that asks in the touch layout: the next draw shows its whole row,
  // the question under its buttons too.
  reveal: false,
};

// ── Display: motion and the touch layout ────────────────────────────────────
// Each preference is a word in a file of its own in STATE; the first is the default.
const PREFS = { touch: ["auto", "on", "off"], motion: ["on", "off"] };
function readPrefs() {
  for (const [name, values] of Object.entries(PREFS)) {
    let v = null;
    try { v = fs.readFileSync(path.join(STATE, name), "utf8").trim(); } catch {}
    ui.prefs[name] = values.includes(v) ? v : values[0];
  }
}
function savePref(name, value) {
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(path.join(STATE, name), value);
  ui.prefs[name] = value;
}

// A terminal can't say that you prefer reduced motion, so there are two ways to:
// Settings, or REX_GITHUB_MOTION=off. Off, nothing moves: a mark stands for the spinner.
const motionForced = () => /^(off|0|no|false)$/i.test(process.env.REX_GITHUB_MOTION || "");
const motionOn = () => ui.prefs.motion !== "off" && !motionForced();
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const spinner = () => (motionOn() ? SPIN[ui.frame % SPIN.length] : "•");
// Whether a launch, merge or close runs, from its first frame on: ui.acting is set only
// once the first of its steps has drawn.
const acting = () => Boolean(ui.acting || ui.launching || ui.merging || ui.closing);
// Whether something runs that a spinner shows, which is all that moves by itself.
const working = () => Boolean(ui.loading || acting() || ui.settings?.form?.testing || ui.settings?.picker?.loading || ui.settings?.picker?.importing);

// How long a pressed button shows it: under the 300ms a state change may take.
const PRESSED = 120;
// True only in a running panel, whose tick draws the button back.
let live = false;
function press(id) {
  if (live && id && motionOn()) ui.pressed = { id, until: Date.now() + PRESSED };
}
const isPressed = (id) => Boolean(id) && ui.pressed?.id === id && Date.now() < ui.pressed.until;

// The touch layout: while a phone is attached to the session, or as Settings says. A
// pane smaller than this keeps the other one, whose list needs the room.
const TOUCH_MIN_COLS = 28, TOUCH_MIN_ROWS = 18;
const wantsTouch = (cols, rows) => cols >= TOUCH_MIN_COLS && rows >= TOUCH_MIN_ROWS &&
  (ui.prefs.touch === "on" || (ui.prefs.touch === "auto" && ui.phone));

// Asks Rex which apps are attached to the session: one on iOS or Android is a phone.
// An error, as from a Rex without the call, leaves the layout as it is.
async function pollPhone() {
  if (!SELF || ui.prefs.touch !== "auto") return;
  const r = await rexApi("session.list_clients");
  if (r.error) return;
  // The block's answer has an empty list as {}, as Lua's tables don't say which they are.
  const clients = r.result?.clients;
  const phone = (Array.isArray(clients) ? clients : []).some((c) => /^(ios|android)$/i.test(c.info?.platform ?? "") && c.connection_state !== "lost");
  if (phone === ui.phone) return;
  ui.phone = phone;
  ui.follow = true;
  draw();
}

// ── Buttons ─────────────────────────────────────────────────────────────────
// Every button is drawn here, from its state, so one look means one thing everywhere.
//   primary  what to press next, Confirm… too: a thin frame, or brackets, and its words
//            in the accent, with nothing behind them
//   plain    can be pressed: its words, in brackets where it could be taken for text
//   busy     runs now: a spinner, takes no press
//   off      takes no press, or is set already: dim
const STATES = { plain: {}, primary: { style: accent }, off: {}, busy: { mark: spinner, style: yellow } };
// A frame's top (0) and bottom (1) edge, `w` cells wide.
const edgeOf = (k, w) => (k ? `╰${"─".repeat(w - 2)}╯` : `╭${"─".repeat(w - 2)}╮`);
// The cells a button takes around its words, null being the gap between two answers.
const around = (c, tall) => (!c ? 3 : c.state === "busy" ? 3 : c.state === "primary" && tall ? 4 : 2);

// The buttons of a view's header, quiet, on the frame's `row`, the last one ending at `end`:
// [{ text, id, action, mark, style }], `mark` standing in for the icon while it turns.
function toolCells(tools, row, end) {
  let x = end - tools.reduce((w, t) => w + width(t.text), 0), s = "";
  for (const { text, id, action, mark, style = dim } of tools) {
    const w = width(text), words = text.trim(), icon = words[0], i = text.indexOf(icon);
    s += isPressed(id) ? pressed(text) : " ".repeat(i) + (mark ? mark + style(words.slice(icon.length)) : style(words)) + " ".repeat(w - i - width(words));
    ui.buttons.push({ row, from: x, to: x + w, id, action });
    x += w;
  }
  return s;
}
// One cell of a switch, the lists' or Settings' tabs (#67): the text centered in `w`
// cells, inverted and bold when it is the one showing, muted otherwise.
function tabCell(label, w, on) {
  const text = fit(label, w - 2), l = Math.floor((w - width(text)) / 2), cell = " ".repeat(l) + text + " ".repeat(w - width(text) - l);
  return on ? invert(bold(cell)) : muted(cell);
}

// A row's buttons, at its right edge, in `room` cells: three lines tall, or one in a
// short pane. A cell is { label, state, off, id, action, about }, label being one text or
// several, shorter ones for less room; null is a gap. `off` keeps its width, so nothing
// moves when it is. Returns { w, lines, hits }.
function rowButtons(cells, room, tall) {
  const extra = (c) => around(c, tall);
  const total = (texts) => cells.reduce((n, c, i) => n + extra(c) + (c ? width(texts[i]) : 0), 0);
  let texts = [];
  for (let step = 0; step < 3; step++) {
    texts = cells.map((c) => c && [c.label].flat()[Math.min(step, [c.label].flat().length - 1)]);
    if (total(texts) <= room) break;
  }
  // Still too wide, as with a long label of your own: the longest gives.
  for (let n = 0; total(texts) > room && n < 80; n++) {
    const i = texts.reduce((m, t, k) => (t && (m < 0 || width(t) > width(texts[m])) ? k : m), -1);
    if (width(texts[i]) <= 2) break;
    texts[i] = fit(texts[i], width(texts[i]) - 1);
  }
  const lines = tall ? ["", "", ""] : [""], hits = [], mid = tall ? 1 : 0;
  let x = 0;
  const add = (w, middle, edge = () => " ".repeat(w)) => { lines.forEach((_, k) => { lines[k] += k === mid ? middle : edge(k); }); };
  cells.forEach((c, i) => {
    const w = extra(c) + (c ? width(texts[i]) : 0), t = texts[i], down = c && !c.off && c.state !== "busy" && isPressed(c.id);
    if (!c) add(w, " ".repeat(w));
    else if (c.state === "busy") add(w, ` ${yellow(spinner())} ${t}`);
    else if (c.off) add(w, dim(`${" ".repeat((w - width(t)) / 2)}${t}${" ".repeat((w - width(t)) / 2)}`));
    else if (down) {
      const pad = " ".repeat((w - width(t)) / 2);
      add(w, pressed(pad + t + pad), () => pressed(" ".repeat(w)));
    } else if (c.state === "primary") {
      if (tall) add(w, accent(`│ ${t} │`), (k) => accent(edgeOf(k, w)));
      else add(w, accent(`[${t}]`));
    } else add(w, ` ${t} `);
    if (c) hits.push({ from: x, to: x + w, id: c.id, action: c.action, ...c.about });
    x += w;
  });
  return { w: x, lines, hits };
}

// The touch layout's buttons, three rows tall, for a thumb: under each row of the lists,
// and across the pane's bottom for what is about the whole view. A cell is { label, state, id, action },
// label being one text or several, the longest that fits, with `w` for a fixed width;
// null is a gap. Returns { lines, hits }.
const BAR_ROWS = 3, NAV_W = 5;
function touchBar(cells, cols) {
  const fixed = cells.reduce((n, c) => n + (c ? c.w ?? 0 : 3), 0), grow = cells.filter((c) => c && !c.w).length;
  let spare = cols - fixed, left = grow, x = 0;
  const lines = ["", "", ""], hits = [];
  for (const c of cells) {
    if (!c) { for (let i = 0; i < BAR_ROWS; i++) lines[i] += "   "; x += 3; continue; }
    let w = c.w;
    if (!w) { w = Math.floor(spare / left--); spare -= w; }
    const state = c.state ?? "plain", { mark, style } = STATES[state], inner = w - 2;
    const texts = [c.label].flat(), m = mark ? `${mark()} ` : "";
    // The mark goes before the words do: the border has its color too.
    // A cell of air on each side, given up only when no text would fit otherwise.
    const fits = (room, lead) => texts.find((t) => width(lead + t) <= room);
    const marked = fits(inner - 2, m) ?? fits(inner, m), text = marked ?? fits(inner, "") ?? fit(texts.at(-1), inner);
    const lead = marked === undefined ? "" : m, pad = inner - width(lead + text), l = " ".repeat(Math.floor(pad / 2)), r = " ".repeat(Math.ceil(pad / 2));
    const down = state !== "busy" && state !== "off" && isPressed(c.id);
    if (down) {
      const blank = pressed(" ".repeat(w));
      lines[0] += blank; lines[1] += pressed(` ${l}${lead}${text}${r} `); lines[2] += blank;
    } else if (state === "primary") {
      lines[0] += accent(edgeOf(0, w));
      lines[1] += accent(`│${l}${text}${r}│`);
      lines[2] += accent(edgeOf(1, w));
    } else {
      // Plain words under a rule, a line between two of them: as the lists' foot.
      const next = cells[cells.indexOf(c) + 1], bar = next && next.state !== "primary" ? rule("│") : " ";
      lines[0] += rule("─".repeat(w));
      lines[1] += ` ${l}${lead ? style(lead) : ""}${state === "off" ? dim(text) : text}${r}${bar}`;
      lines[2] += " ".repeat(w);
    }
    if (c.action && state !== "off" && state !== "busy") hits.push({ from: x, to: x + w, id: c.id, action: c.action, ...c.about });
    x += w;
  }
  return { lines, hits };
}
// ▲ and ▼: a swipe may not reach the panel, so moving has buttons too.
const navCells = (up, down, state = "plain") => [
  { label: "▲", w: NAV_W, id: "bar:up", state, action: up }, { label: "▼", w: NAV_W, id: "bar:down", state, action: down },
];
// The touch layout's foot under the lists: a rule, and ▲ and ▼ on one line, both rows
// taking the tap. What acts on an issue or a pull request is on its own row, not here.
const FOOT_ROWS = 2;
function touchFoot(cells, cols) {
  let x = 0;
  const hits = [], text = cells.map((c, i) => {
    const w = Math.floor(((i + 1) * cols) / cells.length) - x, last = i === cells.length - 1, room = last ? w : w - 1;
    const label = fit(c.label, room), pad = room - width(label), l = Math.floor(pad / 2), s = " ".repeat(l) + label + " ".repeat(pad - l);
    hits.push({ from: x, to: x + w, id: c.id, action: c.action });
    x += w;
    return (c.state === "off" ? dim(s) : isPressed(c.id) ? pressed(s) : s) + (last ? "" : rule("│"));
  }).join("");
  return { lines: [rule("─".repeat(cols)), text], hits };
}
// The bar's buttons, on the frame's rows from `row`.
function barButtons(bar, row) {
  for (let i = 0; i < bar.lines.length; i++) for (const h of bar.hits) ui.buttons.push({ row: row + i, ...h });
}
// `--target BLOCK --cwd DIR`, as rex-github.lua passes them.
function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === "--target" || argv[i] === "--cwd") out[argv[i].slice(2)] = argv[++i];
  return out;
}
const given = flags(process.argv.slice(2));
let cwd = given.cwd || process.cwd();
let target = given.target || null;

// The session the panel is in: $REX_SESSION, which Rex no longer sets, else the one
// holding the panel's pane, asked of Rex once (`-s` takes a block too). Null while
// Rex doesn't answer, and asked again on the next call.
let session = process.env.REX_SESSION || null;
async function sessionId() {
  if (inBlock) return (await rexApi("session.view")).result?.session_id ?? null;
  if (session || !SELF) return session;
  const r = await run(REX, ["api", "call", "-s", SELF, "session.view", "{}"], { timeout: 5000 }).catch(() => null);
  if (r?.code !== 0) return null;
  try {
    const id = JSON.parse(r.stdout)?.session_id;
    if (typeof id === "string" && id.startsWith("session:")) session = id;
  } catch {}
  return session;
}

// One Rex API call: { result } with its JSON, or { error } with why it failed.
async function rexApi(method, args = {}, timeout = 5000) {
  if (inBlock) return askBlock(method, args, timeout);
  const id = await sessionId();
  if (!id) return { error: "Can't find the panel's Rex session" };
  const r = await run(REX, ["api", "call", "-s", id, method, JSON.stringify({ session_id: id, ...args })], { timeout }).catch((e) =>
    ({ code: -1, stdout: "", stderr: e.code === "ENOENT" ? "rex isn't installed" : e.message }));
  if (r.code !== 0) return { error: rexError(r) };
  try { return { result: JSON.parse(r.stdout) }; } catch { return { error: "Can't read rex's answer" }; }
}

// Whether the panel runs behind a Rex block (--block), and the last frame it sent it.
let inBlock = false, painted = null;
// Send the block a message. When that fails the block is closed, which the write can find out
// before `disconnect` comes; without a callback, Node would throw the error.
function tell(message) {
  process.send(message, (error) => { if (error) process.exit(0); });
}
// rexApi through the block, which calls Rex itself: no `rex` program to find or start. The
// block adds the session.
const calling = new Map(); // call number → what to do with its answer
let calls = 0;
function askBlock(method, args, timeout) {
  return new Promise((resolve) => {
    const n = ++calls;
    const timer = setTimeout(() => answer({ n, error: "Rex didn't answer" }), timeout);
    calling.set(n, ({ result, error }) => { clearTimeout(timer); resolve(result == null ? { error: clean(error || "Rex gave no answer") } : { result }); });
    tell({ call: method, args, n });
  });
}
function answer(m) {
  calling.get(m.n)?.(m);
  calling.delete(m.n);
}
// The pane followed and its folder, which Rex saves with the block: after a restart of its
// server, the panel opens on the same repo.
let placed = "";
function savePlace() {
  const place = { target, cwd }, text = JSON.stringify(place);
  if (inBlock && text !== placed) { placed = text; tell({ place }); }
}

// The rex CLI prints "Error: <reason>" on stderr.
const rexError = (r) => (firstLine(r.stderr) || firstLine(r.stdout) || `rex exited ${r.code}`).replace(/^Error:\s*/, "");

// A window's blocks, in its tiled and floating layers alike.
const blocksOf = (window) => (window?.layers ?? []).flatMap((l) => l.blocks ?? []);

// The window holding `block` in a session.view result.
const windowOf = (view, block) => (view?.windows ?? []).find((w) => blocksOf(w).some((b) => b.block_id === block)) ?? null;

// A terminal's processes (Rex's `process` block method), or null.
async function processOf(block) {
  return (await rexApi("block.method", { block_id: block, method: "process", args: {} })).result ?? null;
}

// Follow the focused pane of our own tab; when we have focus, keep the last one.
async function locate() {
  if (!SELF) return;
  try {
    const { result: view } = await rexApi("session.view");
    const me = windowOf(view, SELF);
    if (!me) return;
    notePanes(me);
    ui.tab = me.window_id;
    ui.visible = view.active_window_id === me.window_id;
    const blocks = blocksOf(me);
    const focused = me.focused_block_id;
    if (focused && focused !== SELF && blocks.some((b) => b.block_id === focused)) target = focused;
    if (!blocks.some((b) => b.block_id === target)) return;
    const proc = await processOf(target);
    const dir = proc?.foreground?.cwd ?? proc?.child?.cwd;
    if (dir) cwd = dir;
    savePlace();
  } catch {}
}

// What ui.error says of a folder with no repo to list.
const NOTHING_HERE = ["Folder not found", "Not a git repository", "No GitHub or GitLab remote"];
async function refresh() {
  if (ui.loading) return;
  // The buttons' labels too, which Settings, or the app, may have changed.
  try { readStore(); } catch {}
  // Numbered for the merge guard: a pull request merged after this began stays out of its answer (#13);
  // and for the close guard, the same for an issue closed (#27).
  const began = merges.begin(), closeBegan = closes.begin();
  const context = cwd;
  if (context !== ui.context) {
    // Another repo: a Merge or Close press that asked was about an item of the old one (#13, #27).
    if (ui.confirm) cancelMerge();
    // And the issues checked for Auto-pilot were the old repo's (#31).
    dropAutopilot();
    Object.assign(ui, { context, prs: [], issues: [], errors: {}, repo: null, root: null, host: null, forge: null, error: null, fetched: false, sel: { prs: 0, issues: 0 }, top: { prs: 0, issues: 0 },
      query: { prs: noQuery(), issues: noQuery() }, find: false, typing: false });
  }
  ui.fetchedAt = Date.now();
  if (!fs.existsSync(context)) { ui.error = "Folder not found"; draw(); return; }
  ui.loading = true;
  draw();
  try {
    const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd: context });
    if (cwd !== context) return;
    if (top.code !== 0) { ui.repo = null; ui.error = "Not a git repository"; return; }
    const root = top.stdout.trim();
    ui.root = root;
    const host = pickHost((await run("git", ["remote", "-v"], { cwd: root })).stdout);
    if (cwd !== context) return;
    ui.host = host;
    if (!host) { Object.assign(ui, { repo: null, forge: null, prs: [], issues: [], error: "No GitHub or GitLab remote" }); return; }
    const errors = [];
    for (const id of forgeCache.has(host) ? [forgeCache.get(host)] : forgesFor(host)) {
      const result = await load(FORGES[id], root);
      if (cwd !== context) return;
      if (result.error) { errors.push(result.error); continue; }
      forgeCache.set(host, id);
      result.prs = merges.filter(result.prs, root, began);
      result.issues = closes.filter(result.issues, root, closeBegan);
      changeLists(() => {
        Object.assign(ui, result, { forge: FORGES[id], error: null, fetched: true });
        for (const q of Object.values(ui.query)) q.at = Date.now();
      });
      return;
    }
    // The repo can't be read now (offline, gh's login expired, a rate limit): the lists
    // go, the error in their place. Auto-pilot's mode and checks outlast it (#31): this
    // is still the repo they were checked on (another one left the mode above), so it
    // stays GitHub's until a fetch answers otherwise; with no issues, Start is dimmed
    // and nothing can start. No GitHub or GitLab remote, above, says the repo itself
    // changed: the forge goes, and the mode with it.
    const keep = ui.autopilot.on && ui.forge === FORGES.github;
    Object.assign(ui, { repo: keep ? ui.repo : null, forge: keep ? ui.forge : null, errors: {}, prs: [], issues: [], error: errors.join(" · ") });
  } catch (e) {
    if (cwd === context) ui.error = `Can't read the repository: ${e.message}`;
  } finally {
    ui.loading = false;
    dropUnseen();
    draw();
  }
}

// GitHub's status (#86), by githubstatus.com's indicator: the header's mark and word,
// a glyph of its own for each state, so it reads without color too.
const STATUS = {
  none: { mark: "●", word: "Operational", style: green },
  minor: { mark: "▲", word: "Degraded", style: yellow },
  major: { mark: "✕", word: "Outage", style: red },
  critical: { mark: "✕", word: "Outage", style: red },
  maintenance: { mark: "◆", word: "Maintenance", style: accent },
  unknown: { mark: "?", word: "Status unknown", style: dim },
};

// Only github.com has githubstatus.com's status: not GitHub Enterprise, nor GitLab.
// The remote's host keeps it in view while gh can't read the repo, as in an outage;
// the repo's URL, for a remote whose host is an ssh alias.
const onGitHubCom = () => ui.host === "github.com" || hostOf(ui.repo?.url) === "github.com";

// Reads githubstatus.com's indicator into ui.status: "unknown" for one it doesn't
// list, an error, no answer in STATUS_TIMEOUT, or a Node without fetch. It never
// throws, so the POLL tick can leave it unawaited.
async function fetchStatus() {
  if (ui.statusing) return;
  ui.statusing = true;
  let state = "unknown";
  try {
    if (typeof globalThis.fetch === "function") {
      const r = await globalThis.fetch(STATUS_URL, { signal: AbortSignal.timeout(STATUS_TIMEOUT) });
      if (r.ok) {
        const indicator = (await r.json())?.status?.indicator;
        if (typeof indicator === "string" && Object.hasOwn(STATUS, indicator)) state = indicator;
      } else await r.body?.cancel();
    }
  } catch {
    // Offline, refused, timed out or not JSON: the header says the status is unknown.
  }
  ui.status = { state, at: Date.now() };
  ui.statusing = false;
  draw();
}

// While the tab shows a github.com repo, read the status when there's none yet or
// it's STATUS_POLL old: on each POLL tick, and after the first refresh.
function pollStatus() {
  if (!ui.visible || !onGitHubCom()) return;
  if (ui.status && Date.now() - ui.status.at < STATUS_POLL) return;
  return fetchStatus();
}

// Which forge answered for a host, so a self-hosted one isn't probed on every refresh.
const forgeCache = new Map();

// One forge's repo, pull requests and issues; { error } when its CLI can't read the repo.
async function load(forge, root) {
  const sh = (args) => run(forge.cli, args, { cwd: root }).catch((e) =>
    ({ code: -1, stderr: e.code === "ENOENT" ? `${forge.cli} isn't installed` : `Can't run ${forge.cli}: ${e.message}` }));
  // gh before 2.72 can't say which issues a pull request closes, and refuses the whole list
  // for being asked: it is asked again for the rest.
  const listPrs = async () => {
    const r = await sh(forge.prArgs);
    return r.code !== 0 && r.stderr?.includes('Unknown JSON field: "closingIssuesReferences"') ? sh(forge.prArgs.map((a) => a.replace(",closingIssuesReferences", ""))) : r;
  };
  const [repo, prs, issues, labels] = await Promise.all([
    sh(forge.repoArgs), listPrs(), sh(forge.issueArgs), forge.labelArgs ? sh(forge.labelArgs) : null,
  ]);
  if (repo.code !== 0) return { error: firstLine(repo.stderr) || `Not a ${forge.name} repository` };
  const colors = {};
  // Label colors are a nicety: without them the dots are grey.
  try { if (labels?.code === 0) for (const l of JSON.parse(labels.stdout)) colors[l.name] = l.color; } catch {}
  const result = { repo: forge.repo(JSON.parse(repo.stdout)), errors: {}, prs: [], issues: [] };
  if (prs.code === 0) result.prs = JSON.parse(prs.stdout).map((p) => forge.toPr(p, colors)); else result.errors.prs = firstLine(prs.stderr);
  if (issues.code === 0) result.issues = JSON.parse(issues.stdout).map((i) => forge.toIssue(i, colors)); else result.errors.issues = firstLine(issues.stderr);
  return result;
}

// A failed open shows the URL, so a panel without a browser (on a remote machine,
// say) never just does nothing. A success draws nothing.
let opens = 0;
function openUrl(url) {
  if (!url) return;
  if (ui.notice) { ui.notice = null; draw(); }
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const seq = ++opens;
  // The browser opens on the panel's machine, not on the phone in your hand: its link
  // is there too, for the terminal to open where you are.
  if (ui.touch && ui.phone) {
    ui.notice = { tone: "ok", text: clean(`Opening on ${os.hostname()}. For this phone, use the link:`), url };
    ui.follow = true;
    draw();
  }
  let done = false;
  const fail = (reason) => {
    if (done || seq !== opens) return;
    done = true;
    ui.notice = { url, reason: clean(reason) };
    // Keep the selected row, and the URL under it, in view above the notice.
    ui.follow = true;
    draw();
  };
  try {
    spawn(cmd, [url], { stdio: "ignore" })
      .on("error", (e) => fail(e.code === "ENOENT" ? `${cmd} not found` : e.message))
      .on("exit", (code, signal) => { if (code !== 0) fail(code == null ? `${cmd} stopped by ${signal}` : `${cmd} exited ${code}`); })
      .unref();
  } catch (e) { fail(e.message); }
}

// ── Search, filter and sort (#147) ──────────────────────────────────────────
// All of it works on the rows already fetched, so it is instant and the same on every forge.

const DAY = 86400000;
// How old a row may be, by when it was created: more than the first and at most the second.
const TIMES = { "24h": [-Infinity, DAY], "7 days": [-Infinity, 7 * DAY], "30 days": [-Infinity, 30 * DAY], "30d+": [30 * DAY, Infinity] };
const SORTS = { newest: "by newest", oldest: "by oldest", az: "by A-Z", za: "by Z-A", tag: "by tag", status: "by status" };
// Every status a row can have, in the order u steps through them and a sort puts them: for
// pull requests readiness's words, ready first, then waiting, bad and held back.
const NO_STATUS = "No status", HAS_PR = "Has PR", NO_PR = "No PR";
const STATUSES = {
  prs: ["Approved", "Checks passed", "Ready", "Checks running", "Needs review", "Checks failed", "Conflicts", "Needs changes", "Draft", NO_STATUS],
  issues: [HAS_PR, NO_PR],
};
// The filter for rows without a label: no label's own name is empty.
const NO_TAG = "";
const SEARCH_MAX = 60;

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
const createdAt = (x) => { const at = Date.parse(x.createdAt); return Number.isFinite(at) ? at : null; };
const firstTag = (x) => x.labels.map((l) => l.name).sort(byName)[0] ?? null;

const querying = (view) => { const q = ui.query[view]; return Boolean(q.text.trim() || q.tag !== null || q.time || q.status || q.sort); };

// The open pull request that closes each issue, by the issue's number, from the whole list
// and not what it shows; null while that isn't known.
function closers() {
  if (ui.errors.prs || ui.prs.some((p) => !p.closes)) return null;
  return new Map(ui.prs.flatMap((p) => p.closes.map((n) => [n, p])).reverse());
}

// What gives a row of `view` its status, one of STATUSES, or null while it isn't known.
function statusIn(view) {
  if (view === "prs") return (p) => readiness(p).word || NO_STATUS;
  const by = closers();
  return (i) => (by ? (by.has(i.number) ? HAS_PR : NO_PR) : null);
}

// Rows in the order of `value`, those that have none last either way.
const orderBy = (value, compare) => (a, b) => {
  const x = value(a), y = value(b);
  return x === null || y === null ? (x === null) - (y === null) : compare(x, y);
};

// The rows a list shows, in the order it shows them. ui.sel, ui.rows and every row index
// are places in this array; ui.prs and ui.issues are what the forge answered, for what is
// about the repo and not about a row. With nothing asked for it is that very list. A status
// filter hides no row whose status isn't known, as while the pull requests can't be read.
function shown(view) {
  if (!querying(view)) return ui[view];
  const { text, tag, time, status, sort, at } = ui.query[view], stateOf = statusIn(view);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), [over, most] = TIMES[time] ?? [];
  const aged = (x) => { const c = createdAt(x); return c !== null && at - c > over && at - c <= most; };
  const kept = ui[view].filter((x) => {
    const title = x.title.toLowerCase();
    return words.every((w) => title.includes(w)) && (tag === null || (tag === NO_TAG ? !x.labels.length : x.labels.some((l) => l.name === tag)))
      && (!time || aged(x)) && (!status || [status, null].includes(stateOf(x)));
  });
  const orders = {
    newest: orderBy(createdAt, (a, b) => b - a), oldest: orderBy(createdAt, (a, b) => a - b),
    az: (a, b) => byName(a.title, b.title), za: (a, b) => byName(b.title, a.title),
    tag: orderBy(firstTag, byName), status: orderBy((x) => { const s = stateOf(x); return s && STATUSES[view].indexOf(s); }, (a, b) => a - b),
  };
  return sort ? kept.sort(orders[sort]) : kept;
}

// Puts the selection on `was`, the item it was on, wherever the list now has it. With no
// such item it stays where it was, inside the list, and the answer is false.
function reselect(view, was) {
  const rows = shown(view), at = isNumber(was?.number) ? rows.findIndex((x) => x.number === was.number) : -1;
  if (at >= 0 && at !== ui.sel[view] && view === ui.view) ui.follow = true;
  ui.sel[view] = at >= 0 ? at : Math.min(ui.sel[view], Math.max(0, rows.length - 1));
  return at >= 0;
}

// Runs `change`, which gives either list other rows. A list that is searched, filtered or
// sorted keeps its selection on the same item, as its rows can come in any order; another
// keeps it on the same line. Both are seen to, as an issue's status is the other list's.
function changeLists(change) {
  const was = Object.keys(ui.query).map((view) => [view, querying(view) ? shown(view)[ui.sel[view]] : null]);
  change();
  for (const [view, item] of was) reselect(view, item);
}

// Takes back a Merge or Close press that asked about a row the list no longer shows: y
// would answer for a row out of sight. The profile menu's row is draw's to miss.
function dropUnseen() {
  if (ui.confirm && !shown(ui.confirm.kind === "close" ? "issues" : "prs").some((x) => x.number === ui.confirm.number)) cancelMerge();
}

// Changes what the list in front is searched, filtered or sorted by. The selection stays on
// its item, or goes to the first row when that is hidden, and is scrolled into view.
function setQuery(change) {
  const view = ui.view, was = shown(view)[ui.sel[view]];
  Object.assign(ui.query[view], change, { at: Date.now() });
  if (!reselect(view, was) && isNumber(was?.number)) ui.sel[view] = 0;
  ui.follow = true;
  draw();
}

// The stop `by` places on from `now`: any, then each of `stops`, then any again.
const nextOf = (stops, now, by = 1) => { const all = [null, ...stops]; return all[(all.indexOf(now) + by + all.length) % all.length]; };
// Why a key or a button here changed nothing: said, except over the progress of a launch,
// merge or close.
const noStops = (text) => { if (!ui.acting) say("info", text); };
// What u and b say while closers doesn't know.
const NO_CLOSERS = "Can't tell which issues have a pull request, so there is no status to";

// t and T: the labels the fetched rows have, A to Z, then no tag when a row has none. The one
// chosen stays among them though a refresh took its last row.
function stepTag(by) {
  const rows = ui[ui.view], { tag } = ui.query[ui.view], names = new Set(rows.flatMap((x) => x.labels.map((l) => l.name)).filter(Boolean));
  if (tag) names.add(tag);
  const stops = [...names].sort(byName);
  if (tag === NO_TAG || (stops.length && rows.some((x) => !x.labels.length))) stops.push(NO_TAG);
  if (!stops.length) return noStops("No tags in this list to filter by.");
  setQuery({ tag: nextOf(stops, tag, by) });
}

// u: the statuses the fetched rows have, and the one chosen.
function stepStatus() {
  const view = ui.view, { status } = ui.query[view], has = new Set(ui[view].map(statusIn(view)));
  const stops = STATUSES[view].filter((s) => has.has(s) || s === status);
  if (!stops.length) return noStops(has.has(null) ? `${NO_CLOSERS} filter by.` : "No status in this list to filter by.");
  setQuery({ status: nextOf(stops, status) });
}

const stepTime = () => setQuery({ time: nextOf(Object.keys(TIMES), ui.query[ui.view].time) });
function stepSort() {
  const sort = nextOf(Object.keys(SORTS), ui.query[ui.view].sort);
  setQuery({ sort });
  if (sort === "status" && ui.view === "issues" && !closers()) noStops(`${NO_CLOSERS} sort by.`);
}
const clearQuery = () => setQuery(noQuery());

// Where they don't fit it says so, and leaves them off: nothing out of sight is left on.
function showFind(on) {
  ui.find = on;
  ui.follow = true;
  draw();
  if (!on || ui.findDrawn) return;
  ui.find = false;
  noStops("No room for the buttons in this pane. Their keys still work: ? lists them.");
}
const toggleFind = () => showFind(!(ui.find && ui.findDrawn));

function openSearch() {
  ui.typing = true;
  ui.follow = true;
  draw();
}

// The field closed, the search kept.
function closeSearch() {
  const q = ui.query[ui.view];
  q.text = q.text.trim();
  ui.typing = false;
  ui.follow = true;
  draw();
}

function dropSearch() {
  ui.typing = false;
  setQuery({ text: "" });
}

// Adds what is typed or pasted to the search, up to SEARCH_MAX characters. An emoji typed
// comes as two halves, the second of which makes the first one character, not one more.
function typeText(more) {
  let { text } = ui.query[ui.view];
  for (const c of more) {
    if ([...text + c].length > SEARCH_MAX) break;
    if (!/[\x00-\x1f\x7f-\x9f]/.test(c)) text += c;
  }
  setQuery({ text });
}

// Keys while the search field is open: text, so that no letter is a command. Enter keeps the
// search, esc drops it; arrows and the like do nothing.
function searchKey(k) {
  if (k === "\x03") return quit();
  if (ui.notice && !(ui.acting && ui.notice.tone === "info")) ui.notice = null;
  if (k === "\r" || k === "\n") return closeSearch();
  if (k === "\x1b") return dropSearch();
  if (k === "\x7f" || k === "\b") return setQuery({ text: [...ui.query[ui.view].text].slice(0, -1).join("") });
  if (!k.startsWith("\x1b")) typeText(k);
}

// ── Agent actions ───────────────────────────────────────────────────────────
// An issue can be handed to the issue-resolver skill, a pull request to
// issue-pr-review: a new pane right of your agent (or the pane the panel follows)
// runs the agent of the action's profile, prompted with the skill and the bare
// number, nothing else from the row. With no profile assigned, Claude Code
// starts through `mcc run`.

const IDD = "https://luongnv.com/idd";
const ACTIONS = {
  issues: { label: "Resolve", key: "resolve", skill: "issue-resolver", noun: "issue" },
  prs: { label: "Review", key: "review", skill: "issue-pr-review", noun: "pull request" },
};
const isNumber = (n) => Number.isSafeInteger(n) && n > 0;

// The text on an action's (or Auto-pilot's) button: your label, else its name.
const labelOf = (key) => ui.labels[key] ?? P.DEFAULT_LABELS[key];

// Both skills drive `gh`, so the action is offered on GitHub only.
function actionFor(view, item) {
  if (ui.forge !== FORGES.github) return null;
  return item && isNumber(item.number) ? { ...ACTIONS[view], label: labelOf(ACTIONS[view].key), number: item.number } : null;
}

// ── Auto-pilot (#31) ────────────────────────────────────────────────────────
// The header's ☑ (or p) turns the issue rows into checkboxes; Start runs one agent
// on every issue checked: with no custom prompt, the IDD auto-pilot skill with
// --issues 12,15, in the list's order. It starts the profile Resolve would, so
// profiles stay assigned to Resolve and Review only. Like Resolve, on GitHub's
// issues only; leaving them leaves the mode.

const AUTOPILOT = { label: "Auto-pilot", key: "autopilot", verb: "auto-pilot", skill: "auto-pilot", noun: "issues", button: "Start", profiles: "Resolve" };
const autopilotOffered = () => ui.view === "issues" && ui.forge === FORGES.github;

// Out of the mode, nothing checked.
function leaveAutopilot() {
  ui.autopilot.on = false;
  ui.autopilot.checked.clear();
}

// Out of the mode without the user asking (another list, forge or repo): say so when
// that unchecked anything, so a stray tab or arrow doesn't lose a selection unseen.
function dropAutopilot() {
  const n = ui.autopilot.on ? ui.autopilot.checked.size : 0;
  leaveAutopilot();
  if (n) ui.notice = { tone: "info", text: `Left ${labelOf(AUTOPILOT.key)}: ${n} checked issue${n === 1 ? "" : "s"} unchecked.`, url: null };
}

// Whether the mode is on. Every look at it keeps it true to the list: off where it
// isn't offered (the pull requests, another forge, another repo), and an issue gone
// from the list (closed, or not in a refresh's answer) no longer checked. A failed
// fetch, of the issues or of the whole repo, leaves the list empty or as it was: that
// says nothing of what is open, so what is checked stays checked until a fetch answers.
function autopilotOn() {
  const ap = ui.autopilot;
  if (!ap.on) return false;
  if (!autopilotOffered()) { dropAutopilot(); return false; }
  if (ui.error || ui.errors?.issues) return true;
  const open = new Set(ui.issues.map((i) => i.number));
  for (const n of ap.checked) if (!open.has(n)) ap.checked.delete(n);
  return true;
}

// The checked issues' numbers, in the list's order, not the order they were checked in;
// none while the repo can't be read, as the list may then be an old one.
const checkedNumbers = () => (autopilotOn() && !ui.error ? ui.issues.filter((i) => isNumber(i.number) && ui.autopilot.checked.has(i.number)).map((i) => i.number) : []);

// The header's ☑ and p: into the mode, with nothing checked, or out of it.
function toggleAutopilot() {
  if (autopilotOn()) leaveAutopilot();
  else if (autopilotOffered() && !ui.menu) ui.autopilot.on = true;
  else return;
  if (ui.confirm) cancelMerge();
  draw();
}

// A row's checkbox, by the row's number: a click on the row, space or x.
function toggleCheck(index) {
  const item = shown("issues")[index];
  if (!autopilotOn() || !item || !isNumber(item.number)) return;
  const { checked } = ui.autopilot;
  if (checked.has(item.number)) checked.delete(item.number);
  else checked.add(item.number);
  draw();
}

const autopilotAction = (numbers) => ({ ...AUTOPILOT, label: labelOf(AUTOPILOT.key), profiles: labelOf("resolve"), numbers });

// Start, or enter in the mode: nothing while no issue is checked. With only the
// default profile it starts at once; with more, the profile menu opens at the
// bottom, as for a, and the one chosen starts. One launch, or one menu, at a time.
function startAutopilot() {
  const numbers = checkedNumbers();
  if (!numbers.length || ui.acting || ui.menu) return ui.acting;
  const { store } = readStore();
  const { entries, sel } = P.profileChoices(store, "resolve");
  if (entries.length === 1) return start(autopilotAction(numbers), entries[0], P.resolvePrompt(store, "autopilot"));
  ui.menu = { view: "issues", autopilot: true, count: numbers.length, key: "autopilot", entries, sel, top: 0, anchor: "keys" };
  ui.follow = true;
  draw();
  return ui.acting;
}

// The issues an Auto-pilot works on, for its notices: every one up to four, then how
// many more.
function issueList(numbers) {
  const shown = numbers.length > 4 ? numbers.slice(0, 3) : numbers;
  const refs = shown.map((n) => `#${n}`).join(", ");
  return `issue${numbers.length === 1 ? "" : "s"} ${refs}${shown.length < numbers.length ? ` and ${numbers.length - shown.length} more` : ""}`;
}

// The new pane's label: the action and its number, or Auto-pilot's numbers, up to
// three, else the first and how many more (autopilot-12+4): digits, - and + only.
function paneLabel(action) {
  if (!action.numbers) return `${action.key}-${action.number}`;
  const n = action.numbers;
  return n.length <= 3 ? `${action.key}-${n.join("-")}` : `${action.key}-${n[0]}+${n.length - 1}`;
}

// ── Merging a pull request (#13) ────────────────────────────────────────────
// Every pull request, and every GitLab merge request, has a Merge button. The first
// press only asks: the button reads Confirm merge #N, and the notice says pressing
// it merges. A second press on that button merges that pull request with `gh pr
// merge` (`glab mr merge` on GitLab), only while its head is still the commit the
// list showed. Any other key or click takes the question back. Ported from
// herdr-github#51, with GitLab's merge requests and a look at the result added.

const MERGE_FLAGS = { squash: "--squash", merge: "--merge", rebase: "--rebase" };
const MERGE_NAMES = { squash: "squash", merge: "merge commit", rebase: "rebase" };
// A head commit: SHA-1 or SHA-256, as git prints it.
const isCommit = (head) => typeof head === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head);
const whole = (n) => { if (!isNumber(n)) throw new Error("not a number"); return n; };

// The merge method for a GitHub repo (forge.repo's shape): squash, else a merge
// commit, else rebase, as the repo allows; null when it allows none, or gh didn't say.
function mergeStrategy(repo) {
  const m = repo?.merges;
  return ["squash", "merge", "rebase"].find((s) => m?.[s] === true) ?? null;
}

// `gh pr merge`'s arguments, built from an integer, a known method and a commit
// hash only: never from a title or body. Without a hash it can't check the head.
// Never --delete-branch (#39): gh would delete the local branch too and switch
// your checkout, and a failure there would exit non-zero after the merge itself
// went through. The branch is deleted on GitHub afterwards instead, by
// branchDelete's `gh api` call, whose only other input is the pull request's
// branch name: checked against git's rules for a branch name and URL-encoded.
// The local branch and checkout are tidied after that, step by step, by
// localCleanup (#41), so a step that fails is said without hiding the merge.
function mergeArgs(number, strategy, head = null) {
  whole(number);
  if (!["squash", "merge", "rebase"].includes(strategy)) throw new Error("not a merge method");
  const args = ["pr", "merge", String(number), MERGE_FLAGS[strategy]];
  if (isCommit(head)) args.push("--match-head-commit", head);
  return args;
}

// `glab mr merge`'s: --yes, since no one is there to answer its prompt, and no
// method, so the project's own applies. With a pipeline running glab sets the merge
// request to merge when it passes; the look at the result afterwards says so. In
// any merge mode but "keep" (#39), --remove-source-branch: GitLab deletes the branch
// when the merge request merges, then or once its pipeline passes, and never when
// the merge fails.
function gitlabMergeArgs(iid, head = null, mode = "delete") {
  const args = ["mr", "merge", String(whole(iid)), "--yes"];
  if (mode !== "keep") args.push("--remove-source-branch");
  if (isCommit(head)) args.push("--sha", head);
  return args;
}

// ── Deleting a merged pull request's branch (#39) ───────────────────────────
// The settings' Merge mode: "delete" (the default) deletes a pull request's branch
// once the forge says it merged; "keep" leaves it. It's kept in STATE's `merge`
// file, read again at every merge and every time the settings draw it: anything
// but "keep" there (no file, an empty or damaged one) means delete.

const MERGE_MODES = { delete: "Delete the branch", keep: "Keep the branch" };
const mergeFile = () => path.join(STATE, "merge");

function mergeMode() {
  try { return fs.readFileSync(mergeFile(), "utf8").trim() === "keep" ? "keep" : "delete"; } catch { return "delete"; }
}

// Throws, with why, when the file can't be written.
function saveMergeMode(mode) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(mergeFile(), mode === "keep" ? "keep" : "delete");
  } catch (e) { throw new Error(`Can't save the merge mode: ${e.message}`); }
}

// owner/repo, as gh names a repo: no "." or ".." for either part.
const isRepoName = (name) => typeof name === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name) && !name.split("/").some((s) => s === "." || s === "..");

// A branch name git itself would take (git check-ref-format's rules): nothing that
// could be read as a flag, a path out of the endpoint, or another ref.
function isBranchName(b) {
  return typeof b === "string" && b.length > 0 && b.length <= 255 && b !== "@" &&
    !/[\x00-\x20\x7f~^:?*[\\]/.test(b) && !b.includes("..") && !b.includes("//") && !b.includes("@{") &&
    !b.startsWith("-") && !b.startsWith("/") && !b.endsWith("/") && !b.endsWith(".") &&
    !b.split("/").some((s) => s.startsWith(".") || s.endsWith(".lock"));
}

// The host of the repo's web URL, for gh api's --hostname: gh would otherwise send
// the request to github.com, whatever the repo's host. Null when it isn't a plain
// http(s) URL with a host name.
function hostOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i.test(u.host) ? u.host.toLowerCase() : null;
  } catch { return null; }
}

// What becomes of a merged GitHub pull request's branch: { args } for the `gh api`
// call that deletes it on GitHub, or { kept } with why it stays; null when the repo
// deletes merged branches itself. Only a branch of this repo is ever deleted: never
// one of a fork, or one gh didn't say is not; never the branch it merged into or
// the repo's default branch, nor any while gh didn't say which that is; and only
// by a name, repo and host that pass their checks. `pr` and `repo` are the list's,
// as they were when the merge was pressed.
function branchDelete(repo, pr) {
  if (repo?.autoDelete === true) return null;
  const branch = pr?.branch;
  if (pr?.cross !== false) return { kept: pr?.cross === true ? "it's in a fork" : "gh didn't say whether it's in a fork" };
  if (!isBranchName(branch)) return { kept: "its name isn't one git takes" };
  if (typeof repo?.defaultBranch !== "string" || typeof pr.base !== "string") return { kept: "gh didn't say which branch is the default" };
  if (branch === pr.base || branch === repo.defaultBranch) return { kept: "it's the branch it merged into, or the default one" };
  const host = hostOf(repo.url);
  if (!isRepoName(repo.name) || !host) return { kept: "the repo's name or host can't be read" };
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  return { args: ["api", "--hostname", host, "-X", "DELETE", `repos/${repo.name}/git/refs/heads/${ref}`] };
}

// The pull requests merged from the panel. A refresh that began before a merge
// finished can answer after it, with the pull request still open: its answer
// mustn't list it again. begin() numbers each refresh as it starts, add() notes a
// merge in a repo's root as it finishes, and filter() drops, from a refresh's pull
// requests, those merged in that root since the refresh began. A refresh that
// began after a merge is the forge's own word on it, so filter() then forgets it.
function mergeGuard() {
  let latest = 0;
  const merged = new Map();
  const key = (root, number) => `${root}\n${number}`;
  return {
    begin: () => ++latest,
    add(root, number) { merged.set(key(root, number), latest); },
    filter(prs, root, began) {
      const kept = (prs ?? []).filter((p) => !(merged.get(key(root, p.number)) >= began));
      for (const [k, at] of merged) if (at < began && k.startsWith(key(root, ""))) merged.delete(k);
      return kept;
    },
  };
}
const merges = mergeGuard();
// The same for the issues closed from the panel (#27).
const closes = mergeGuard();

// Whether the press that asked is a Merge press about `number`, or a Close press
// (#27): an issue and a pull request can have the same number.
const askingMerge = (number) => ui.confirm?.kind !== "close" && ui.confirm?.number === number;
const askingClose = (number) => ui.confirm?.kind === "close" && ui.confirm.number === number;

// The Merge button of pull request `item`, on any forge that can merge: its
// number, how it is shown (#12, or !12 on GitLab), `armed` once a press asked, and
// `merging` while its merge runs (#20): only in the repo it was pressed in, since
// another repo can have a pull request with the same number.
function mergeFor(item) {
  const forge = ui.forge;
  if (!forge?.mergeArgs || !item || !isNumber(item.number)) return null;
  const merging = ui.merging?.number === item.number && ui.merging.root === ui.root;
  return { number: item.number, ref: `${forge.mark}${item.number}`, armed: askingMerge(item.number), merging };
}

// A second press sooner than this after the first is a double click, not a
// confirmation: it does nothing, and the question stays (#13).
const MERGE_GAP = 400;

const noMerge = (ref) => `Can't merge ${ref}: the repo allows no squash, merge commit or rebase, or gh didn't say which.`;

// A Merge button pressed, or m (#37). The pull request is found again by its
// number, so only that one is ever merged. One merge, or one launch, at a time.
// `byKey` is y answering the question (#37): a key is no double click, so it
// confirms however soon after the press that asked.
function pressMerge(number, byKey = false) {
  if (ui.acting || ui.menu) return ui.acting;
  const index = shown("prs").findIndex((p) => p.number === number), pr = shown("prs")[index];
  const merge = mergeFor(pr);
  if (!merge) return null;
  if (askingMerge(number)) {
    if (!byKey && Date.now() - ui.confirm.at < MERGE_GAP) return null;
    ui.confirm = null;
    ui.sel.prs = index;
    return mergeNow(number);
  }
  const method = ui.forge.mergeMethod(ui.repo);
  if (!method) {
    ui.confirm = null;
    say("error", noMerge(merge.ref));
    return null;
  }
  // The question leaves the selection and the scroll as they were, so Confirm merge
  // is drawn where Merge was pressed; only when the notice would cover it does the
  // list scroll, just enough to keep it in view.
  const inView = ui.buttons.some((b) => b.merge === number);
  ui.confirm = { kind: "merge", number, notice: null, at: Date.now() };
  // The notice names the merge mode too (#39): whether the branch goes with it.
  const then = mergeMode() === "keep" ? "keeping its branch" : "then delete its branch";
  // What stands in the way comes first: the forge may still take the merge.
  const { state, why } = readiness(pr);
  const first = why && state !== "ready" ? `${why}. ` : "";
  ui.notice = { tone: "info", text: clean(ui.touch ? `${first}Tap Confirm to merge ${merge.ref} (${method}, ${then}). Any other tap cancels.`
    : `${first}Press Confirm merge ${merge.ref} or y to merge it (${method}, ${then}). Any other key or click cancels.`), url: null };
  ui.confirm.notice = ui.notice;
  ui.reveal = true;
  draw();
  for (let i = 0; inView && i < 12 && !ui.buttons.some((b) => b.merge === number); i++) { ui.top.prs++; draw(); }
  return null;
}

// Takes back a press that only asked, Merge or Close, and the notice that asked.
function cancelMerge() {
  if (ui.notice && ui.notice === ui.confirm?.notice) ui.notice = null;
  ui.confirm = null;
  draw();
}

// y while a Merge or Close press asks (#37): the second press, from the keyboard.
function confirmByKey() {
  const { kind, number } = ui.confirm;
  return kind === "close" ? pressClose(number, true) : pressMerge(number, true);
}

// The second press: like a launch, it holds ui.acting while the CLI runs, so its
// progress stays up and nothing else starts meanwhile. A merge that fails on the
// way gives its button back before the notice saying so is drawn (#20).
function mergeNow(number) {
  ui.acting = mergePr(number)
    .catch((e) => { ui.merging = null; say("error", `Can't merge ${ui.forge?.mark ?? "#"}${number}: ${e.message}`); })
    .finally(() => { ui.acting = null; ui.merging = null; draw(); });
  return ui.acting;
}

async function mergePr(number) {
  const forge = ui.forge, root = ui.root, repo = ui.repo, pr = ui.prs.find((p) => p.number === number);
  const ref = `${forge?.mark ?? "#"}${number}`;
  if (!pr || !forge?.mergeArgs || !root) return say("error", `The ${forge?.pr ?? "pull request"} ${ref} isn't in the list any more, so nothing was merged.`);
  if (!forge.mergeMethod(repo)) return say("error", noMerge(ref));
  // The merge mode (#39), read now, and the same for the merge and its branch.
  const mode = mergeMode();
  const args = forge.mergeArgs(number, repo, pr.head, mode);
  const sh = (a) => run(forge.cli, a, { cwd: root }).catch((e) =>
    ({ code: -1, stdout: "", stderr: e.code === "ENOENT" ? `${forge.cli} isn't installed` : e.message }));
  // Its button reads Merging #N… from the first frame on, and takes no press (#20).
  // It's given back before the frame that says how the merge went, which is the
  // last one drawn when nothing more happens.
  ui.merging = { root, number };
  say("info", `Merging ${ref}…`);
  const r = await sh(args);
  if (r.code !== 0) {
    ui.merging = null;
    return say("error", `Can't merge ${ref}: ${firstLine(r.stderr) || firstLine(r.stdout) || `${forge.cli} exited ${r.code}`}`);
  }
  // A merge the CLI accepted can still be waiting: for checks (auto-merge) or in a
  // merge queue. Only a pull request the forge says is merged leaves the list.
  const view = await sh(forge.viewArgs(number));
  ui.merging = null;
  let merged = null;
  if (view.code === 0) try { merged = forge.merged(JSON.parse(view.stdout)); } catch {}
  if (merged === true) {
    // Out of the list now, and out of a refresh that was already running.
    merges.add(root, number);
    if (ui.root === root) {
      changeLists(() => { ui.prs = ui.prs.filter((p) => p.number !== number); });
      // Tidying the checkout can take a while: no press meanwhile is on the old rows.
      draw();
    }
    // Only now, with the forge saying it merged, is its branch deleted (#39), and
    // then the checkout tidied (#41); a failure there is said, but the merge stands.
    if (mode === "delete") {
      const [tone, text] = forge.branchDelete ? await deleteBranch(forge, sh, ref, repo, pr) : ["ok", `Merged ${ref}`];
      const steps = await localCleanup(root, repo, pr);
      say(tone === "error" || steps.some((s) => s.failed) ? "error" : tone, [text, ...steps.map((s) => s.text)].join("; "));
    } else say("ok", `Merged ${ref}`);
  } else if (merged === false) say("ok", `${ref} will merge when its checks pass or the queue reaches it`);
  else say("ok", `Merge sent for ${ref}; refreshing to see its state`);
  // Read the list again: now, or on the next poll when a refresh is already running.
  ui.fetchedAt = 0;
  refresh();
}

// A merged pull request's branch, deleted on GitHub by `gh api` (#39), and
// [tone, text] for the notice that says how it went. "Reference does not exist"
// is a branch already gone (HTTP 422): deleted all the same.
async function deleteBranch(forge, sh, ref, repo, pr) {
  const plan = forge.branchDelete(repo, pr);
  if (!plan) return ["ok", `Merged ${ref}`];
  if (plan.kept) return ["ok", `Merged ${ref} and kept its branch ${pr.branch ?? ""}: ${plan.kept}`];
  say("info", `Merged ${ref}; deleting its branch ${pr.branch}…`);
  const r = await sh(plan.args);
  if (r.code === 0) return ["ok", `Merged ${ref} and deleted its branch ${pr.branch}`];
  if (`${r.stderr}\n${r.stdout}`.includes("Reference does not exist")) return ["ok", `Merged ${ref}; its branch ${pr.branch} was already deleted`];
  return ["error", `Merged ${ref}, but couldn't delete its branch ${pr.branch}: ${firstLine(r.stderr) || firstLine(r.stdout) || `${forge.cli} exited ${r.code}`}`];
}

// ── Back on the default branch after a merge (#41) ──────────────────────────
// In the merge mode that deletes, once the forge says the pull request merged,
// the panel also tidies the checkout it merged from (the repo's folder), with git:
//  - checked out on the merged branch with nothing uncommitted, it switches to the
//    repo's default branch; on the default branch with nothing uncommitted, it
//    pulls it, --ff-only, so a default branch with commits of its own is left as it
//    is; the pull's --prune drops the remote-tracking branches whose branch is
//    gone. Otherwise `git fetch --prune` does that alone;
//  - it deletes the local copy of the merged branch, with -D since a squash merge
//    leaves it unmerged as git sees it, but only while it's not checked out and
//    its tip is still the head commit that merged: one that moved since is kept.
// Never the branch it merged into or the repo's default branch, and only a branch
// whose name git takes, and only when the default branch is known: on GitLab,
// whose CLI doesn't say which it is, no local branch is deleted. git runs with
// GIT_TERMINAL_PROMPT=0 and detached, with no terminal of its own, so a remote
// asking for a password or a passphrase (ssh's too) fails rather than prompts over
// the panel. Returns the steps, { text, failed }, in the order they ran, for the
// merge's notice; a failure's reason is git's first fatal: or error: line.
async function localCleanup(root, repo, pr) {
  const branch = pr?.branch;
  if (!isBranchName(branch) || branch === pr.base || branch === repo?.defaultBranch) return [];
  const main = isBranchName(repo?.defaultBranch) ? repo.defaultBranch : null;
  const steps = [];
  const git = (args) => run("git", args, { cwd: root, detached: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).catch((e) =>
    ({ code: -1, stdout: "", stderr: e.code === "ENOENT" ? "git isn't installed" : e.message }));
  // git pull's stderr starts with the fetch's "From <remote>" or a hint: the reason
  // is on its fatal: or error: line.
  const why = (r) => `${r.stderr ?? ""}`.split("\n").map((l) => l.trim()).find((l) => /^(fatal|error):/.test(l))
    || firstLine(r.stderr) || firstLine(r.stdout) || `git exited ${r.code}`;
  const ok = (text) => steps.push({ text, failed: false });
  const fail = (text, r) => steps.push({ text: `${text}: ${why(r)}`, failed: true });
  const head = await git(["branch", "--show-current"]);
  if (head.code !== 0) { fail("couldn't read the checkout", head); return steps; }
  // Empty on a detached HEAD: on no branch, so none is switched from.
  let current = head.stdout.trim();
  let clean = false;
  if (main && (current === branch || current === main)) {
    const status = await git(["status", "--porcelain"]);
    if (status.code !== 0) { fail("couldn't read the checkout", status); return steps; }
    clean = status.stdout.trim() === "";
  }
  if (current === branch) {
    if (!main) ok(`stayed on ${branch}: the default branch isn't known`);
    else if (!clean) ok(`stayed on ${branch}: it has uncommitted changes`);
    else {
      const r = await git(["switch", main]);
      if (r.code !== 0) fail(`couldn't switch to ${main}`, r);
      else { current = main; ok(`switched to ${main}`); }
    }
  }
  if (main && current === main && clean) {
    const r = await git(["pull", "--ff-only", "--prune"]);
    if (r.code === 0) ok(`pulled ${main}`);
    else fail(`couldn't pull ${main}`, r);
  } else {
    const r = await git(["fetch", "--prune"]);
    if (r.code !== 0) fail("couldn't prune the deleted branches", r);
  }
  if (main && current !== branch) {
    const tip = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    // Not found: there's no local copy to delete.
    if (tip.code === 0) {
      if (!isCommit(pr.head) || tip.stdout.trim() !== pr.head) ok(`kept the local ${branch}: its tip isn't the commit that merged`);
      else {
        const r = await git(["branch", "-D", "--", branch]);
        if (r.code === 0) ok(`deleted the local ${branch}`);
        else fail(`couldn't delete the local ${branch}`, r);
      }
    }
  }
  return steps;
}

// ── Closing an issue (#27) ──────────────────────────────────────────────────
// Every issue, on GitHub and GitLab, has a Close button. Like Merge, the first
// press only asks: the button reads Confirm close #N, and the notice says pressing
// it closes the issue. A second press, or y, closes that issue with `gh issue close`
// (`glab issue close` on GitLab), and nothing else: no agent, no pull request.
// Any other key or click takes the question back.

// The Close button of issue `item`: its number, how it is shown, `armed` once a
// press asked, and `closing` while its close runs, only in the repo it was pressed in.
function closeFor(item) {
  const forge = ui.forge;
  if (!forge?.closeArgs || !item || !isNumber(item.number)) return null;
  const closing = ui.closing?.number === item.number && ui.closing.root === ui.root;
  return { number: item.number, ref: `#${item.number}`, verb: "Close", doing: "Closing", armed: askingClose(item.number), closing };
}

// A Close button pressed, or c (#37). The issue is found again by its number, so
// only that one is ever closed. One close, merge or launch at a time. `byKey` is y
// answering the question, as for Merge.
function pressClose(number, byKey = false) {
  if (ui.acting || ui.menu) return ui.acting;
  const index = shown("issues").findIndex((i) => i.number === number);
  const close = closeFor(shown("issues")[index]);
  if (!close) return null;
  if (askingClose(number)) {
    if (!byKey && Date.now() - ui.confirm.at < MERGE_GAP) return null;
    ui.confirm = null;
    ui.sel.issues = index;
    return closeNow(number);
  }
  // As with Merge, the question scrolls the list only when the notice would cover
  // the button, so Confirm close is drawn where Close was pressed.
  const inView = ui.buttons.some((b) => b.close === number);
  ui.confirm = { kind: "close", number, notice: null, at: Date.now() };
  ui.notice = { tone: "info", text: clean(ui.touch ? `Tap Confirm to close ${close.ref}. Any other tap cancels.`
    : `Press Confirm close ${close.ref} or y to close it. Any other key or click cancels.`), url: null };
  ui.confirm.notice = ui.notice;
  ui.reveal = true;
  draw();
  for (let i = 0; inView && i < 12 && !ui.buttons.some((b) => b.close === number); i++) { ui.top.issues++; draw(); }
  return null;
}

// The second press: it holds ui.acting while the CLI runs, like a merge.
function closeNow(number) {
  ui.acting = closeIssue(number)
    .catch((e) => { ui.closing = null; say("error", `Can't close #${number}: ${e.message}`); })
    .finally(() => { ui.acting = null; ui.closing = null; draw(); });
  return ui.acting;
}

async function closeIssue(number) {
  const forge = ui.forge, root = ui.root, ref = `#${number}`;
  if (!ui.issues.some((i) => i.number === number) || !forge?.closeArgs || !root) return say("error", `The issue ${ref} isn't in the list any more, so nothing was closed.`);
  // Its button reads Closing #N… until the CLI answers, and takes no press.
  ui.closing = { root, number };
  say("info", `Closing ${ref}…`);
  const r = await run(forge.cli, forge.closeArgs(number), { cwd: root }).catch((e) =>
    ({ code: -1, stdout: "", stderr: e.code === "ENOENT" ? `${forge.cli} isn't installed` : e.message }));
  ui.closing = null;
  if (r.code !== 0) return say("error", `Can't close ${ref}: ${firstLine(r.stderr) || firstLine(r.stdout) || `${forge.cli} exited ${r.code}`}`);
  // Out of the list now, and out of a refresh that was already running.
  closes.add(root, number);
  if (ui.root === root) {
    changeLists(() => { ui.issues = ui.issues.filter((i) => i.number !== number); });
  }
  say("ok", `Closed ${ref}`);
  ui.fetchedAt = 0;
  refresh();
}

const readable = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const dirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch { return []; } };
const json = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const safeName = (n) => typeof n === "string" && /^[\w.-]+$/.test(n) ? n : null;
const pluginName = (dir) => safeName(json(path.join(dir, ".claude-plugin", "plugin.json"))?.name);
// Claude Code, started directly or by `mcc run`, takes a skill as a slash command.
const claudeStyle = (kind) => kind === "claude" || kind === "mcc";

// How to call `skill` for an agent of `kind` working in `root`: its name, or
// "plugin:name" when Claude has it only from a plugin; null when it isn't found.
// Folders are checked for every kind, since a wrong "not installed" is the worse mistake.
// `claudeDir` is the Claude Code config folder to look in: for mcc, the profile's
// folder that `mcc env` reports; ~/.claude when it isn't given. Devin keeps its
// own in ~/.config/devin, ~/.config/cognition and a repo's .devin or .cognition.
function findSkill(kind, skill, root, claudeDir = null) {
  const home = os.homedir(), claude = claudeDir || path.join(home, ".claude");
  const folders = [".claude", ".agents", ".codex", ".cognition", `.${kind}`].flatMap((d) => [path.join(home, d, "skills"), ...(root ? [path.join(root, d, "skills")] : [])]);
  folders.push(...["devin", "cognition"].map((d) => path.join(home, ".config", d, "skills")));
  if (claudeStyle(kind)) folders.push(path.join(claude, "skills"));
  if (folders.some((f) => readable(path.join(f, skill, "SKILL.md")))) return skill;
  if (!claudeStyle(kind)) return null;
  // Claude plugins: the installed ones (installed_plugins.json) that settings.json
  // doesn't disable, each with <installPath>/skills/<skill>, and synced ones, laid
  // out as plugins/synced/<account>/<plugin>/<skill>. A cached copy alone doesn't count.
  const plugins = path.join(claude, "plugins");
  const enabled = { ...json(path.join(claude, "settings.json"))?.enabledPlugins };
  if (root) for (const f of ["settings.json", "settings.local.json"]) Object.assign(enabled, json(path.join(root, ".claude", f))?.enabledPlugins);
  const installed = Object.entries(json(path.join(plugins, "installed_plugins.json"))?.plugins ?? {})
    .filter(([key, list]) => enabled[key] !== false && Array.isArray(list))
    .flatMap(([key, list]) => list
      .filter((i) => typeof i?.installPath === "string" && (i.scope !== "project" && i.scope !== "local" || i.projectPath === root))
      .map((i) => [i.installPath, safeName(key.split("@")[0])]));
  const roots = [...installed, ...dirs(path.join(plugins, "synced")).flatMap(dirs).map((p) => [p, null])];
  for (const [dir, fallback] of roots) {
    if (![path.join(dir, "skills", skill), path.join(dir, skill)].some((d) => readable(path.join(d, "SKILL.md")))) continue;
    const name = pluginName(dir) ?? fallback;
    return name ? `${name}:${skill}` : skill;
  }
  return null;
}

// Built from the skill name and an integer only, or from your custom prompt
// (`template`) with its {number} filled in: never from a title or body. For
// Auto-pilot (#31), from the checked issues' numbers: the skill with --issues
// 12,15, or your prompt with its {numbers} filled in.
function promptFor(kind, skill, action, template = null) {
  if (action.numbers !== undefined) {
    if (template !== null) return P.expandNumbers(template, action.numbers);
    const list = P.expandNumbers(P.PROMPT_LIST_TOKEN, action.numbers);
    return claudeStyle(kind) ? `/${skill} --issues ${list}` : `Use the ${skill} skill with --issues ${list}.`;
  }
  if (!isNumber(action.number)) throw new Error("not a number");
  if (template !== null) return P.expandPrompt(template, action.number);
  return claudeStyle(kind) ? `/${skill} ${action.number}` : `Use the ${skill} skill on ${action.noun} #${action.number}.`;
}

function say(tone, text, url = null) {
  ui.notice = { tone, text: clean(text), url };
  ui.follow = true;
  draw();
}

// An executable on PATH, found by looking at the folders: no shell runs.
function which(name) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try { if (fs.statSync(file).isFile()) { fs.accessSync(file, fs.constants.X_OK); return file; } } catch {}
  }
  return null;
}

// The mcc binary, looked for in the places the mcc panel looks (adapted from
// mcc/panel.js, since extensions share no code): $MCC_BIN, else PATH, else the
// places mcc's installers use, as the PATH Rex's server starts the panel with may be
// thinner than your shell's (#63). An MCC_BIN that isn't the full path of an
// executable file (a stale or relative one) is passed over for the rest, rather than
// being a command that fails later; relative folders are skipped, as which() skips
// them. REX_GITHUB_MCC_SYSTEM_DIRS, set only by the tests, replaces the two
// system-wide folders, so the tests never find the mcc of the machine running them.
function findMcc() {
  const runs = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };
  const given = process.env.MCC_BIN;
  if (given && path.isAbsolute(given) && runs(given)) return given;
  const home = os.homedir();
  const system = process.env.REX_GITHUB_MCC_SYSTEM_DIRS?.split(path.delimiter) ?? ["/opt/homebrew/bin", "/usr/local/bin"];
  const dirs = [...(process.env.PATH || "").split(path.delimiter), path.join(home, ".local", "bin"), path.join(home, ".cargo", "bin"), ...system];
  for (const dir of dirs) {
    if (dir && path.isAbsolute(dir) && runs(path.join(dir, "mcc"))) return path.join(dir, "mcc");
  }
  return null;
}

// A command's output on one line, without its colors or any other control character.
const oneLine = (text) => fit(clean(firstLine(String(text ?? "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""))).trim(), 160);

// The profile store, read again on every use: the app may have changed it.
function readStore() {
  const file = P.storePath(os.homedir());
  let text = null, failed = null;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") failed = e.message; }
  const parsed = P.parseStore(text);
  if (failed) { parsed.warnings.unshift(`Can't read ${file}: ${failed}`); parsed.readOnly = true; }
  keepLabels(parsed.store);
  return { file, text, ...parsed };
}

// The buttons' labels from a store just read or saved, for the next draws.
function keepLabels(store) {
  ui.labels = Object.fromEntries(P.LABEL_KEYS.map((a) => [a, P.resolveLabel(store, a)]));
}

// A row's Resolve or Review button, and the a key, for the selected row. With only
// the default profile it starts at once; with more, it opens a menu of them, and the
// one you choose starts: under that row's button for a click, and for a ("keys") at
// the bottom of the panel, just above the key hints, where a phone over remote access
// shows it (#28). One launch, or one menu, at a time. The header has no such button
// any more (#13).
function act(view = ui.view, index = ui.sel[view], anchor = "row") {
  const action = actionFor(view, shown(view)[index]);
  if (!action || ui.acting || ui.menu) return ui.acting;
  const { store } = readStore();
  const { entries, sel } = P.profileChoices(store, action.key);
  if (entries.length === 1) return start(action, entries[0], P.resolvePrompt(store, action.key));
  ui.menu = { view, number: action.number, key: action.key, entries, sel, top: 0, anchor };
  ui.follow = true;
  draw();
  return ui.acting;
}

function start(action, profile, template) {
  ui.launching = { root: ui.root, view: action.numbers ? null : ui.view, number: action.number, numbers: action.numbers };
  ui.acting = launch(action, ui.root || cwd, profile, template)
    // An Auto-pilot that started leaves the mode, nothing checked (#31).
    .then((started) => { if (started && action.numbers) { leaveAutopilot(); draw(); } })
    .catch((e) => say("error", `Can't start an agent: ${e.message}`))
    // The buttons were off while it ran: they are given back.
    .finally(() => { ui.acting = null; ui.launching = null; draw(); });
  return ui.acting;
}

// The menu's entry `i`, chosen: the store is read again, so a profile deleted since
// the menu opened, or a row gone in a refresh, starts nothing and says why. The
// action's custom prompt goes with whichever profile it is.
function startChoice(i) {
  const m = ui.menu;
  if (!m || ui.acting) return ui.acting;
  ui.menu = null;
  const { store } = readStore();
  const chosen = m.entries[i], profile = chosen ? P.findChoice(store, chosen.id) : null;
  // Auto-pilot's: the issues checked now, so one closed meanwhile isn't sent (#31).
  if (m.autopilot) {
    const numbers = checkedNumbers();
    if (!numbers.length) { gone(m); return null; }
    if (!profile) {
      say("error", `The profile ${chosen?.name ?? ""} isn't there any more, so nothing started: press Start to choose another.`);
      return null;
    }
    return start(autopilotAction(numbers), profile, P.resolvePrompt(store, "autopilot"));
  }
  const action = actionFor(m.view, shown(m.view).find((x) => x.number === m.number));
  if (!action) { gone(m); return null; }
  if (!profile) {
    say("error", `The profile ${chosen?.name ?? ""} isn't there any more, so nothing started: press a or ${action.label} to choose another.`);
    return null;
  }
  return start(action, profile, P.resolvePrompt(store, m.key));
}

// The menu's row left the list, in a refresh: nothing starts.
function gone(m) {
  if (m.autopilot) return say("error", "None of the checked issues is in the list any more, so nothing started.");
  const { noun } = ACTIONS[m.view];
  say("error", `The ${noun} #${m.number} isn't in the list any more, so nothing started.`);
}

function closeMenu() {
  ui.menu = null;
  draw();
}

// Keys and the mouse while the menu is open: ↑↓ (or k and j) move, stopping at either
// end; enter starts the one chosen; esc or q closes it, as does the wheel or a click
// anywhere but on a profile; ? lists these keys (#37). Ctrl-C still closes the panel.
// Other keys do nothing.
function menuKey(m) {
  const k = m[0], menu = ui.menu;
  if (m[1] != null) {
    const button = Number(m[1]);
    if (button === 0 && m[4] === "M") click(Number(m[2]) - 1, Number(m[3]) - 1);
    else if (button === 64 || button === 65) closeMenu();
    return;
  }
  if (k === "\x03") return quit();
  if (UP.includes(k) || k === "k") menu.sel = Math.max(0, menu.sel - 1);
  else if (DOWN.includes(k) || k === "j") menu.sel = Math.min(menu.entries.length - 1, menu.sel + 1);
  else if (k === "\r" || k === "\n") return startChoice(menu.sel);
  else if (k === "\x1b" || k === "q") return closeMenu();
  else if (k === "?") return openHelp("menu");
  else return;
  draw();
}

// How long a new agent gets before the panel checks that it is still running.
const STARTUP_MS = Number(process.env.REX_GITHUB_STARTUP_MS) || 3000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The agents the panel recognizes in a pane, by the name you run them with: the
// new pane goes to the right of yours. Which agent starts is the profile's, not this list's.
const AGENT_NAMES = ["claude", "codex", "gemini", "opencode", "pi", "vibe", "devin"];
// Agents whose running program has another name than the command: `vibe` is a
// Python script that runs Mistral Vibe's own binary, vibe-rs.
const AGENT_ALIASES = { "vibe-rs": "vibe" };

// Which agent a terminal runs, from its foreground process: the name it was run
// by (Claude's executable is named after its version), or a node script's name.
function agentOf(proc) {
  const fg = proc?.foreground;
  if (!fg) return null;
  for (const p of [fg.script, fg.invoked_path, fg.argv0, fg.path, fg.name]) {
    if (typeof p !== "string") continue;
    const base = path.basename(p).replace(/^-/, "").replace(/\.[cm]?js$/, "");
    const name = Object.hasOwn(AGENT_ALIASES, base) ? AGENT_ALIASES[base] : base;
    if (AGENT_NAMES.includes(name)) return name;
  }
  return null;
}

// The command line that starts a profile's agent in the new pane, prompt last.
// Each harness takes its first prompt on the command line and stays interactive,
// so nothing has to be typed: an agent that first asks something, such as whether
// you trust the folder, takes the prompt once you answer. `plan` is
// P.buildLaunch's, so the flags come from a checked profile only. Rex passes the
// words as they are: no shell reads them. A command plan runs as it is, but for
// mcc, which runs from its full path: Mistral Vibe's is `vibe <prompt>`, or
// `env VIBE_ACTIVE_MODEL=M vibe <prompt>` with a model, and OpenCode's with a
// model `env OPENCODE_CONFIG_CONTENT={"model":"M"} opencode --standalone --prompt <prompt>`,
// and Devin's `devin [--model M] -- <prompt>`. A profile's own launch arguments
// (#48) are in the plan already, after its model and thinking flags: in extraArgs,
// or in the command before the prompt (before Devin's -- and OpenCode's --prompt).
function agentArgv(plan, prompt, mcc = "mcc") {
  if (plan.mode === "command") return plan.argv[0] === "mcc" ? [mcc, ...plan.argv.slice(1)] : plan.argv.slice();
  if (plan.kind === "opencode") return ["opencode", ...plan.extraArgs, "--prompt", prompt];
  return [plan.kind, ...plan.extraArgs, prompt];
}

// `template` is the action's custom prompt, or null for the IDD skill's. A custom
// prompt is sent as written, so it needs no skill: nothing looks for one. `action`
// has a `number`, or for Auto-pilot (#31) the checked issues' `numbers`. Resolves
// true once the agent's pane has started, so Start can leave the mode.
async function launch(action, root, profile, template = null) {
  // The profile is checked before anything runs: an unchecked one never reaches a command line.
  const invalid = P.validateProfile(profile);
  if (invalid.length) throw new Error(`Invalid profile: ${invalid.join("; ")}`);
  const harness = profile.harness, shown = P.HARNESS_NAMES[harness];
  // So is a custom prompt, with the number in it. Auto-pilot's grows with each issue
  // checked, so one that only fits with fewer says so.
  const custom = template === null ? null : promptFor(harness, null, action, template);
  const bad = custom === null ? [] : P.validatePrompt(custom);
  if (bad.length && action.numbers && [...custom].length > P.PROMPT_MAX) {
    const n = action.numbers.length;
    throw new Error(`The ${P.PROMPT_LABELS[action.key]} is ${[...custom].length} characters with ${n} issue${n === 1 ? "" : "s"} in it, more than ${P.PROMPT_MAX}: check fewer issues, or shorten it`);
  }
  if (bad.length) throw new Error(`Invalid prompt: ${bad.join("; ")}`);
  const what = action.numbers ? issueList(action.numbers) : `${action.noun} #${action.number}`, verb = action.verb ?? action.key;
  const again = action.button ?? action.label;
  if (!SELF) return say("error", `Open this panel in Rex to ${verb} ${what} with an agent.`);
  const mcc = harness === "mcc" ? findMcc() : null;
  if (harness === "mcc" && !mcc) {
    return say("error", `mcc isn't on your PATH: press s to pick another profile for ${action.profiles ?? action.label}, or install mcc.`);
  }
  say("info", `Finding where to ${verb} ${what}…`);
  const view = await rexApi("session.view");
  if (view.error) return say("error", `Can't read this tab: ${view.error}`);
  const me = windowOf(view.result, SELF);
  if (!me) return say("error", "Can't find the panel's tab");
  // The new pane goes to the right of your agent, side by side: the one in the pane
  // the panel follows, else one in the panel's tab; with no agent there, to the
  // right of the pane the panel follows.
  const others = blocksOf(me).map((b) => b.block_id).filter((id) => id !== SELF);
  let agent = null;
  for (const id of [...others.filter((id) => id === target), ...others.filter((id) => id !== target)]) {
    if (agentOf(await processOf(id))) { agent = id; break; }
  }
  const anchor = agent ?? (others.includes(target) ? target : null);
  if (!anchor) return say("error", `No agent in this tab and no pane to start one next to. Click a pane here, then ${again} again.`);

  let claudeDir = null;
  if (harness === "mcc" && custom === null) {
    // The Claude Code profile `mcc run` would start in this repo, and its folder; for
    // a profile imported from mcc, the one it pins with --profile (#63).
    const env = await run(mcc, ["env", "-q", "--shell", "bash", ...(profile.mccProfile ? [profile.mccProfile] : [])], { cwd: root, timeout: 10000 })
      .catch((e) => ({ code: -1, stdout: "", stderr: e.message }));
    claudeDir = env.code === 0 ? P.parseMccEnv(env.stdout, os.homedir()) : null;
    if (!claudeDir) {
      const why = env.code === 0 ? "mcc env didn't name a Claude Code folder" : `mcc env failed: ${firstLine(env.stderr) || `exit ${env.code}`}`;
      // An imported profile's mcc profile renamed or deleted in mcc since: the skills
      // aren't what is missing.
      if (profile.mccProfile && env.code !== 0) {
        return say("error", `mcc can't find the mcc profile ${profile.mccProfile} (${why}): press s to import it again, or to pick another profile for ${action.profiles ?? action.label}.`);
      }
      return say("error", `The ${action.skill} skill isn't found for mcc (${why}). Install the skills from:`, IDD);
    }
  }
  const skill = custom === null ? findSkill(harness, action.skill, root, claudeDir) : null;
  if (custom === null && !skill) return say("error", `The ${action.skill} skill isn't installed for ${shown}. Install the skills from:`, IDD);
  const text = custom ?? promptFor(harness, skill, action);
  const plan = P.buildLaunch(profile, text);
  const note = plan.warnings.length ? ` (${plan.warnings.join("; ")})` : "";

  say("info", `Starting ${shown} to ${verb} ${what}…`);
  const split = await run(REX, ["split", "-s", await sessionId(), "-b", anchor, "--split=right", "-c", root, "--focus=false",
    "--label", paneLabel(action), "--json", "--", ...agentArgv(plan, text, mcc)], { timeout: 10000 }).catch((e) =>
    ({ code: -1, stdout: "", stderr: e.code === "ENOENT" ? "rex isn't installed" : e.message }));
  let pane = null;
  try { pane = JSON.parse(split.stdout).block_ids?.[0] ?? null; } catch {}
  if (split.code !== 0 || !pane) return say("error", `Can't open a pane for ${shown}: ${rexError(split)}`);

  // Rex keeps a pane whose program fails at once open, so you can read why.
  await sleep(STARTUP_MS);
  const proc = await rexApi("block.method", { block_id: pane, method: "process", args: {} });
  if (proc.error) return say("error", `${shown} closed right after it started. Run it yourself: ${text}`);
  const exit = proc.result?.last_exit;
  if (exit) return say("error", `${shown} didn't start (${exit.error || `exit ${exit.exit_code}`}). The new pane shows why.`);
  // mcc can ask something before Claude Code starts, such as about a usage limit,
  // and Rex can't tell which of the two is running: the panel says what it knows.
  if (harness === "mcc") say("ok", `Opened mcc in a new pane. If it asks something first, such as about a usage limit, answer it there; Claude Code then works on: ${text}`);
  else say("ok", `Started ${shown} in a new pane: ${text}${note}`);
  return true;
}

// ── Rendering ───────────────────────────────────────────────────────────────

// One row: its icon, the title (2 lines), a line of the description, the meta line,
// whose branch gives before its age does, then `left`, what is known of it, and its
// buttons at the right edge. `left` takes the cells it may use and returns { w, s }.
// Right under the buttons comes the question one of them asks, so it is read where it
// is answered. The lines carry `buttons`: { line, hits, count }. The row selected has a
// bar at its left, or, once the terminal's colors are known, a background (see draw).
// The age is since `aged`, the row's last update unless the list is filtered or sorted by
// when it was created (#147); `tags` are chips on a line of their own.
function rowLines(item, selected, cols, { icon, meta, aged = "updatedAt", tags = [], left = null, cells = [], asks = null, tall = false }) {
  const inner = Math.max(10, cols - 5), bar = selected && !ui.tone ? accent("▌") : " ";
  const lines = [];
  wrap(item.title || "", inner, 2).forEach((t, i) => lines.push(`${bar} ${i ? " " : icon} ${link(item.url, bold(t))}`));
  lines.push(`${bar}   ${item.body ? muted(fit(item.body, inner)) : dim("No description")}`);
  const age = ` · ${aged === "createdAt" && createdAt(item) === null ? "?" : ago(item[aged])}`;
  lines.push(`${bar}   ${dim(fit(meta, Math.max(0, inner - width(age))) + age)}`);
  if (tags.length) lines.push(`${bar}   ${labelChips(tags, inner).s}`);
  const b = rowButtons(cells, inner, tall), room = inner - b.w - (b.w ? 1 : 0), said = left && !asks && room >= 5 ? left(room) : { w: 0, s: "" };
  if (cells.length) {
    lines.buttons = { line: lines.length, count: b.lines.length, hits: b.hits.map((h) => ({ ...h, from: h.from + 4 + inner - b.w, to: h.to + 4 + inner - b.w })) };
    b.lines.forEach((l, k) => { const mid = k === (tall ? 1 : 0); lines.push(`${bar}   ${mid ? said.s : ""}${" ".repeat(inner - b.w - (mid ? said.w : 0))}${l}`); });
  } else if (said.w) lines.push(`${bar}   ${said.s}`);
  if (asks) wrap(asks, inner - 2, 5).forEach((l, i) => lines.push(`${bar}   ${i ? " " : MARKS.ask()} ${l}`));
  return lines;
}

// A URL as lines of at most `max` cells. A terminal finds a plain URL only when it
// sits whole on one line, so a URL that has to wrap breaks right after its scheme: no
// line is then a cut-off URL that a Ctrl-click would open.
function urlLines(url, max) {
  const u = clean(url);
  if (width(u) <= max) return [u];
  const at = u.indexOf("://") + 3;
  return at > 2 && at <= max ? [u.slice(0, at), ...wrap(u.slice(at), max, Infinity)] : wrap(u, max, Infinity);
}

// What a merge would meet, as the last fetch read it: a state for the row's icon and its
// buttons, `word` for the row, and why, a sentence. It never stops a press: the forge
// decides, and the question says the same first.
const READY = { ready: ["✓", green], bad: ["✗", red], wait: ["◷", yellow], held: ["◌", dim], plain: ["○", (t) => t] };
function readiness(p) {
  if (p.conflicts) return { state: "bad", word: "Conflicts", why: `Conflicts with ${p.base ?? "its base branch"}` };
  if (p.checks === "fail") return { state: "bad", word: "Checks failed", why: "Checks didn't pass" };
  if (p.review === "changes") return { state: "bad", word: "Needs changes", why: "Changes were requested" };
  if (p.draft) return { state: "held", word: "Draft", why: "It's still a draft" };
  if (p.checks === "pending") return { state: "wait", word: "Checks running", short: "CI running", why: "Checks are still running" };
  if (p.review === "review") return { state: "wait", word: "Needs review", why: "It still needs a review" };
  if (p.checks === "pass" || p.review === "approved" || p.clear) return { state: "ready", word: p.review === "approved" ? "Approved" : p.checks === "pass" ? "Checks passed" : "Ready", why: null };
  return { state: "plain", word: "", why: null };
}

// `more` is what draw adds: the row's buttons and question, whether they are tall, and
// whether something runs on it, its icon then being the spinner.
function prRow(p, selected, cols, { running = false, ...more } = {}) {
  const { state, word, short } = readiness(p), [mark, style] = READY[state];
  // In its color once that is known to be readable, else in the text's own.
  const left = word ? (room) => { const t = width(word) > room && short ? fit(short, room) : fit(word, room); return { w: width(t), s: ui.tone ? style(t) : t }; } : null;
  return rowLines(p, selected, cols, { icon: running ? yellow(spinner()) : style(mark), meta: [p.ref, p.author ?? "?", p.branch].filter(Boolean).join(" · "), left, ...more });
}

// An issue's labels as chips, as many as fit, then +N for the rest.
function labelChips(labels, room) {
  let w = 0, s = "";
  for (const [i, l] of labels.entries()) {
    const rest = labels.length - i - 1, gap = w ? 1 : 0, spare = room - w - gap - (rest ? 3 : 0);
    const name = fit(l.name, Math.min(18, spare - 4));
    if (spare < 7 || (w && width(name) < width(l.name) && spare < 12)) { if (room - w >= 3) { s += dim(` +${labels.length - i}`); w += 2 + String(labels.length - i).length; } break; }
    const c = ` ${rgb(l.color)("●")} ${name} `;
    s += " ".repeat(gap) + (ui.tone ? over(ui.tone.chip, c) : c);
    w += gap + width(name) + 4;
  }
  return { w, s };
}

// In Auto-pilot mode (#31) `check` is whether the issue is checked: its icon is then
// a checkbox, ☑ or ☐. `pr` is what is known of a pull request that closes it (#147), said
// while the list is filtered or sorted by that.
function issueRow(i, selected, cols, { running = false, check = null, pr = null, ...more } = {}) {
  const icon = running ? yellow(spinner()) : check === null ? "⊙" : check ? accent("☑") : "☐", labels = i.labels ?? [];
  return rowLines(i, selected, cols, { icon, meta: [i.ref, pr, i.author ?? "?"].filter(Boolean).join(" · "), left: labels.length ? (room) => labelChips(labels, room) : null, ...more });
}

const HINT = "Ctrl- or Cmd-click the URL to open it on your machine";

// A notice's mark says what kind it is, in its color; the words keep the text's own.
const MARKS = { ok: () => green("✓"), error: () => red("✗"), ask: () => yellow("?"), busy: () => yellow(spinner()), info: () => yellow("•") };
const toneOf = (notice) => !notice.tone ? "error" : notice.tone !== "info" ? notice.tone
  : notice === ui.confirm?.notice ? "ask" : acting() ? "busy" : "info";
// Lines behind a mark, the ones after the first lined up under its words.
const marked = (mark, lines) => lines.map((l, i) => ` ${i ? " " : mark} ${l}`);

// A failed open, at most `room` lines: why, what to do instead, and the whole URL.
// An agent action's notice is its message, behind its tone's mark, and maybe a URL.
// The URL, what a Ctrl-click opens, gets its lines first, then the rule above the
// notice, then the message: whole when the room allows, cut ending in "…" when it
// doesn't, and left out when the room holds only the rule and the URL. Without a
// URL the message keeps at least a line.
function noticeLines(notice, cols, room) {
  room = Math.max(0, room);
  const { url } = notice, lines = [rule("─".repeat(cols))];
  const under = url ? urlLines(url, cols - 2).map((l) => " " + link(url, urlStyle(l))) : [];
  if (under.length >= room) return under.slice(0, room);
  const most = url ? room - 1 - under.length : Math.max(1, room - 1);
  const mark = MARKS[toneOf(notice)]();
  if (most > 0 && notice.tone) lines.push(...marked(mark, wrap(notice.text, cols - 4, most)));
  else if (most > 0) {
    const why = marked(mark, wrap(notice.reason, cols - 4, most));
    const hint = most > why.length ? wrap(HINT, cols - 4, most - why.length) : [];
    lines.push(...why, ...hint.map((l) => "   " + dim(l)));
  }
  lines.push(...under);
  return lines.slice(0, room);
}

// The profile menu as a box: its title on the top border, then one line per profile
// from `m.top`, `shown` of them, an arrow on a border when more are above or below.
// Each profile is its name, and what it starts when that fits beside it; the chosen
// one is marked ▸. At most `cols` cells wide. Returns { width, lines: [{ text, entry }] }.
//
// In the touch layout it's as wide as the pane and, while they all fit, each profile
// takes two lines (`per`), its name and what it starts: a target a thumb can hit.
function menuLines(m, cols, shown, per = 1) {
  const key = m.autopilot ? AUTOPILOT.key : ACTIONS[m.view].key;
  const ref = m.autopilot ? `${m.count} issue${m.count === 1 ? "" : "s"} with` : `#${m.number} with`;
  const title = `${labelOf(key)} ${ref}`;
  const hint = (p) => {
    const h = p.id === P.DEFAULT_PROFILE.id ? "default" : describe(p);
    return h && h !== p.name ? h : "";
  };
  const full = (p) => width(p.name) + (hint(p) ? 3 + width(hint(p)) : 0), most = cols - 6;
  // As wide as the widest line it shows: a name without its hint when both don't fit.
  const tw = ui.touch ? most : Math.max(1, Math.min(most, Math.max(width(title), ...m.entries.map((p) => full(p) <= most ? full(p) : width(p.name))))), w = tw + 6;
  // A too-long label gives before the title's own ref does.
  const cut = fit(labelOf(key), Math.max(0, w - 6 - width(ref)));
  const head = cut ? `${cut} ${ref}` : fit(ref, w - 5);
  const lines = [{ text: dim(`╭ ${head} ${"─".repeat(Math.max(0, w - 5 - width(head)))}${m.top > 0 ? "↑" : "─"}╮`), entry: null }];
  for (let i = m.top; i < Math.min(m.entries.length, m.top + shown); i++) {
    const p = m.entries[i], on = i === m.sel, h = hint(p), fill = (s) => (on && ui.tone ? over(ui.tone.row, s) : s);
    if (per === 2) {
      const row = (text, w, lead) => lines.push({ text: `${dim("│")}${fill(`${lead}${text}${" ".repeat(Math.max(0, tw - w))} `)}${dim("│")}`, entry: i });
      const name = fit(p.name, tw), what = fit(h || "its own defaults", tw);
      row(on ? bold(name) : name, width(name), on ? accent(" ▸ ") : "   ");
      row(dim(what), width(what), on ? accent(" ▎ ") : "   ");
      continue;
    }
    const name = full(p) <= tw ? p.name : fit(p.name, tw);
    const text = (on ? bold(name) : name) + (full(p) <= tw && h ? dim(` · ${h}`) : "");
    const pad = " ".repeat(Math.max(0, tw - (full(p) <= tw ? full(p) : width(name))));
    lines.push({ text: `${dim("│")}${fill(`${on ? accent(" ▸ ") : "   "}${text}${pad} `)}${dim("│")}`, entry: i });
  }
  lines.push({ text: dim(`╰${"─".repeat(w - 3)}${m.top + shown < m.entries.length ? "↓" : "─"}╯`), entry: null });
  return { width: w, lines };
}

// The key hints while the menu is open: 38 cells, 28 for a narrower pane, and 19 for
// one narrower still, so a key that cancels stays in view. j/k and q are there for a
// phone's keyboard, which may have no arrows or esc (#28).
const MENU_KEYS = [" ↑↓/jk choose · ⏎ start · esc/q cancel", " ↑↓ · ⏎ start · esc/q cancel", " ⏎ start · q cancel"];

// Every button's key, by view (#37): the list ? shows, and what the form's and the
// prompt's key hints are made of. An entry's `keys` are single keys, and no key is
// in a view twice. `hint` is the entry's key hint; `model` says it's shown only on
// the form's Model field (true) or only off it (false), `custom` only while the
// button editor's field you are on has a value of your own saved, which is when Use
// default shows (#70), and `mcc` only while mcc is found, which is when + Import
// shows (#63).
const binding = (keys, does, more = {}) => ({ keys: keys ? keys.split(" ") : [], does, ...more });
const VIEW_KEYS = [
  binding("/", "Search the names: ⏎ keeps it, esc drops it"),
  binding("t T", "Tag: the next or the previous one"),
  binding("w", "Time: created in 24h, 7 days, 30 days or before"),
  binding("u", "Status: the next one"),
  binding("b", "Sort by date, name, tag or status"),
  binding("0", "Clear the search, the filters and the sort"),
  binding("f", "show or hide the buttons for these"),
  binding("s", "⚙ Settings"),
  binding("r", "↻ Refresh"),
  binding("o", "↗ open the repo"),
];
const KEYMAP = {
  main: [
    binding("a", "Resolve #N or Review #N"),
    binding("m", "Merge #N: it asks first"),
    binding("c", "Close #N: it asks first"),
    binding("y", "Confirm merge, Confirm close"),
    binding("p", "☑ Auto-pilot"),
    ...VIEW_KEYS,
    binding("1 2", "Pull requests, Issues"),
    binding("⇥ ← → h l", "the other list"),
    binding("↑ ↓ j k", "select a row"),
    binding("g G", "the first or last row"),
    binding("⏎", "open the selected row"),
    binding("?", "these keys"),
    binding("esc", "take a question back, else clear the search, the filters and the sort, else close the panel"),
    binding("q", "close the panel, or take a question back"),
  ],
  search: [
    binding("⏎", "Done: keep the search", { hint: "⏎ keep" }),
    binding("esc", "Drop the search", { hint: "esc drop" }),
  ],
  autopilot: [
    binding("⏎", "▶ Start"),
    binding("␣ x", "check or uncheck an issue"),
    binding("q esc", "✕ Cancel"),
    binding("p", "☑ Auto-pilot: leave it"),
    ...VIEW_KEYS,
    binding("1 2", "Pull requests, Issues"),
    binding("⇥ ← → h l", "the other list: leaves Auto-pilot"),
    binding("↑ ↓ j k", "select an issue"),
    binding("g G", "the first or last issue"),
    binding("?", "these keys"),
  ],
  menu: [
    binding("↑ ↓ j k", "choose a profile"),
    binding("⏎", "start the profile chosen"),
    binding("?", "these keys"),
    binding("q esc", "close the menu"),
  ],
  settings: [
    binding("1 2 3 4", "the Profiles, Buttons, Merging or Display tab"),
    binding("⇥ → l", "the next tab, from the last to the first"),
    binding("⇧⇥ ← h", "the previous tab"),
    binding("↑ ↓ j k", "select a row in the tab"),
    binding("n", "+ New"),
    binding("i", "+ Import a profile from mcc", { mcc: true }),
    binding("e ⏎", "Edit a profile, or a button's label and prompt, or Change the merge mode or a Display row"),
    binding("d", "Delete: it asks first"),
    binding("R", "Use for Resolve"),
    binding("V", "Use for Review"),
    binding("?", "these keys"),
    binding("q esc s", "✕ back to the lists"),
  ],
  import: [
    binding("↑ ↓ j k", "select an mcc profile"),
    binding("␣", "Mark or unmark it, to import several at once"),
    binding("a", "Mark every one not imported yet, or none"),
    binding("⏎", "Import the marked ones, or with none marked the selected one, with the model and thinking level of their settings"),
    binding("?", "these keys"),
    binding("q esc", "✕ back to Settings"),
  ],
  form: [
    binding("↑ ↓ ⇥", "the next or previous field", { hint: "↑↓ field" }),
    binding("← → ␣", "choose a harness, model or thinking level", { hint: "←→ choose" }),
    binding("", "type to edit", { hint: "type to edit", model: false }),
    binding("+", "add a model", { hint: "+ add", model: true }),
    binding("-", "remove a model you added", { hint: "- remove", model: true }),
    binding("⏎", "Save", { hint: "⏎ save" }),
    binding("^T", "Test: checks the agent can start, and saves nothing", { hint: "^T test" }),
    binding("esc", "Cancel, or ✕ Close", { hint: "esc back" }),
  ],
  prompt: [
    binding("↑ ↓ ⇥", "the label or the prompt", { hint: "↑↓ field" }),
    binding("", "type to edit", { hint: "type to edit" }),
    binding("⏎", "Save", { hint: "⏎ save" }),
    binding("^R", "Use default: for the field you are on", { hint: "^R default", custom: true }),
    binding("esc", "Cancel, or ✕ Close", { hint: "esc back" }),
  ],
};
// What ? is about, in the key list's title.
const HELP_TITLES = { main: "the lists", autopilot: "Auto-pilot", menu: "the profile menu", settings: "Settings", import: "Import from mcc" };

// The key list, over the whole pane like the profiles view: each key and what it
// presses, the words wrapped beside it, scrolled by ↑↓ when the pane is too short.
function helpLines(cols, rows) {
  ui.buttons = [];
  ui.rows = [];
  const h = ui.help, table = KEYMAP[h.mode].filter((e) => !e.mcc || ui.settings?.mcc);
  const close = cols >= 24 ? [{ text: " ✕ Close ", id: "tool:✕", action: () => closeHelp() }] : [], right = close.length ? 9 : 0;
  const title = fit(`Keys: ${HELP_TITLES[h.mode]}`, cols - 2 - right);
  const out = [` ${bold(title)}${" ".repeat(Math.max(0, cols - 1 - right - width(title)))}${toolCells(close, 0, cols)}`, rule("─".repeat(cols))];
  const kw = Math.min(Math.max(...table.map((e) => width(e.keys.join(" ")))), Math.max(1, Math.floor((cols - 4) / 3)));
  const body = [];
  for (const e of table) {
    wrap(e.does, Math.max(2, cols - kw - 4), Infinity).forEach((l, i) => {
      const k = i ? "" : fit(e.keys.join(" "), kw);
      body.push(`  ${accent(k)}${" ".repeat(kw - width(k))}  ${l}`);
    });
  }
  const scrolls = body.length > rows - out.length - 1;
  const by = (n) => () => { h.top += n; draw(); };
  const bar = ui.touch ? touchBar([...navCells(by(-3), by(3), scrolls ? "plain" : "off"), { label: "Close", state: "primary", id: "bar:close", action: () => closeHelp() }], cols) : null;
  const footer = bar ? bar.lines : hintLines([...(scrolls ? ["↑↓ scroll"] : []), "?/esc/q close"], cols);
  const height = Math.max(1, rows - out.length - footer.length);
  if (bar) barButtons(bar, out.length + height);
  h.top = Math.max(0, Math.min(h.top, body.length - height));
  for (let r = 0; r < height; r++) out.push(body[h.top + r] ?? "");
  out.push(...footer);
  return out;
}

// Auto-pilot's bar, in place of the key hints while the mode is on (#31): Start, with
// how many issues are checked, dimmed and doing nothing while there are none; Cancel;
// then the keys, ⏎ first: in the mode it starts rather than opens. Start comes first,
// so it stays whole however narrow the pane. The keys are the longest of these that
// fits after Cancel: 59 cells, 43, 38, then 15, 11 and 8, each key by the glyph of what
// it presses (⏎▶ starts, ␣☑ checks, q✕ cancels), so a default 36-column pane, with
// 12 to 15 cells left, still names a key that checks and one that cancels, and a phone
// whose keyboard may have no esc, and whose taps may not reach the rows, can use them
// (#28). Each ends with ? for the key list (#37): "? keys" while it fits, a bare ?
// where only the glyphs do. Returns { text, hits: [{ from, to, action }] }, each hit
// a whole button as drawn.
const AUTOPILOT_KEYS = [" ⏎ start · ␣/x check · ↑↓/jk select · esc/q cancel · ? keys", " ⏎ start · ␣ check · ↑↓ · q cancel · ? keys",
  " ⏎ start · ␣ check · q cancel · ? keys", " ⏎▶ · ␣☑ · q✕ ?", " ⏎▶ ␣☑ q✕ ?", " ␣☑ q✕ ?"];
function autopilotBar(cols, count) {
  const running = Boolean(ui.launching?.numbers);
  const start = { label: running ? "Starting…" : count ? `▶ Start ${count}` : "▶ Start", state: running ? "busy" : "primary", off: !running && !(count && !ui.acting), id: "start", action: () => startAutopilot() };
  const cancel = { label: "Cancel", id: "bar:cancel", action: () => { leaveAutopilot(); draw(); } };
  const wide = (cells) => cells.reduce((w, c) => w + around(c, ui.tall) + width(c.label), 0);
  const room = cols - 2, b = rowButtons(wide([cancel, start]) <= room ? [cancel, start] : [start], room, ui.tall), x = Math.max(0, cols - 1 - b.w);
  const keys = AUTOPILOT_KEYS.find((k) => width(k) <= x) ?? "", mid = ui.tall ? 1 : 0;
  return { lines: b.lines.map((l, i) => (i === mid ? dim(keys) + " ".repeat(Math.max(0, x - width(keys))) : " ".repeat(x)) + l), hits: b.hits.map((h) => ({ ...h, from: h.from + x, to: h.to + x })) };
}

// The header: the repo, whose name opens it, and GitHub's status at the right edge; its
// buttons, on GitHub's issues ☑ Auto-pilot, then ⚙ Settings, ↻ Refresh and ↗ GitHub; a rule; the switch, half
// the pane each; a rule. Without room for every label, ↗ gives its own, then its place (the
// name and o open the repo too), then Auto-pilot's is cut. In a pane too narrow for Settings
// and Refresh, or shorter than TOOLS_MIN_ROWS, bare icons sit on the repo's line instead.
const TOOLS_MIN_ROWS = 12;
function headerLines(cols, rows, autopilot) {
  const out = [], button = (row, from, w, id, action) => ui.buttons.push({ row, from, to: from + w, id, action });
  const wide = (list) => list.reduce((w, t) => w + width(t.text), 0);
  const pilot = autopilotOffered() ? [{ text: ` ☑ ${labelOf(AUTOPILOT.key)} `, id: "tool:☑", style: autopilot ? switchedOn : dim, action: () => toggleAutopilot() }] : [];
  // ↻ turns while a refresh runs. The line's last button ends at its last letter.
  const base = [{ text: " ⚙ Settings ", id: "tool:⚙", action: () => openSettings() }, { text: " ↻ Refresh", id: "tool:↻", mark: ui.loading ? yellow(spinner()) : null, action: () => refresh() }];
  const repo = ui.repo?.url ? [{ text: `  ↗ ${ui.forge?.name ?? "Open"}`, id: "tool:↗", action: () => openUrl(ui.repo.url) }] : [];
  const icon = (t) => ({ ...t, text: ` ${t.text.trim()[0]} ` }), room = cols - wide(base);
  const cut = pilot.map((t) => (room >= 8 ? { ...t, text: fit(t.text, room - 1) + " " } : icon(t)));
  const tools = [[...pilot, ...base, ...repo], [...pilot, ...base, ...repo.map((t) => ({ ...t, text: "  ↗" }))], [...pilot, ...base], [...cut, ...base], base].find((l) => wide(l) <= cols) ?? base;
  const row = rows >= TOOLS_MIN_ROWS && wide(tools) <= cols, right = row ? [] : [...pilot, ...base].map(icon), end = cols - (row ? 1 : wide(right));

  const status = ui.status && onGitHubCom() ? STATUS[ui.status.state] : null;
  const name = ui.repo?.name ?? ui.forge?.name ?? "Pull requests and issues";
  // GitHub's status (#86), named while the repo's whole name fits beside it; else its
  // mark alone.
  const named = status ? `${status.mark} ${status.word}` : "";
  const said = !status ? "" : named && 1 + width(name) + 1 + width(named) <= end ? named : end - 5 >= width(status.mark) ? status.mark : "";
  const title = fit(name, Math.max(1, end - 1 - (said ? width(said) + 1 : 0)));
  if (ui.repo?.url) button(0, 1, width(title), "tool:repo", () => openUrl(ui.repo.url));
  out.push(` ${ui.repo?.url ? link(ui.repo.url, bold(title)) : bold(title)}${" ".repeat(Math.max(0, end - 1 - width(title) - width(said)))}${said ? status.style(said) : ""}${toolCells(right, 0, cols)}`);
  if (row) out.push(toolCells(tools, 1, wide(tools)));
  ui.slack.add(out.length);
  out.push(rule("─".repeat(cols)));

  // Pull requests (or Merge requests) N and Issues N, … before the first answer, and ✗
  // for a list that couldn't be read; the short name where the long one doesn't fit.
  const failed = ui.error && !NOTHING_HERE.includes(ui.error), half = Math.floor(cols / 2);
  const count = (view) => ui.errors[view] || failed ? " ✗" : ui.fetched ? ` ${ui[view].length}` : ui.loading ? " …" : "";
  const long = ui.forge?.prs ?? "Pull requests", short = long === "Merge requests" ? "MRs" : "PRs";
  const prs = width(long + count("prs")) + 2 <= half ? long : short;
  // The tab you are on shows or hides the find buttons (#147), as f does.
  const tab = (view) => () => { const here = ui.view === view; pick(view); if (here) toggleFind(); };
  button(out.length, 0, half, "tab:prs", tab("prs"));
  button(out.length, half, cols - half, "tab:issues", tab("issues"));
  out.push(tabCell(prs + count("prs"), half, ui.view === "prs") + tabCell("Issues" + count("issues"), cols - half, ui.view === "issues"));
  ui.slack.add(out.length);
  out.push(rule("─".repeat(cols)));
  return out;
}

// What the list is searched, filtered and sorted by, in words, each part whole: how many rows
// that leaves, then what is on, over at most `most` lines, +N standing for what didn't fit.
function queryLines(items, cols, most, autopilot) {
  const view = ui.view, { text, tag, time, status, sort } = ui.query[view];
  // Auto-pilot's Start sends the issues checked, seen or not: how many aren't is said.
  const hidden = autopilot ? checkedNumbers().filter((n) => !items.some((i) => i.number === n)).length : 0;
  // A status filter that can't tell hides nothing, and isn't said to be on.
  const unknown = view === "issues" && status && !closers();
  const parts = [hidden && `${hidden} checked hidden`, !ui.typing && text.trim() && `"${fit(text.trim(), 10)}"`, tag !== null && (tag === NO_TAG ? "no tag" : fit(tag, 12)),
    time, status && (unknown ? "status unknown" : fit(status, 13)), sort && SORTS[sort]].filter(Boolean).map((p) => `· ${p}`);
  const lines = [` ${items.length} of ${ui[view].length}`];
  while (parts.length) {
    const last = lines.length - 1, whole = `${lines[last]} ${parts[0]}`, more = lines.length < most;
    // On the last line, a part goes in only while +N for the ones after it still would.
    const after = more || parts.length === 1 ? "" : ` +${parts.length - 1}`;
    if (width(whole + after) <= cols) lines[last] = whole;
    else if (more) lines.push(` ${fit(parts[0], cols - 5)}`);
    else { lines[last] += ` +${parts.length}`; break; }
    parts.shift();
  }
  return lines;
}

// Under the header, only while they are of use (#147): the find buttons, the search field,
// and what is searched, filtered and sorted by. `from` is the frame's row they start on. In
// a short pane the list keeps LIST_MIN lines: the words give their second and third line,
// then the buttons and the rules their place, whose keys still work.
const FIND = [["/", "Search", () => openSearch()], ["t", "Tag", () => stepTag(1)], ["w", "Time", () => stepTime()],
  ["u", "Status", () => stepStatus()], ["b", "Sort", () => stepSort()], ["0", "Clear", () => clearQuery()]];
const FIND_MIN_COLS = 28, LIST_MIN = 3;
function findLines(items, cols, rows, from, footRows, autopilot) {
  const out = [], field = ui.typing ? 1 : 0, asks = field || querying(ui.view);
  const line = (text, id, action) => { ui.buttons.push({ row: from + out.length, from: 0, to: cols, id, action }); out.push(text); };
  let room = rows - from - footRows - LIST_MIN - field;
  const says = asks && (!field || room > 0) ? 1 : 0, each = ui.touch ? 2 : 1, tall = FIND.length / 3 * each + 1;
  room -= says;
  ui.findDrawn = ui.find && cols >= FIND_MIN_COLS && rows >= TOOLS_MIN_ROWS && room >= tall + (asks ? 1 : 0);
  if (ui.findDrawn) {
    room -= tall;
    const w = Math.floor(cols / 3);
    for (let i = 0; i < FIND.length; i += 3) {
      const cells = FIND.slice(i, i + 3).map(([key, name, action], k) => {
        const id = `find:${key}`, text = ` ${key} ${name}`, pad = " ".repeat(w - width(text));
        for (let r = 0; r < each; r++) ui.buttons.push({ row: from + out.length + r, from: k * w, to: k === 2 ? cols : (k + 1) * w, id, action });
        return isPressed(id) ? pressed(text + pad) : ` ${accent(key)} ${name}${pad}`;
      });
      out.push(cells.join(""), ...(ui.touch ? [""] : []));
    }
    ui.slack.add(from + out.length);
    out.push(rule("─".repeat(cols)));
  }
  if (field) {
    const { text } = ui.query[ui.view];
    line(` ${accent("/")} ${tail(text, cols - 4)}${invert(" ")}${text ? "" : dim(fit("part of a name", cols - 4))}`, "find:field", () => openSearch());
  }
  if (says) {
    const words = queryLines(items, cols, ui.tall ? Math.max(1, Math.min(3, room)) : 1, autopilot);
    for (const l of words) line(l.replaceAll("·", dim("·")), "find:state", () => showFind(true));
    room -= words.length - 1;
  }
  if (asks && room > 0) {
    ui.slack.add(from + out.length);
    out.push(rule("─".repeat(cols)));
  }
  return out;
}

// From this many lines on, the buttons are three lines tall.
const TALL_ROWS = 18;
function draw() {
  const cols = process.stdout.columns || 60, rows = process.stdout.rows || 24;
  const touch = ui.touch = wantsTouch(cols, rows);
  ui.tall = rows >= TALL_ROWS;
  // Auto-pilot's bar gives its place to the search field's keys while that is open.
  const piloting = () => autopilotOn() && !ui.menu && !ui.typing;
  const footRows = piloting() ? (ui.tall ? BAR_ROWS : 1) : touch ? FOOT_ROWS : 1;
  ui.slack = new Set();
  // The key list (#37) covers whichever view it was opened from.
  if (ui.help) return paint(helpLines(cols, rows), rows);
  if (ui.settings) return paint(settingsLines(cols, rows), rows);
  const out = [];
  ui.buttons = [];
  const autopilot = autopilotOn();

  const view = ui.view, items = shown(view), chosen = items[ui.sel[view]], action = actionFor(view, chosen);
  out.push(...headerLines(cols, rows, autopilot));
  out.push(...findLines(items, cols, rows, out.length, footRows, autopilot));

  // The list, scrolled so the selected row is in full view, above any notice.
  // A question is on its own row, under the button that asks it, not down here.
  const onRow = ui.confirm && ui.notice === ui.confirm.notice && (ui.confirm.kind === "close" ? "issues" : "prs") === view && items.some((x) => x.number === ui.confirm.number);
  const notice = ui.notice && !onRow ? noticeLines(ui.notice, cols, rows - out.length - footRows - 1) : [];
  const listTop = out.length, height = Math.max(1, rows - listTop - footRows - notice.length);
  // Nothing here to read is no failed read: another try would say the same.
  const unread = ui.errors[view] || (NOTHING_HERE.includes(ui.error) ? null : ui.error);
  // While something runs, a menu is open or a press asks, no other button takes a
  // press, and each says so.
  const blocked = Boolean(acting() || ui.menu || ui.confirm);
  const here = (doing, number) => doing != null && doing.root === ui.root && doing.number === number;
  const starting = (number) => ui.launching?.view === view && here(ui.launching, number);
  // What the list is filtered or sorted by, each row shows (#147).
  const { tag, time, status, sort } = ui.query[view], byAge = time || sort === "newest" || sort === "oldest";
  const byTag = tag !== null || sort === "tag", closing = view === "issues" && (status || sort === "status") ? closers() : null;
  const lines = [], owner = [], hits = [], talls = [], seps = new Set();
  let asked = null;
  let selStart = 0, selEnd = 0;
  items.forEach((x, i) => {
    if (i) { seps.add(lines.length); lines.push(rule("─".repeat(cols))); owner.push(-1); }
    if (i === ui.sel[view]) selStart = lines.length;
    // In Auto-pilot mode an issue row is its checkbox: no Resolve or Close button (#31).
    const check = autopilot && isNumber(x.number) ? ui.autopilot.checked.has(x.number) : null;
    const on = i === ui.sel[view], running = isNumber(x.number) && (starting(x.number) || here(view === "prs" ? ui.merging : ui.closing, x.number));
    const more = { running, tall: ui.tall, aged: byAge ? "createdAt" : "updatedAt", ...(autopilot ? {} : rowCells(view, x, i, blocked)) };
    const closer = closing?.get(x.number);
    let row = view === "prs" ? prRow(x, on, cols, { ...more, tags: byTag ? x.labels : [] })
      : issueRow(x, on, cols, { ...more, check, pr: closing && (closer ? `PR ${closer.ref}` : NO_PR) });
    if (row.buttons) {
      const { line, count, hits: found } = row.buttons, at = lines.length + line;
      for (let k = 0; k < count; k++) talls[at + k] = found;
      // The profile menu opens under the row's last line of buttons.
      hits[at + count - 1] = { from: (found.find((h) => h.id?.startsWith("act:")) ?? found[0]).from, index: i };
      if (more.asks) asked = [lines.length, lines.length + row.length];
    }
    if (on && ui.tone) row = row.map((l) => over(ui.tone.row, l + " ".repeat(Math.max(0, cols - width(bare(l))))));
    for (const l of row) { lines.push(l); owner.push(i); }
    if (i === ui.sel[view]) selEnd = lines.length;
  });
  const total = ui[view].length;
  if (total && !items.length) {
    // What brings rows back. In the search field 0 is text, and leaving it takes off only the search.
    const back = !ui.typing ? (touch ? "Tap Clear to see all" : "0 clears the search and filters")
      : ui.query[view].text.trim() ? (touch ? "Tap Drop to clear the search" : "esc drops the search") : touch ? "Tap Done, then Clear" : "⏎, then 0 clears the filters";
    lines.push(` ${dim("○")} ${dim(fit(`No ${view === "prs" ? ui.forge?.pr ?? "pull request" : "issue"} matches`, cols - 4))}`,
      ...wrap(back, cols - 4, 2).map((l) => "   " + dim(l)));
    while (owner.length < lines.length) owner.push(-1);
  } else if (!total) {
    const msg = ui.error || ui.errors[view] || (ui.loading && !ui.fetched ? "Loading…" : view === "prs" ? `No open ${ui.forge?.pr ?? "pull request"}s` : "No open issues");
    const failed = ui.error || ui.errors[view];
    for (const l of failed ? marked(red("✗"), wrap(msg, cols - 4, height)) : marked(ui.loading ? yellow(spinner()) : dim("○"), wrap(msg, cols - 4, height).map(dim))) { lines.push(l); owner.push(-1); }
    if (unread && !ui.loading && lines.length + 2 <= height) { lines.push("", ...wrap(touch ? "Tap Refresh to try again" : "Press r to try again", cols - 4, 1).map((l) => "   " + dim(l))); owner.push(-1, -1); }
  }
  if (total >= LIMIT) {
    const said = querying(view) ? `Only the ${LIMIT} most recent are searched` : `Showing the ${LIMIT} most recent`;
    lines.push("", ...wrap(said, cols - 2, 2).map((l) => " " + dim(l)));
    while (owner.length < lines.length) owner.push(-1);
  }
  if (ui.follow) {
    if (selStart < ui.top[view]) ui.top[view] = selStart;
    if (selEnd > ui.top[view] + height) ui.top[view] = Math.min(selStart, selEnd - height);
    ui.follow = false;
  }
  if (ui.reveal && asked) {
    if (asked[0] < ui.top[view]) ui.top[view] = asked[0];
    if (asked[1] > ui.top[view] + height) ui.top[view] = Math.min(asked[0], asked[1] - height);
  }
  ui.reveal = false;
  // The touch layout's profile menu gets the room under its row, whose title stays in view.
  if (touch && ui.menu && !ui.menu.autopilot && ui.menu.view === view && ui.menu.anchor !== "keys") {
    ui.top[view] = selStart;
    while (lines.length < selStart + height) { lines.push(""); owner.push(-1); }
  }
  ui.top[view] = Math.max(0, Math.min(ui.top[view], lines.length - height));
  ui.rows = [];
  for (let r = 0; r < height; r++) {
    out.push(lines[ui.top[view] + r] ?? "");
    ui.rows[listTop + r] = owner[ui.top[view] + r] ?? -1;
    // The line under a row's buttons counts as them.
    if (r && seps.has(ui.top[view] + r)) ui.slack.add(listTop + r);
    for (const h of talls[ui.top[view] + r] ?? []) ui.buttons.push({ row: listTop + r, ...h });
  }

  // The profile menu, over the list: under the button pressed, or above it when
  // there's more room there; for a, at the bottom, right above the notice and the key
  // hints (#28). Only its profiles take a click while it's open.
  if (ui.menu) {
    // Auto-pilot's menu (#31) is about the checked issues, not a row: it stays while the mode does.
    const m = ui.menu, index = m.autopilot ? -1 : shown(m.view).findIndex((x) => x.number === m.number);
    if (m.autopilot ? !autopilot : m.view !== view || index < 0) { ui.menu = null; return gone(m); }
    // Under the row's button where it's drawn. When it's out of view, as in a pane
    // too short for the whole row, under the header at its right edge (#13).
    let y = 0, x = cols;
    for (let r = 0; r < height; r++) {
      const hit = hits[ui.top[view] + r];
      if (hit?.index === index) { y = listTop + r; x = hit.from; break; }
    }
    const n = m.entries.length, limit = listTop + height;
    // With no room left under a tall row, over the list from its top.
    if (touch && limit - y - 1 < 5) y = 0;
    const below = limit - y - 1, above = y - 1;
    // From the keys, it ends on the list's last line, above the hints: a phone shows the
    // bottom of the pane, near the cursor, so a menu under a button high up is out of
    // view there. Its room is all of the list's, and the switch's above it if need be.
    const bottom = m.anchor === "keys";
    const down = !bottom && (touch || y === 0 || below >= n + 2 || (above < n + 2 && below >= above));
    const space = (bottom ? limit - 1 : down ? below : above) - 2, per = touch && n * 2 <= space ? 2 : 1;
    const fits = Math.max(1, Math.min(n, Math.floor(space / per)));
    m.top = Math.max(0, Math.min(m.top, m.sel, n - fits), m.sel - fits + 1);
    const box = menuLines(m, cols, fits, per), left = touch ? 0 : Math.max(0, Math.min(x, cols - box.width));
    const first = bottom ? limit - box.lines.length : down ? y + 1 : y - box.lines.length;
    ui.buttons = [];
    ui.slack.clear();
    box.lines.forEach((l, k) => {
      const row = first + k;
      // Never over the header, the notice or the key hints, however short the pane.
      if (row < 1 || row >= limit) return;
      out[row] = " ".repeat(left) + l.text;
      if (l.entry !== null) ui.buttons.push({ row, from: left, to: left + box.width, action: () => startChoice(l.entry) });
    });
  }
  ui.noticeRows = notice.map((_, i) => out.length + i);
  out.push(...notice);

  // The touch layout's foot, in place of the key hints.
  if (touch) {
    const bar = piloting() ? touchBar(pilotCells(items), cols) : touchFoot(footCells(items), cols);
    barButtons(bar, out.length);
    out.push(...bar.lines);
    return paint(out, rows);
  }

  // The menu's hints, shorter when the pane is too narrow for them, so a cancel key
  // stays in view. Otherwise a and what it acts on come first, so they survive a narrow
  // pane's cut: a resolve #12, a review #34 (#28). In Auto-pilot mode, its Start bar
  // takes their place, the list keeping its lines (#31); p names the mode on the
  // issues it is offered on. ? keys, for the key list (#37), comes as late as it can
  // and still be in view: after ⇥ switch, else after ⏎ open, else right after a's
  // hint, or first. m merge #N or c close #N, for the selected row's Merge or Close,
  // comes after ⇥ switch.
  const menuKeys = MENU_KEYS.find((k) => width(k) <= cols) ?? MENU_KEYS.at(-1);
  if (ui.typing) {
    out.push(dim(fit(` ${KEYMAP.search.map((e) => e.hint).join(" · ")}`, cols)));
    return paint(out, rows);
  }
  if (piloting()) {
    // Start's count is of the checked issues it would send: none while the issues
    // can't be fetched, though what is checked is kept for the next fetch.
    const bar = autopilotBar(cols, checkedNumbers().length);
    if (out.length < rows) barButtons(bar, out.length);
    out.push(...bar.lines);
    return paint(out, rows);
  }
  const pilot = action && autopilotOffered() ? "p auto-pilot · " : "";
  const lead = action ? `a ${action.key} #${action.number} · ` : "";
  const press = view === "prs" ? mergeFor(chosen) : closeFor(chosen);
  const pressKey = press ? `${view === "prs" ? "m merge" : "c close"} ${press.ref} · ` : "";
  const rest = `s profiles · r refresh · o repo · q close`;
  // With a search, filter or sort on, the key that clears them is named with it (#147).
  const help = querying(view) ? "? keys · 0 clear" : "? keys";
  const tiers = [` ${lead}↑↓ select · ⏎ open · ${pilot}⇥ switch · ${help} · ${pressKey}${rest}`,
    ` ${lead}↑↓ select · ⏎ open · ${help} · ${pilot}⇥ switch · ${pressKey}${rest}`,
    ` ${lead}${help} · ↑↓ select · ⏎ open · ${pilot}⇥ switch · ${pressKey}${rest}`];
  const keys = ui.menu ? menuKeys : tiers.find((t) => width(t.slice(0, t.indexOf(help) + help.length)) <= cols) ?? tiers.at(-1);
  out.push(dim(fit(keys, cols)));
  paint(out, rows);
}

// The buttons of `item`, the list's row `i`, and the question one of them asks: { cells, asks }. What to do
// next has the frame: Merge once the pull request is ready, else Review;
// on an issue, Resolve. While its Merge or Close asks, the row has the two answers
// instead, Confirm where the button pressed was, with a gap between them.
function rowCells(view, item, i, blocked) {
  const isPr = view === "prs", a = actionFor(view, item), second = isPr ? mergeFor(item) : closeFor(item);
  const verb = isPr ? "merge" : "close", name = isPr ? "Merge" : "Close", doing = isPr ? "Merging" : "Closing";
  const run = () => (isPr ? pressMerge : pressClose)(second.number), about = second && { [verb]: second.number };
  if (second?.armed) {
    return { asks: ui.notice && ui.notice === ui.confirm.notice ? ui.notice.text : null, cells: [{ label: "Cancel", id: "cancel", action: () => cancelMerge() }, null,
      { label: [`Confirm ${verb} ${second.ref}`, `Confirm ${verb}`, "Confirm"], state: "primary", id: `${verb}:${second.number}`, about, action: run }] };
  }
  const state = isPr ? readiness(item).state : null, cells = [];
  if (a) {
    const l = ui.launching, running = l?.view === view && l.root === ui.root && l.number === a.number;
    cells.push({ label: running ? [`Starting #${a.number}…`, "Starting…"] : a.label, id: `act:${a.number}`, state: running ? "busy" : state === "ready" ? "plain" : "primary", off: blocked && !running,
      action: () => { ui.sel[view] = i; draw(); return act(view, i, "row"); } });
  }
  if (second) {
    const running = second.merging || second.closing;
    const b = { label: running ? [`${doing} ${second.ref}…`, `${doing}…`] : name, id: `${verb}:${second.number}`, about, off: blocked && !running, action: run,
      state: running ? "busy" : state === "ready" || (isPr && !a) ? "primary" : "plain" };
    if (isPr) cells.push(b); else cells.unshift(b);
  }
  return { cells, asks: null };
}

// Auto-pilot's bar in the touch layout: Start and Cancel are about every issue checked,
// and a tap on an issue checks it. With every row filtered out there is none to move
// through: Clear has the place of ▲ and ▼, no wider than its word, so that Start keeps
// its count at 28 columns (#147).
function pilotCells(items) {
  const count = checkedNumbers().length, running = Boolean(ui.launching?.numbers), state = acting() ? "off" : "plain";
  const none = !items.length && querying(ui.view);
  return [...(none ? [{ label: "Clear", w: NAV_W + 2, id: "find:0", action: () => clearQuery() }] : navCells(() => move(-1), () => move(1))),
    { label: "Cancel", id: "bar:cancel", state, action: () => { leaveAutopilot(); draw(); } },
    { label: running ? "Starting…" : count ? `▶ Start ${count}` : "▶ Start", state: running ? "busy" : count && !acting() ? "primary" : "off", id: "start", action: () => startAutopilot() }];
}

// The foot: moving through the rows, or through the profile menu while it's open, with
// a way out of it; and with nothing listed, another try. While the search field is open, its
// two ways out; and with every row filtered out, the way back to them (#147).
function footCells(items) {
  if (ui.menu) {
    const m = ui.menu, go = (by) => () => { m.sel = Math.max(0, Math.min(m.entries.length - 1, m.sel + by)); draw(); };
    return [{ label: "▲", id: "bar:up", action: go(-1) }, { label: "▼", id: "bar:down", action: go(1) }, { label: "Cancel", id: "bar:cancel", action: () => closeMenu() }];
  }
  if (ui.typing) return [{ label: "Done", id: "bar:done", action: () => closeSearch() }, { label: "Drop", id: "bar:drop", action: () => dropSearch() }];
  if (!items.length) return [{ label: "Refresh", id: "tool:↻", state: ui.loading ? "off" : "plain", action: () => refresh() },
    ...(querying(ui.view) ? [{ label: "Clear", id: "find:0", action: () => clearQuery() }] : [])];
  return [{ label: "▲", id: "bar:up", action: () => move(-1) }, { label: "▼", id: "bar:down", action: () => move(1) }];
}

// Put the lines on screen: in the terminal, or through the Rex block, when they changed.
function paint(out, rows) {
  if (inBlock) {
    const lines = out.slice(0, rows).map(spans), text = JSON.stringify(lines);
    if (text !== painted) { painted = text; tell({ lines }); }
    return;
  }
  let frame = `${ESC}?2026h`;
  out.slice(0, rows).forEach((l, i) => { frame += `${ESC}${i + 1};1H${l}${ESC}0m${ESC}K`; });
  process.stdout.write(frame + `${ESC}J${ESC}?2026l`);
}

// ── Profiles ────────────────────────────────────────────────────────────────
// s or the header's ⚙: the agent profiles, which one Resolve and Review start, and
// a form to add or change one; under them, the prompt each action sends. The store
// is read when the view opens, and written only while the file still holds what
// was read.

// `word` is how the profiles module names the field in its reasons ("Model: …").
// A field with `max` is text; one without is a choice. Args (#48) is the profile's
// own launch arguments as one line, its words split on spaces.
const FIELDS = [
  { key: "name", label: "Name", word: "Name", max: 40 },
  { key: "id", label: "Id", word: "Id", max: 32, hint: "a-z 0-9 -" },
  { key: "harness", label: "Harness", word: "Harness" },
  { key: "model", label: "Model", word: "Model" },
  { key: "thinking", label: "Thinking", word: "Thinking" },
  { key: "args", label: "Args", word: "Args", max: 400, hint: "none" },
];
const MODEL_FIELD = FIELDS.findIndex((f) => f.key === "model");
// How long a model you add can be, as the profiles module's MODEL rule allows.
const MODEL_MAX = 128;
// The form's label column: "▌ ", the widest label, a space.
const LABEL_W = Math.max(...FIELDS.map((f) => f.label.length)), VALUE_AT = LABEL_W + 3;
// A choice in `max` cells: its name is cut before the closing ›.
const choiceText = (name, max) => width(`‹ ${name} ›`) <= max ? `‹ ${name} ›` : `‹ ${fit(name, max - 4)} ›`;
// The models: the harness default, the harness's built-in and added ones, then
// a model in neither list that the form or the profile holds, so it shows and is
// kept as it is.
const choices = (form, key, store = ui.settings.store) => {
  if (key === "harness") return P.HARNESSES;
  if (key === "thinking") return ["", ...P.THINKING[form.harness]];
  const list = ["", ...P.modelChoices(store, form.harness)];
  for (const m of [form.model, form.saved]) if (m && !list.includes(m)) list.push(m);
  return list;
};
// What OpenCode does with a thinking level, in the profiles module's words.
const OPENCODE_NOTE = P.buildLaunch({ id: "x", name: "x", harness: "opencode", thinking: "high" }, "x").warnings[0];
const entries = () => [P.DEFAULT_PROFILE, ...ui.settings.store.profiles];
// An imported profile's mcc profile comes first, in place of the harness it implies,
// so a narrow pane still shows which account it starts (#63).
const describe = (p) => [p.mccProfile ? `mcc profile ${p.mccProfile}` : P.HARNESS_NAMES[p.harness], p.model, p.thinking && `thinking ${p.thinking}`].filter(Boolean).join(" · ");
// An action's (or Auto-pilot's) name in Settings: its button's label, yours or its own.
const actionName = (a, store = ui.settings.store) => P.buttonLabel(store, a);
// What an action, or Auto-pilot (#31), sends with no custom prompt, as Claude Code takes it.
const DEFAULT_PROMPTS = {
  ...Object.fromEntries(Object.values(ACTIONS).map((a) => [a.key, `/${a.skill} ${P.PROMPT_TOKEN}`])),
  autopilot: `/${AUTOPILOT.skill} --issues ${P.PROMPT_LIST_TOKEN}`,
};
// A prompt's reasons start with its field's name ("Resolve prompt: …"), a label's
// with its own ("Resolve label: …").
const PROMPT_FIELDS = [
  ...P.PROMPT_KEYS.map((a) => ({ key: "prompt", word: P.PROMPT_LABELS[a] })),
  ...P.LABEL_KEYS.map((a) => ({ key: "label", word: P.LABEL_FIELDS[a] })),
];
// A button's row is named by its action (resolve); the merge mode's (#39) is MERGE_ROW.
const MERGE_ROW = "merge";
// Display's rows, named as PREFS names them: a title, and each value in plain words.
const DISPLAY = {
  touch: { title: "Touch layout", says: { auto: "While a phone is attached", on: "Always", off: "Never" } },
  motion: { title: "Motion", says: { on: "Spinners and pressed buttons move", off: "Nothing moves" } },
};
// Settings' tabs (#67), each one area's rows, as promptSel names them: null for the
// profiles, which st.sel picks between. `short` is the name kept in a narrow pane.
// The tab showing is the selected row's, so a save that selects a row, or a profile,
// shows its tab without being told. Each button's label and prompt are one row on
// Buttons (#70).
const TABS = [
  { name: "Profiles", short: "Profiles", rows: [null] },
  { name: "Buttons", short: "Buttons", rows: P.PROMPT_KEYS },
  { name: "Merging", short: "Merge", rows: [MERGE_ROW] },
  { name: "Display", short: "View", rows: Object.keys(DISPLAY) },
];
const tabOf = (promptSel) => TABS.findIndex((t) => t.rows.includes(promptSel));

// `promptSel` is the row selected in a tab other than Profiles: a button's, or
// MERGE_ROW, the merge mode's (#39); null on Profiles. `prompt` is the button being
// edited (#70): { action, field, label, prompt }, `field` 0 on its label, 1 on its prompt.
// `scroll` is how far the wheel moved the form or the prompt from where it shows.
// `mcc` is the mcc binary, found once as Settings opens, or null: + Import shows
// only with it (#63). `picker` is the import's list of mcc profiles while it shows,
// `marked` the names of those to import together.
function openSettings() {
  readPrefs();
  ui.settings = { mode: "list", sel: 0, promptSel: null, form: null, prompt: null, picker: null, field: 0, scroll: 0, error: null, fieldErrors: {}, info: null, mcc: findMcc(), ...readStore() };
  draw();
}

function closeSettings() {
  ui.settings = null;
  draw();
}

// The selected profile, with the selection kept inside the list: a delete, or the
// file read again, can leave it past the end.
function selectedEntry(st) {
  st.sel = Math.max(0, Math.min(st.sel, entries().length - 1));
  return entries()[st.sel];
}

// ✕ and Esc: from the form back to the list, from the list back to the rows.
function settingsBack() {
  const st = ui.settings;
  if (st.mode === "list") return closeSettings();
  Object.assign(st, { mode: "list", form: null, prompt: null, picker: null, scroll: 0, error: null, fieldErrors: {} });
  draw();
}

// Writes the store through a temporary file, and only when the file still holds
// what was read: a change made meanwhile, in the app say, isn't overwritten.
function saveStore(next) {
  const st = ui.settings;
  if (st.readOnly) throw new Error(`Not saved: ${st.warnings[0] ?? "the profiles file is read only"}`);
  let now = null;
  try { now = fs.readFileSync(st.file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (now !== st.text) {
    Object.assign(st, readStore());
    selectedEntry(st);
    throw new Error("The profiles changed elsewhere and were read again: make your change again");
  }
  const text = P.serializeStore(next);
  fs.mkdirSync(path.dirname(st.file), { recursive: true });
  const tmp = `${st.file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, st.file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  Object.assign(st, { store: next, text });
  keepLabels(next);
}

// A reason from the profiles module, split by field: in the form, each field's
// own shows under that field, and only the rest in the status lines.
function splitErrors(message, inForm) {
  const fieldErrors = {}, rest = [];
  for (const part of inForm ? message.split("; ") : [message]) {
    const f = [...FIELDS, ...PROMPT_FIELDS].find((x) => part.startsWith(`${x.word}:`));
    if (f) fieldErrors[f.key] = fieldErrors[f.key] ? `${fieldErrors[f.key]}; ${part}` : part;
    else rest.push(part);
  }
  return { fieldErrors, error: rest.length ? rest.join("; ") : null };
}

// Runs a change to the store, then shows what happened. `kept` are the fields'
// reasons that stay either way.
function change(fn, info, kept = {}) {
  const st = ui.settings;
  // Back to where the form or the prompt shows what you type, and why it failed.
  try { fn(); Object.assign(st, { error: null, fieldErrors: { ...kept }, info, scroll: 0 }); }
  catch (e) {
    const why = splitErrors(e.message, st.mode === "edit" || st.mode === "prompt");
    Object.assign(st, { info: null, scroll: 0, error: why.error, fieldErrors: { ...kept, ...why.fieldErrors } });
  }
  selectedEntry(st);
  draw();
}

function editProfile(p) {
  const st = ui.settings;
  // `saved` is the profile's model when its harness doesn't offer it, so it stays
  // a choice; `adding` is the model being typed after +. An imported profile's mcc
  // profile (#63) has no field: it is kept as it is, until the harness changes.
  const saved = p?.model && !P.modelChoices(st.store, p.harness).includes(p.model) ? p.model : "";
  st.form = { prev: p?.id ?? null, name: p?.name ?? "", id: p?.id ?? "", harness: p?.harness ?? "mcc", mccProfile: p?.mccProfile ?? "", model: p?.model ?? "", thinking: p?.thinking ?? "", args: (p?.args ?? []).join(" "), saved, adding: null };
  Object.assign(st, { mode: "edit", field: 0, scroll: 0, error: null, fieldErrors: {}, info: null });
  draw();
}

function saveForm() {
  const st = ui.settings, f = st.form;
  // A model still being typed after + is added first, as enter would; the profile
  // is saved only once it is, so a click on Save doesn't drop it.
  if (f.adding !== null) {
    addModel();
    if (f.adding !== null) return;
  }
  // Args are split on spaces; with none, the profile has none and starts as before.
  const args = f.args.split(/\s+/).filter(Boolean);
  const profile = { id: f.id, name: f.name.trim(), harness: f.harness, mccProfile: f.mccProfile, model: f.model, thinking: f.thinking, ...(args.length ? { args } : {}) };
  change(() => {
    saveStore(P.upsertProfile(st.store, profile, f.prev));
    Object.assign(st, { mode: "list", form: null, promptSel: null });
    st.sel = Math.max(0, entries().findIndex((p) => p.id === profile.id));
  }, `Saved ${profile.name}`);
}

// How long Test (#43) waits for each command it runs.
const TEST_MS = 15000;
// The fields Test checks: the name and id don't change what starts. An imported
// profile's mcc profile does: it is the account mcc starts (#63).
const TESTED = ["harness", "mccProfile", "model", "thinking"];

// Shows what Test found for `profile`, and keeps it on the form with that profile,
// so it can be taken back when those fields change.
function testSays(st, profile, said) {
  Object.assign(st, { info: null, error: null }, said);
  st.form.tested = { ...profile, said: said.info ?? said.error };
}

// A shown Test result is about the harness, model and thinking it tested: once the
// form holds others, it goes. Any other message stays.
function dropStaleTest(st) {
  const form = st.form, was = form?.tested;
  if (!was || TESTED.every((k) => form[k] === was[k])) return;
  if (st.info === was.said) st.info = null;
  if (st.error === was.said) st.error = null;
  form.tested = null;
}

// The form's Test (#43), ^T or its button: checks that the profile as the form
// holds it can start, with the commands P.buildCheck names (none of them given a
// prompt, so no agent works on anything), and says what it found in the status
// lines. It saves nothing and adds no model: the form stays as it is. The result
// is dropped if the form closed or its harness, model or thinking changed meanwhile.
async function testForm() {
  const st = ui.settings, form = st?.form;
  if (!form || st.mode !== "edit" || form.testing) return;
  if (form.adding !== null) {
    Object.assign(st, { info: null, error: "Add the model first (enter), or take it back (esc), then test" });
    return draw();
  }
  const profile = Object.fromEntries(TESTED.map((k) => [k, form[k]]));
  const shown = P.HARNESS_NAMES[profile.harness] ?? profile.harness;
  let check;
  try { check = P.buildCheck(profile); } catch (e) {
    const why = splitErrors(e.message, true);
    st.fieldErrors = { ...st.fieldErrors, ...why.fieldErrors };
    testSays(st, profile, { error: `Test failed: ${why.error ?? "see the reason under the field"}` });
    return draw();
  }
  // The fields it checks can start, so the reasons under them are gone.
  for (const k of TESTED) delete st.fieldErrors[k];
  const bin = check.bin === "mcc" ? findMcc() : which(check.bin);
  if (!bin) {
    testSays(st, profile, { error: `Test failed: ${check.bin} isn't on your PATH. Install ${shown}, or choose another harness` });
    return draw();
  }
  // What the status lines say while it runs.
  form.testing = `Testing ${shown}…`;
  Object.assign(st, { info: null, error: null });
  draw();
  const said = (r) => oneLine(r.stderr) || oneLine(r.stdout);
  // An imported profile's account is its own mcc profile, not the repo's (#63).
  const account = profile.mccProfile ? `the mcc profile ${profile.mccProfile}` : null;
  const cwd = ui.root || os.homedir();
  let version = "", failed = null;
  for (const step of check.steps) {
    const command = [check.bin, ...step.args].join(" ");
    const r = await run(bin, step.args, { cwd, timeout: TEST_MS }).catch((e) =>
      ({ code: -1, stdout: "", stderr: e.killed || e.signal ? `no answer in ${TEST_MS / 1000}s` : e.message }));
    if (r.code !== 0) { failed = `\`${command}\` failed: ${said(r) || `exit ${r.code}`}`; break; }
    if (step.kind === "version") version = fit(oneLine(r.stdout) || oneLine(r.stderr), 80);
    if (step.kind === "account" && !P.parseMccEnv(r.stdout, os.homedir())) {
      failed = `\`${command}\` didn't name ${account ? `the Claude Code folder of ${account}` : "the Claude Code account mcc would use in this repo"}`;
      break;
    }
    if (step.kind === "models" && !P.listsModel(profile.harness, r.stdout, profile.model)) {
      failed = `${shown} doesn't list the model ${profile.model}: \`${command}\` lists the ones it can start`;
      break;
    }
  }
  form.testing = false;
  if (ui.settings !== st || st.form !== form) return;
  if (TESTED.every((k) => form[k] === profile[k])) {
    const found = [`${check.bin} runs${version ? ` (${version})` : ""}`];
    if (profile.harness === "mcc") found.push(account ? `mcc finds ${account}` : "mcc finds the Claude Code account for this repo");
    if (check.modelChecked) found.push(`it lists the model ${profile.model}`);
    // Test doesn't run the profile's own launch arguments (#48): the agent reads them as it starts.
    const later = [profile.model && !check.modelChecked && "model", profile.thinking && "thinking level", form.args.trim() && "args"].filter(Boolean);
    const named = later.length > 1 ? `${later.slice(0, -1).join(", ")} and ${later.at(-1)}` : later[0];
    const unchecked = later.length ? ` Its ${named} ${later.length > 1 || named === "args" ? "are" : "is"} checked only when it starts.` : "";
    if (failed) testSays(st, profile, { error: `Test failed: ${failed}` });
    else testSays(st, profile, { info: `Test passed: ${found.join(", and ")}. Nothing was saved.${unchecked}` });
  }
  draw();
}

// Test from its key or its button: what it didn't expect is said, never thrown.
function pressTest() {
  const st = ui.settings, form = st?.form;
  testForm().catch((e) => {
    if (form) form.testing = false;
    if (ui.settings !== st || st.form !== form) return;
    Object.assign(st, { info: null, error: `Test failed: ${e.message}` });
    draw();
  });
}

// A change to the models offered, from the form: its reason shows under Model, and
// the other fields keep theirs.
function changeModels(fn, info) {
  const kept = { ...ui.settings.fieldErrors };
  delete kept.model;
  change(fn, info, kept);
}

// + on Model, then enter: the model typed is added to the harness's, saved, and
// chosen. It stays open, with the reason, when it can't be.
function addModel() {
  const st = ui.settings, f = st.form, name = f.adding.trim();
  changeModels(() => {
    saveStore(P.addCustomModel(st.store, f.harness, name));
    Object.assign(f, { model: name, adding: null });
  }, `Added ${name} to ${P.HARNESS_NAMES[f.harness]}'s models`);
}

// - on Model: the chosen model, if you added it, is no longer offered; the field
// goes back to the harness default.
function removeModel() {
  const st = ui.settings, f = st.form, name = f.model;
  changeModels(() => {
    saveStore(P.removeCustomModel(st.store, f.harness, name));
    f.model = "";
  }, `Removed ${name} from ${P.HARNESS_NAMES[f.harness]}'s models`);
}

// A button row's Edit, e or enter (#70): its label and its prompt, together, each as
// saved; empty shows the button's own name, or sends the default. It opens on the
// prompt, which Edit opened on before the label shared its editor.
function editButton(action) {
  const st = ui.settings;
  const prompt = { action, field: 1, label: P.resolveLabel(st.store, action) ?? "", prompt: P.resolvePrompt(st.store, action) ?? "" };
  Object.assign(st, { mode: "prompt", promptSel: action, prompt, scroll: 0, error: null, fieldErrors: {}, info: null });
  draw();
}

// What the editor's field `i` edits: its key in st.prompt and in fieldErrors, how
// long it can be, its heading, what it is with nothing typed, and its setter and
// reader in the profiles module.
const editTarget = (pr, i = pr.field) => i === 0
  ? { key: "label", max: P.LABEL_MAX, title: "Label", empty: P.DEFAULT_LABELS[pr.action], set: P.setLabel, saved: P.resolveLabel }
  : { key: "prompt", max: P.PROMPT_MAX, title: "Prompt", empty: DEFAULT_PROMPTS[pr.action], set: P.setPrompt, saved: P.resolvePrompt };

// The field's Use default, or ctrl-r (#37): shown, and done, only while the field
// you are on has a value of your own saved. It empties that field only, and saves
// what the other one holds with it.
const hasCustom = (st) => editTarget(st.prompt).saved(st.store, st.prompt.action) !== null;
function useDefault() {
  const pr = ui.settings.prompt;
  pr[editTarget(pr).key] = "";
  saveButton();
}

// Save, or enter: each field changed from what is saved is checked, both against the
// store as read, so each reason shows under its own field and nothing is written
// while either is refused; then both go in one write. With nothing changed, back to
// the list, writing nothing.
function saveButton() {
  const st = ui.settings, pr = st.prompt, a = pr.action, name = P.DEFAULT_LABELS[a];
  const typed = { label: pr.label.trim(), prompt: pr.prompt.trim() };
  const changed = [0, 1].map((i) => editTarget(pr, i)).filter((f) => typed[f.key] !== (f.saved(st.store, a) ?? ""));
  if (!changed.length) {
    Object.assign(st, { mode: "list", prompt: null, error: null, fieldErrors: {}, info: null });
    return draw();
  }
  // The action by the label it will have, as Settings names it once saved.
  const called = typed.label || name;
  const said = changed.map((f) => f.key === "label"
    ? (typed.label ? `The ${name} button now reads ${typed.label}` : `The ${name} button reads ${name} again`)
    : (typed.prompt ? `${called} now sends: ${typed.prompt}` : `${called} now sends the default: ${DEFAULT_PROMPTS[a]}`));
  change(() => {
    const why = [];
    for (const f of changed) { try { f.set(st.store, a, typed[f.key]); } catch (e) { why.push(e.message); } }
    if (why.length) throw new Error(why.join("; "));
    saveStore(changed.reduce((store, f) => f.set(store, a, typed[f.key]), st.store));
    Object.assign(st, { mode: "list", prompt: null });
  }, said.join("; "));
}

// The selected profile's actions, from a key or its buttons.
function assignTo(action) {
  const st = ui.settings, p = selectedEntry(st);
  change(() => saveStore(P.assignProfile(st.store, action, p.id)), `${actionName(action)} now starts ${p.name}`);
}

// The merge mode row's Change, e or enter (#39): the other mode, saved at once in
// STATE's merge file. A file that can't be written says why, and the row keeps
// showing the mode the file still holds.
function toggleMergeMode() {
  const st = ui.settings, next = mergeMode() === "keep" ? "delete" : "keep";
  Object.assign(st, { promptSel: MERGE_ROW, mode: "list" });
  change(() => saveMergeMode(next), next === "keep" ? "Merging a pull request now keeps its branch" : "Merging a pull request now deletes its branch");
}

// A Display row's Change, e or enter: its next value, saved at once in STATE.
function changeDisplay(name) {
  const st = ui.settings, values = PREFS[name], next = values[(values.indexOf(ui.prefs[name]) + 1) % values.length];
  Object.assign(st, { promptSel: name, mode: "list" });
  change(() => savePref(name, next), `${DISPLAY[name].title}: ${DISPLAY[name].says[next].toLowerCase()}`);
  if (name === "touch") pollPhone();
}

// What e, enter and the bar's button do on the row selected.
function pressSelected() {
  const { promptSel } = ui.settings;
  if (promptSel === null) return editSelected();
  if (promptSel === MERGE_ROW) return toggleMergeMode();
  return DISPLAY[promptSel] ? changeDisplay(promptSel) : editButton(promptSel);
}

function editSelected() {
  const st = ui.settings, p = selectedEntry(st);
  if (p.id !== P.DEFAULT_PROFILE.id) return editProfile(p);
  st.error = "The default profile can't be changed: add your own with n";
  draw();
}

function askDelete() {
  const st = ui.settings, p = selectedEntry(st);
  if (p.id !== P.DEFAULT_PROFILE.id) Object.assign(st, { mode: "confirm", error: null, info: null });
  else st.error = "The default profile can't be deleted";
  draw();
}

function confirmDelete(yes) {
  const st = ui.settings, p = selectedEntry(st);
  st.mode = "list";
  if (yes && p.id !== P.DEFAULT_PROFILE.id) return change(() => saveStore(P.removeProfile(st.store, p.id)), `Deleted ${p.name}`);
  draw();
}

// ── Importing mcc profiles (#63) ────────────────────────────────────────────

// How long the import waits for each mcc command it runs: as long as Test does.
const MCC_MS = TEST_MS;
const mccFailed = (e) => ({ code: -1, stdout: "", stderr: e.killed || e.signal ? `no answer in ${MCC_MS / 1000}s` : e.message });

// + Import, or i: mcc's Claude Code profiles, listed by `mcc usage --json-v2`, to
// choose one from. It runs only now, not as Settings opens, and its answer is
// dropped if the picker closed meanwhile.
async function openImport() {
  const st = ui.settings, picker = { loading: true, list: [], sel: 0, marked: new Set(), importing: null };
  Object.assign(st, { mode: "import", picker, error: null, info: null });
  draw();
  const r = await run(st.mcc, ["usage", "--json-v2"], { timeout: MCC_MS }).catch(mccFailed);
  if (ui.settings !== st || st.picker !== picker) return;
  picker.loading = false;
  try {
    if (r.code !== 0) throw new Error(`\`mcc usage --json-v2\` failed: ${oneLine(r.stderr) || `exit ${r.code}`}`);
    picker.list = P.parseMccUsage(r.stdout);
    if (!picker.list.length) st.info = "mcc has no Claude Code profile to import";
  } catch (e) {
    st.error = `Can't list mcc's profiles: ${e.message}`;
  }
  draw();
}

// The profile here that starts mcc profile `name`, if one does.
const importedAs = (st, name) => st.store.profiles.find((p) => p.mccProfile === name) ?? null;

// The picker's Import, or enter: the marked mcc profiles, or with none marked the
// selected one, become profiles here that start them with `mcc run --profile`. Each
// one's model and thinking level are those of its settings.json, in the folder `mcc
// env <name>` names (never one made from the name: mcc keeps some elsewhere), as a
// plain `mcc run` of it reads them. One imported already isn't imported twice, and a
// read-only file isn't written.
async function importSelected() {
  const st = ui.settings, picker = st.picker, chosen = picker?.list[picker.sel];
  if (!chosen || picker.importing) return;
  // In the list's order, so what it says and the profile selected after don't
  // depend on the order they were marked in.
  const names = picker.marked.size ? picker.list.filter((m) => picker.marked.has(m.name)).map((m) => m.name) : [chosen.name];
  const have = importedAs(st, chosen.name);
  if (!picker.marked.size && have) {
    Object.assign(st, { error: `${chosen.name} is imported already, as ${have.name}: edit that profile instead`, info: null });
    return draw();
  }
  Object.assign(st, { error: null, info: null });
  // One at a time, so the progress says which; nothing is saved until all answered.
  const found = [], failed = [];
  for (const [i, name] of names.entries()) {
    picker.importing = `Importing ${name} from mcc…${names.length > 1 ? ` (${i + 1} of ${names.length})` : ""}`;
    draw();
    const r = await run(st.mcc, ["env", "-q", "--shell", "bash", name], { timeout: MCC_MS }).catch(mccFailed);
    picker.importing = null;
    if (ui.settings !== st || st.picker !== picker) return;
    const dir = r.code === 0 ? P.parseMccEnv(r.stdout, os.homedir()) : null;
    if (dir) found.push([name, dir]);
    else failed.push(`${name}: ${r.code === 0 ? "mcc env didn't name its Claude Code folder" : `mcc env failed: ${oneLine(r.stderr) || `exit ${r.code}`}`}`);
  }
  // Each against the store as it grows, so ids taken earlier in the batch aren't reused.
  let store = st.store;
  const made = [];
  for (const [name, dir] of found) {
    if (importedAs(st, name)) continue;
    try {
      const profile = P.importedProfile(name, json(path.join(dir, "settings.json")), store);
      store = P.upsertProfile(store, profile);
      made.push(profile);
    } catch (e) { failed.push(`${name}: ${e.message}`); }
  }
  const why = failed.length ? `Can't import ${failed.join("; ")}` : null;
  if (!made.length) {
    Object.assign(st, { error: why, info: null });
    return draw();
  }
  const info = made.length === 1 ? `Imported ${made[0].mccProfile} as ${made[0].name}: ${describe(made[0])}`
    : `Imported ${made.length} profiles from mcc: ${made.map((p) => p.mccProfile).join(", ")}`;
  // All in one write. With some failed, the picker stays, those still marked.
  let saved = false;
  change(() => {
    saveStore(store);
    saved = true;
    for (const p of made) picker.marked.delete(p.mccProfile);
    if (why) return;
    Object.assign(st, { mode: "list", picker: null, promptSel: null });
    st.sel = Math.max(0, entries().findIndex((p) => p.id === made[0].id));
  }, info);
  // change() clears the error; a refused save keeps its own reason instead.
  if (saved && why) {
    st.error = why;
    draw();
  }
}

// Space, or Mark: marks the selected mcc profile to import with the others marked,
// or unmarks it. One imported already can't be marked, as it can't be imported.
function toggleMark(st) {
  const picker = st.picker, m = picker.list[picker.sel];
  if (!m || picker.importing) return;
  const have = importedAs(st, m.name);
  if (have) return Object.assign(st, { error: `${m.name} is imported already, as ${have.name}: edit that profile instead`, info: null });
  if (!picker.marked.delete(m.name)) picker.marked.add(m.name);
  Object.assign(st, { error: null, info: null });
}

// a: marks every mcc profile not imported yet, or none when they all are marked.
function markAll(st) {
  const picker = st.picker;
  if (picker.importing) return;
  const free = picker.list.filter((m) => !importedAs(st, m.name)).map((m) => m.name);
  picker.marked = new Set(free.every((n) => picker.marked.has(n)) ? [] : free);
  Object.assign(st, { error: null, info: null });
}

// Keys in the picker: ↑↓ (or k and j) choose, space and a mark, enter imports, esc
// or q go back to the list, and ? lists these keys.
function importKey(st, k) {
  const picker = st.picker;
  if (k === "\x1b" || k === "q") return settingsBack();
  if (UP.includes(k) || k === "k") pickStep(picker, -1);
  else if (DOWN.includes(k) || k === "j") pickStep(picker, 1);
  else if (k === " ") toggleMark(st);
  else if (k === "a") markAll(st);
  else if (k === "\r" || k === "\n") return importSelected();
  else if (k === "?") return openHelp("import");
  else return;
  draw();
}

// ↑ and ↓ in the picker, and the wheel, stopping at either end.
const pickStep = (picker, by) => { picker.sel = Math.max(0, Math.min(picker.list.length - 1, picker.sel + by)); };

const UP = ["\x1b[A", "\x1bOA"], DOWN = ["\x1b[B", "\x1bOB"];

// Keys in the profile views. In the form, keys are text: q or j is typed, not a
// command, and Esc goes back to the list. Ctrl-C still closes the panel.
function settingsKey(m) {
  const st = ui.settings, k = m[0];
  if (m[1] != null) {
    const button = Number(m[1]);
    if (button === 0 && m[4] === "M") click(Number(m[2]) - 1, Number(m[3]) - 1);
    else if (button === 64 || button === 65) wheel(st, button === 64 ? -1 : 1);
    return;
  }
  // A key brings the form or the prompt back to where it shows what you type.
  st.scroll = 0;
  if (k === "\x03") return quit();
  // A tab's key takes a delete still asking back and opens that tab, as its click does (#67).
  if (st.mode === "confirm" && tabKey(st, k) < 0) return confirmDelete(k === "y" || k === "Y");
  if (st.mode === "import") return importKey(st, k);
  if (st.mode === "edit") return formKey(st, k);
  if (st.mode === "prompt") return promptKey(st, k);
  selectedEntry(st);
  if (k === "\x1b" || k === "q" || k === "s") return closeSettings();
  const at = P.PROMPT_KEYS.indexOf(st.promptSel), merge = st.promptSel === MERGE_ROW, to = tabKey(st, k);
  if (to >= 0) switchTab(st, to);
  else if (UP.includes(k) || k === "k") step(st, -1);
  else if (DOWN.includes(k) || k === "j") step(st, 1);
  else if (k === "n") return editProfile(null);
  else if (k === "i" && st.mcc) return openImport();
  else if (k === "e" || k === "\r" || k === "\n") return pressSelected();
  else if (merge && (k === "d" || k === "R" || k === "V")) {
    Object.assign(st, { error: "The merge mode isn't a profile: e or enter changes it", info: null });
  } else if (DISPLAY[st.promptSel] && (k === "d" || k === "R" || k === "V")) {
    Object.assign(st, { error: `${DISPLAY[st.promptSel].title} isn't a profile: e or enter changes it`, info: null });
  } else if (at >= 0 && (k === "d" || k === "R" || k === "V")) {
    Object.assign(st, { error: `The ${P.DEFAULT_LABELS[st.promptSel]} button isn't a profile: e or enter edits it`, info: null });
  } else if (k === "d") return askDelete();
  else if (k === "R" || k === "V") return assignTo(k === "R" ? "resolve" : "review");
  else if (k === "?") return openHelp("settings");
  else return;
  draw();
}

// ↑ and ↓ in the list, and the wheel, through the tab's rows only, stopping at
// either end: the next tab is a key or a click away (#67).
function step(st, by) {
  const rows = TABS[tabOf(st.promptSel)].rows;
  if (rows[0] === null) st.sel = Math.max(0, Math.min(entries().length - 1, st.sel + by));
  else st.promptSel = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(st.promptSel) + by))];
}

// The tab a key opens (#67), or -1: 1 to 4 open one, ⇥ → l the next and ⇧⇥ ← h the
// previous, past the last back to the first, as ⇥ goes round the lists. The arrows
// come as CSI or as SS3, which a terminal in application cursor mode sends.
function tabKey(st, k) {
  const at = tabOf(st.promptSel), n = TABS.length;
  if (/^\d$/.test(k) && k >= 1 && k <= n) return Number(k) - 1;
  if (k === "\t" || k === "\x1b[C" || k === "\x1bOC" || k === "l") return (at + 1) % n;
  if (k === "\x1b[Z" || k === "\x1b[D" || k === "\x1bOD" || k === "h") return (at + n - 1) % n;
  return -1;
}

// A tab's key or its click (#67): its first row, or on Profiles the profile selected
// before. Back in the list, as a row's click is: a delete still asking is taken back.
function switchTab(st, i) {
  Object.assign(st, { promptSel: TABS[i].rows[0], mode: "list", error: null });
}

// The wheel: in the list it moves the selection through the tab's rows, as it does
// in the import's list (#63); in the form and the prompt it scrolls, so
// their buttons can be reached in a short pane. A delete question waits for its key.
function wheel(st, by) {
  if (st.mode === "confirm") return;
  if (st.mode === "list") {
    selectedEntry(st);
    step(st, by);
  } else if (st.mode === "import") pickStep(st.picker, by);
  else st.scroll = (st.scroll || 0) + 3 * by;
  draw();
}

// Keys while a button is edited (#70): text, into the field you are on, as in the
// form; ↑↓ and ⇥ go to the other field, enter saves both, esc goes back, ctrl-r is
// Use default (#37) for the field you are on, and does nothing while it has no
// custom one. The arrows come as CSI or as SS3.
function promptKey(st, k) {
  const pr = st.prompt, field = editTarget(pr);
  if (k === "\x1b") return settingsBack();
  if (k === "\r" || k === "\n") return saveButton();
  if (k === "\x12") return hasCustom(st) ? useDefault() : undefined;
  if (UP.includes(k) || DOWN.includes(k) || k === "\t" || k === "\x1b[Z") {
    pr.field = 1 - pr.field;
    st.error = null;
    return draw();
  }
  const text = pr[field.key];
  if (k === "\x7f" || k === "\b") pr[field.key] = [...text].slice(0, -1).join("");
  else if (!k.startsWith("\x1b") && !/[\x00-\x1f\x7f-\x9f]/.test(k) && [...text].length < field.max) pr[field.key] += k;
  else return;
  delete st.fieldErrors[field.key];
  draw();
}

// Keys while a model is added: text; enter adds it, esc takes it back.
function addKey(st, k) {
  const form = st.form;
  if (k === "\x1b") { form.adding = null; delete st.fieldErrors.model; return draw(); }
  if (k === "\r" || k === "\n") return addModel();
  if (k === "\x7f" || k === "\b") form.adding = [...form.adding].slice(0, -1).join("");
  else if (!k.startsWith("\x1b") && !/[\x00-\x1f\x7f-\x9f]/.test(k) && form.adding.length < MODEL_MAX) form.adding += k;
  else return;
  delete st.fieldErrors.model;
  draw();
}

function formKey(st, k) {
  const form = st.form, field = FIELDS[st.field];
  // ctrl-t, as letters are typed into the fields: Test (#43).
  if (k === "\x14") return pressTest();
  if (form.adding !== null) return addKey(st, k);
  if (k === "\x1b") return settingsBack();
  if (k === "\r" || k === "\n") return saveForm();
  if (UP.includes(k) || DOWN.includes(k) || k === "\t" || k === "\x1b[Z") {
    const by = UP.includes(k) || k === "\x1b[Z" ? FIELDS.length - 1 : 1;
    Object.assign(st, { field: (st.field + by) % FIELDS.length, error: null });
    return draw();
  }
  if (field.key === "model" && (k === "+" || k === "-")) {
    if (k === "-") return removeModel();
    // A harness that takes no model takes none you add either.
    if (P.NO_MODEL.includes(form.harness)) {
      st.fieldErrors = { ...st.fieldErrors, model: `Model: ${P.HARNESS_NAMES[form.harness]} takes no model` };
    } else {
      form.adding = "";
      delete st.fieldErrors.model;
    }
    Object.assign(st, { error: null, info: null });
    return draw();
  }
  if (!field.max) {
    // A choice: ← and → (or space) step through what the harness takes.
    if (k !== "\x1b[C" && k !== "\x1b[D" && k !== " ") return;
    const list = choices(form, field.key), at = Math.max(0, list.indexOf(form[field.key]));
    // A model the old harness offers and the new one doesn't goes back to the
    // default; one in neither list is kept.
    const offered = field.key === "harness" && P.modelChoices(st.store, form.harness).includes(form.model);
    form[field.key] = list[(at + (k === "\x1b[D" ? list.length - 1 : 1)) % list.length];
    // Only mcc run starts an mcc profile: another harness leaves it behind (#63).
    if (form.harness !== "mcc") form.mccProfile = "";
    if (!choices(form, "thinking").includes(form.thinking)) form.thinking = "";
    if (offered && !P.modelChoices(st.store, form.harness).includes(form.model)) form.model = "";
    delete st.fieldErrors[field.key];
    dropStaleTest(st);
    return draw();
  }
  if (k === "\x7f" || k === "\b") form[field.key] = [...form[field.key]].slice(0, -1).join("");
  else if (!k.startsWith("\x1b") && !/[\x00-\x1f\x7f-\x9f]/.test(k) && [...form[field.key]].length < field.max) form[field.key] += k;
  else return;
  delete st.fieldErrors[field.key];
  draw();
}

// Buttons after `prefix` (`at` cells wide), at the right edge as a row's in the lists:
// `groups` of [label, action, state], the state one of STATES, plain when it isn't given,
// and a label's shorter text after the full one. All on one line when they fit, else a group
// to a line, with its shorter labels or onto more lines when it needs to. Returns
// [{ text, hits: [{ from, to, action }] }]. Three lines tall where one has a frame, and
// always in the touch layout, for a thumb.
function buttonLines(groups, cols, prefix, at) {
  const room = cols - at - 1, out = [];
  const cells = groups.map((g) => g.map(([label, action, state]) => ({ label, action, off: state === "off", state: state === "off" ? "plain" : state ?? "plain", id: `set:${[label].flat()[0]}` })));
  const wide = (g, step) => g.reduce((w, c) => { const l = [c.label].flat(); return w + around(c, ui.tall) + width(l[Math.min(step, l.length - 1)]); }, 0);
  const rows = [];
  if (wide(cells.flat(), 0) <= room) rows.push(cells.flat());
  else for (const g of cells) {
    if (wide(g, 1) <= room) { rows.push(g); continue; }
    let line = [];
    for (const c of g) {
      if (line.length && wide([...line, c], 0) > room) { rows.push(line); line = []; }
      line.push(c);
    }
    rows.push(line);
  }
  for (const g of rows) {
    if (!g.length) continue;
    const b = rowButtons(g, room, ui.tall && (ui.touch || g.some((c) => c.state === "primary"))), pad = " ".repeat(Math.max(0, room - b.w));
    const hits = b.hits.map((h) => ({ ...h, from: h.from + at + pad.length, to: h.to + at + pad.length }));
    for (const l of b.lines) out.push({ text: prefix + pad + l, hits });
  }
  return out;
}

// Key hints on one line, or more (up to three) when they don't fit, rather than
// cut off.
function hintLines(hints, cols) {
  const lines = [[]];
  for (const h of hints) {
    const line = lines[lines.length - 1];
    if (line.length && lines.length < 3 && width(` ${[...line, h].join(" · ")}`) > cols) lines.push([h]);
    else line.push(h);
  }
  return lines.map((l) => dim(fit(` ${l.join(" · ")}`, cols)));
}

// Settings' tabs (#67), each name with a cell either side and the room left shared
// out, while every name fits, then with the short names. Narrower, the tabs not
// showing keep only their number, the key that opens them, and the one showing
// takes the rest of the line. `row` is the strip's row in the pane, for its clicks.
function tabStrip(st, cols, row) {
  const at = tabOf(st.promptSel), n = TABS.length;
  const names = ["name", "short"].map((k) => TABS.map((t) => t[k])).find((l) => l.reduce((w, t) => w + width(t) + 2, 0) <= cols);
  let cells;
  if (names) {
    const extra = cols - names.reduce((w, t) => w + width(t) + 2, 0);
    cells = names.map((text, i) => ({ text, w: width(text) + 2 + Math.floor(extra / n) + (i < extra % n ? 1 : 0) }));
  } else {
    // A number takes 3 cells, fewer only in a pane too narrow for even that.
    const small = Math.min(3, Math.floor(cols / n));
    cells = TABS.map((t, i) => (i === at ? { text: t.name, w: cols - small * (n - 1) } : { text: String(i + 1), w: small }));
  }
  let x = 0;
  const line = cells.map(({ text, w }, i) => {
    ui.buttons.push({ row, from: x, to: x + w, action: () => { switchTab(st, i); draw(); } });
    x += w;
    return tabCell(text, w, i === at);
  }).join("");
  return [line, rule("─".repeat(cols))];
}

// The touch layout's bar in Settings: ▲ and ▼ through the rows or the fields, Save in
// the form and the editor, and the way back.
function settingsBar(st) {
  const back = (label) => ({ label, id: "bar:back", action: () => settingsBack() });
  const key = (k) => () => settingsKey([k]);
  const nav = navCells(key("\x1b[A"), key("\x1b[B"));
  if (st.mode === "edit" && st.form.adding !== null) return [{ label: "Cancel", id: "bar:back", action: key("\x1b") }, { label: "Add", state: "primary", id: "bar:go", action: key("\r") }];
  if (st.mode === "edit" || st.mode === "prompt") return [...nav, back("Cancel"), { label: "Save", state: "primary", id: "bar:go", action: key("\r") }];
  // What acts on a profile, or a row, is on it, as in the lists.
  return [...nav, back(st.mode === "confirm" ? "Keep" : "Back")];
}

// The profile views' lines; their own buttons replace the rows' and the header's.
function settingsLines(cols, rows) {
  const st = ui.settings, out = [];
  ui.rows = [];
  ui.buttons = [];
  const editing = st.mode === "edit" || st.mode === "prompt", picking = st.mode === "import";
  const tab = editing || picking ? null : tabOf(st.promptSel);
  // Header: the view's name, + New on the Profiles tab, after + Import while mcc is
  // found (#63), and ✕ Close (back) at the right edge. Without room for all of that, + Import
  // and + New get the line under it, or in a short pane + Import gives way, then Close's
  // word: i, in the key hints and ?, still imports. On their own line they show
  // on every tab, so the strip stays put. n and i work from every tab, and a profile saved shows on Profiles (#67).
  const title = st.mode === "edit" ? (st.form.prev ? `Edit profile ${st.form.prev}` : "New profile")
    : st.mode === "prompt" ? `${P.DEFAULT_LABELS[st.prompt.action]} button` : picking ? "Import from mcc" : "⚙ Settings";
  const wide = (list) => list.reduce((w, t) => w + width(t.text), 0);
  const imports = { text: " + Import ", id: "tool:+i", action: () => openImport() }, adds = { text: " + New ", id: "tool:+n", action: () => editProfile(null) };
  const close = { text: " ✕ Close ", id: "tool:✕", action: () => settingsBack() }, cross = { ...close, text: " ✕ " };
  const mine = tab === null ? [] : st.mcc ? [imports, adds] : [adds], fits = (list) => width(title) + 2 + wide(list) <= cols;
  const under = tab !== null && ui.tall && !fits([...mine, close]) && fits([close]) && wide(mine) <= cols;
  const tools = under ? [close] : [[...mine, close], [...mine, cross], [...mine.slice(-1), cross]].find(fits) ?? [cross];
  const shownTools = tab === 0 ? tools : tools.slice(-1), right = wide(shownTools), heading = fit(title, cols - right - 2);
  out.push(` ${bold(heading)}${" ".repeat(Math.max(0, cols - 1 - width(heading) - right))}${toolCells(shownTools, 0, cols)}`);
  if (under) out.push(toolCells(mine, 1, wide(mine)));
  ui.slack.add(out.length);
  out.push(rule("─".repeat(cols)));
  // The list's tabs under it (#67); the form, the prompt and the import show alone.
  if (tab !== null) { out.push(...tabStrip(st, cols, out.length)); ui.slack.add(out.length - 1); }

  // What to know or do, most pressing first: what a change did
  // or why it failed, then the store's warnings and the OpenCode note. The header,
  // the key hints and a line of the body come first; each message is whole while
  // the room left allows, and a status too long for it is cut there, ending in "…".
  // A warning that "Not saved: …" already shows isn't said again under it (#69).
  const notes = [];
  if (st.error) notes.push([red, st.error]);
  if (st.info) notes.push([green, st.info]);
  for (const w of st.warnings) if (st.error !== `Not saved: ${w}`) notes.push([yellow, w]);
  if (st.mode === "edit" && st.form.testing) notes.push([yellow, st.form.testing]);
  if (picking && st.picker.loading) notes.push([yellow, "Reading mcc's profiles…"]);
  if (picking && st.picker.importing) notes.push([yellow, st.picker.importing]);
  if (st.mode === "edit" && st.form.mccProfile) {
    notes.push([muted, `Starts the mcc profile ${st.form.mccProfile}, imported from mcc. Another harness leaves it behind.`]);
  }
  if (st.mode === "edit" && st.form.harness === "opencode" && st.form.thinking) notes.push([yellow, OPENCODE_NOTE]);
  // The form's and the prompt's key hints come from their KEYMAP tables (#37). + Import's
  // is "i mcc", short enough to keep "esc back" on the third line at 28 cells (#63).
  // The picker's "␣ mark" comes last, so the rest stay as they were. Tabs other than
  // Profiles name ⇥ in the room n, d and R/V leave (#67); Merging's one row needs no ↑↓.
  const touch = ui.touch, bar = touch ? touchBar(settingsBar(st), cols) : null;
  const footer = bar ? bar.lines : hintLines(st.mode === "edit" ? (st.form.adding !== null ? ["type the model", "⏎ add", "esc cancel"]
    : KEYMAP.form.filter((e) => e.model === undefined || e.model === (st.field === MODEL_FIELD)).map((e) => e.hint))
    : st.mode === "prompt" ? KEYMAP.prompt.filter((e) => !e.custom || hasCustom(st)).map((e) => e.hint)
    : st.mode === "confirm" ? ["y delete", "any other key keeps it"]
    : picking ? ["↑↓ select", "⏎ import", "? keys", "esc back", "␣ mark"]
      : tab === 0 ? ["↑↓ select", "? keys", "n new", ...(st.mcc ? ["i mcc"] : []), "e edit", "d delete", "R/V assign", "esc back"]
        : [...(TABS[tab].rows.length > 1 ? ["↑↓ select"] : []), "⇥ tab", "? keys", st.promptSel === MERGE_ROW || DISPLAY[st.promptSel] ? "e change" : "e edit", "esc back"], cols);
  const room = Math.max(0, rows - out.length - footer.length - 1);
  // Each behind its mark, as the lists' notices: the words keep the text's own color.
  const runs = [st.form?.testing, st.picker?.importing, st.picker?.loading && "Reading mcc's profiles…"];
  const markOf = (note) => note[0] === red ? MARKS.error() : note[0] === green ? MARKS.ok()
    : note[0] === muted ? " " : runs.includes(note[1]) ? MARKS.busy() : yellow("!");
  const said = notes.flatMap((note) => wrap(note[1], cols - 4, Infinity).map((l, i) => [note[0] === muted ? muted : (t) => t, l, i ? " " : markOf(note)]));
  if (said.length > room) {
    said.length = room;
    if (room) said[room - 1] = [said[room - 1][0], fit(said[room - 1][1] + "…", cols - 4), said[room - 1][2]];
  }
  const status = said.map(([tone, l, mark]) => ` ${mark} ${tone(l)}`);
  const height = Math.max(1, rows - out.length - status.length - footer.length);

  // Each line's click: the whole line's, and its buttons' first.
  const body = [], owner = [], hits = [];
  let selStart = 0, selEnd = 0;
  // What is selected has the lists' look: a background, or, until the colors are known, a bar.
  const barOf = (on) => (on && !ui.tone ? accent("▌") : " ");
  // Between two entries, as in the lists. On a phone it counts as the one above it.
  const divide = () => { if (body.length) { owner.push(touch ? owner.at(-1) : null); body.push(rule("─".repeat(cols))); } };
  const addButtons = (groups, prefix, at, own) => {
    for (const l of buttonLines(groups, cols, prefix, at)) { hits[body.length] = l.hits; body.push(l.text); owner.push(own); }
  };
  if (st.mode === "edit") {
    const valueW = cols - VALUE_AT;
    FIELDS.forEach((f, i) => {
      const on = i === st.field, value = st.form[f.key];
      // A click on another field leaves a model being added.
      // In the touch layout, a tap on the choice you are on steps it, back on its ‹.
      const pick = (x) => {
        if (touch && i === st.field && !f.max && st.form.adding === null) return formKey(st, x >= VALUE_AT - 1 && x <= VALUE_AT + 1 ? "\x1b[D" : "\x1b[C");
        if (i !== st.field) st.form.adding = null;
        Object.assign(st, { field: i, error: null });
        draw();
      };
      const bar = barOf(on);
      // An empty field shows its hint, the id's rule even while you type in it.
      let shown, below = null;
      const adding = f.key === "model" ? st.form.adding : null;
      if (adding) shown = fit(adding, valueW - 1) + invert(" ");
      else if (adding !== null) shown = invert(" ") + dim(fit("new model name", valueW - 1));
      // Typing and backspace act at the end, so a field being typed in shows its end.
      else if (f.max && value) shown = on ? tail(value, valueW - 1) + invert(" ") : fit(value, valueW - 1);
      else if (f.max && on) shown = invert(" ") + (f.key === "id" ? dim(fit(f.hint, valueW - 1)) : "");
      else if (f.max) shown = dim(fit(f.hint ?? "—", valueW));
      else {
        // A choice too wide for the value column goes on a line of its own.
        const name = f.key === "harness" ? P.HARNESS_NAMES[value] : value || "harness default";
        if (width(`‹ ${name} ›`) <= valueW) shown = `‹ ${name} ›`;
        else { shown = ""; below = `${bar}  ${choiceText(name, cols - 3)}`; }
      }
      if (on) selStart = body.length;
      body.push(`${bar} ${(on ? bold : muted)(f.label.padEnd(LABEL_W))} ${shown}`);
      owner.push(pick);
      if (below) { body.push(below); owner.push(pick); }
      // The field's own reason, whole, under it: the form scrolls.
      const why = st.fieldErrors[f.key];
      if (why) for (const l of wrap(why, cols - 4, Infinity)) { body.push("    " + red(l)); owner.push(pick); }
      if (on) selEnd = body.length;
      if (touch) { body.push(""); owner.push(pick); }
    });
    if (!touch) { body.push(""); owner.push(null); }
    const test = [st.form.testing ? "Testing…" : "Test", () => pressTest(), st.form.testing ? "busy" : "plain"];
    addButtons([touch ? [test] : [["Cancel", () => settingsBack()], test, ["Save", () => saveForm(), "primary"]]], "  ", 2, null);
  } else if (st.mode === "prompt") {
    // The button's two fields (#70), Label then Prompt, each under its name, as the
    // profile form's: the one you are on behind the bar, the cursor after its text.
    // The label is one line, its end in view while you type; the prompt is broken
    // into lines of the pane's width. Empty, each shows what the button reads or
    // sends instead. Each field's reason under it, a click on either goes to it;
    // then what to know about the one you are on, and the buttons.
    const pr = st.prompt, { action } = pr, field = editTarget(pr), valueW = cols - 3;
    [0, 1].forEach((i) => {
      const f = editTarget(pr, i), on = i === pr.field, text = pr[f.key], bar = barOf(on);
      const pick = () => { st.error = null; pr.field = i; draw(); };
      const lines = [""];
      if (!text) lines[0] = (on ? invert(" ") : "") + dim(fit(`default: ${f.empty}`, valueW - (on ? 1 : 0)));
      else if (f.key === "label") lines[0] = on ? tail(text, valueW - 1) + invert(" ") : fit(text, valueW);
      else {
        for (const ch of text) {
          if (width(lines[lines.length - 1] + ch) > valueW) lines.push("");
          lines[lines.length - 1] += ch;
        }
        if (on && width(lines[lines.length - 1]) < valueW) lines[lines.length - 1] += invert(" ");
        else if (on) lines.push(invert(" "));
      }
      if (i) { body.push(""); owner.push(null); }
      if (on) selStart = body.length;
      body.push(`${bar} ${(on ? bold : muted)(f.title)}`); owner.push(pick);
      for (const l of lines) { body.push(`${bar} ${l}`); owner.push(pick); }
      // Its reason under it: the focused field's whole while the pane has room for
      // it and the line you type on, cut there otherwise, ending in "…".
      const why = st.fieldErrors[f.key];
      if (why) for (const l of wrap(why, cols - 4, on ? Math.max(1, height - 1) : Infinity)) { body.push("    " + red(l)); owner.push(pick); }
      if (on) selEnd = body.length;
    });
    body.push(""); owner.push(null);
    const noun = Object.values(ACTIONS).find((a) => a.key === action)?.noun;
    const notes = field.key === "label" ? [
      action === AUTOPILOT.key
        ? `The text of the header's ☑ ${field.empty} button, and of its profile menu.`
        : `The text of each ${noun}'s ${field.empty} button, and of its profile menu.`,
      `Name it after what your prompt does. Its prompt and profile stay the same. At most ${P.LABEL_MAX} characters; empty shows ${field.empty}.`,
    ] : [
      action === AUTOPILOT.key
        ? `${P.PROMPT_LIST_TOKEN} becomes the checked issues' numbers, as 12,15; nothing else from them goes in. It starts the Resolve profile.`
        : `${P.PROMPT_TOKEN} becomes the ${noun}'s number; nothing else from it goes in.`,
      "Sent as written to every harness, instead of the IDD skill. Empty sends the default.",
    ];
    for (const note of notes) for (const l of wrap(note, cols - 4, Infinity)) { body.push("  " + dim(l)); owner.push(null); }
    body.push(""); owner.push(null);
    const reset = hasCustom(st) ? [["Use default", () => useDefault()]] : [];
    addButtons([touch ? reset : [["Cancel", () => settingsBack()], ...reset, ["Save", () => saveButton(), "primary"]]], "  ", 2, null);
  } else if (picking) {
    // mcc's Claude Code profiles (#63), each after its box, ☑ when marked and ✓
    // once imported, with its tags at the right edge: mcc's default, and imported
    // once a profile here starts it. The selected one has its Import and Mark
    // buttons on a line of their own, as a profile has its buttons.
    const picker = st.picker;
    const about = "Each becomes a profile here that starts it with mcc run --profile, with the model and thinking level of its own settings.";
    for (const l of wrap(about, cols - 4, Infinity)) { body.push("  " + dim(l)); owner.push(null); }
    picker.list.forEach((m, i) => {
      if (i) divide(); else { body.push(""); owner.push(null); }
      const on = i === picker.sel, bar = barOf(on), have = importedAs(st, m.name);
      const select = () => { picker.sel = i; Object.assign(st, { error: null }); draw(); };
      // The name says which profile it is: it keeps up to 10 cells, and the tags give
      // first. The box is Auto-pilot's.
      const marked = picker.marked.has(m.name), box = have ? accent("✓") : marked ? accent("☑") : "☐";
      const keep = Math.min(10, width(m.name));
      const tag = fit([m.isDefault && "default", have && "imported"].filter(Boolean).join(" · "), Math.max(0, cols - 7 - keep));
      const name = fit(m.name, Math.max(4, cols - width(tag) - 7));
      if (on) selStart = body.length;
      body.push(`${bar} ${box} ${on ? bold(name) : name}${" ".repeat(Math.max(1, cols - 5 - width(name) - width(tag)))}${have ? accent(tag) : dim(tag)}`);
      owner.push(select);
      if (on) {
        const n = picker.marked.size;
        const mark = () => { toggleMark(st); draw(); };
        const runs = picker.importing, go = [n ? `Import ${n}` : "Import", () => importSelected(), runs ? "off" : "primary"];
        addButtons([have ? [["Imported ✓", () => {}, "off"]] : [[marked ? "Unmark" : "Mark", mark, runs ? "off" : "plain"], go]], `${bar}   `, 4, select);
        selEnd = body.length;
      }
    });
  } else {
    // The tab's rows only (#67): the profiles, each button's label and the prompt it
    // sends (#70), or what a merge does. The strip above names the area.
    const using = (id) => P.ACTION_KEYS.filter((a) => (st.store.assign[a] ?? P.DEFAULT_PROFILE.id) === id);
    if (tab === 0) entries().forEach((q, i) => {
      divide();
      const on = i === st.sel && !st.promptSel, bar = barOf(on);
      const select = () => { Object.assign(st, { sel: i, promptSel: null, error: null, mode: "list" }); draw(); };
      // The name stays whole while it can: the Resolve and Review tags move down to
      // the second line when they would squeeze it, and a long id is cut. The id is
      // dim and the actions it runs in the accent, so who does what reads at a glance;
      // an id that only repeats the name isn't shown again.
      const idTag = q.id === P.DEFAULT_PROFILE.id ? "default" : q.id === q.name ? "" : q.id, tags = using(q.id).map((a) => actionName(a)).join(" · ");
      const keep = Math.max(1, Math.min(width(q.name), cols - 5 - Math.min(width(idTag), 7))), together = [idTag, tags].filter(Boolean).join(" · ");
      const down = tags && cols - 5 - width(together) < keep;
      const tag = fit(down ? idTag : together, Math.max(1, cols - 5 - keep)), below = down ? fit(tags, cols - 4) : "";
      const shownTag = tag.length > idTag.length && tag.startsWith(idTag) ? dim(idTag) + accent(tag.slice(idTag.length)) : dim(tag);
      const name = fit(q.name, Math.max(4, cols - width(tag) - 5));
      if (on) selStart = body.length;
      body.push(`${bar} ${on ? bold(name) : name}${" ".repeat(Math.max(1, cols - 3 - width(name) - width(tag)))}${shownTag}`);
      // A description that only repeats the name isn't shown again: with no tags to
      // move down either, the profile is then one line.
      const desc = describe(q) === q.name ? "" : describe(q);
      if (below || desc) {
        body.push(`${bar}   ${below ? accent(below) + (desc ? dim(fit(` · ${desc}`, cols - 4 - width(below))) : "") : dim(fit(desc, cols - 4))}`);
        owner.push(select, select);
      } else owner.push(select);
      // The selected profile's buttons, on a line of their own.
      if (on) {
        const fixed = q.id === P.DEFAULT_PROFILE.id, used = using(q.id);
        addButtons(st.mode === "confirm"
          ? [[["Keep", () => confirmDelete(false)], [["Confirm delete", "Delete"], () => confirmDelete(true), "primary"]]]
          : [
            P.ACTION_KEYS.map((a) => used.includes(a) ? [`${actionName(a)} ✓`, () => {}, "off"] : [[`Use for ${actionName(a)}`, `For ${actionName(a)}`], () => assignTo(a)]),
            fixed ? [] : [["Delete", () => askDelete()], ["Edit", () => editSelected(), "primary"]],
          ], `${bar}   `, 4, select);
        // The question is right under its answers, as in the lists.
        if (st.mode === "confirm") wrap(touch ? `Delete ${q.name}?` : `Delete ${q.name}? y deletes it, any other key keeps it`, cols - 7, Infinity).forEach((l, k) => { body.push(`${bar}   ${k ? " " : MARKS.ask()} ${l}`); owner.push(select); });
        selEnd = body.length;
      }
    });
    // A row of the other tabs: on Buttons each action's button, then Auto-pilot's
    // (#31); on Merging the merge mode (#39), in plain words. Its name, then its
    // `values`, a line each, wrapped. A line sets each apart from the one above. A
    // row's state ("default" dim, "custom" in the accent) sits at the right edge.
    // The selected row has its button (Edit, or Change) under them, or in a short pane,
    // which has no line to spare, at the end of its name's. A click on the row only
    // selects it.
    const settingRow = (key, title, values, state, button, press) => {
      divide();
      const on = st.promptSel === key && st.mode === "list", bar = barOf(on), b = on && !ui.tall ? `[${button}]` : "";
      const select = () => { Object.assign(st, { promptSel: key, error: null, mode: "list" }); draw(); };
      const end = cols - 1 - (b ? width(b) + 1 : 0), tag = state && width(title) + width(state[1]) + 3 <= end ? state : null, label = fit(title, end - 2);
      if (on) selStart = body.length;
      if (b) hits[body.length] = [{ from: end + 1, to: end + 1 + width(b), id: `set:${button}`, action: press }];
      const pad = " ".repeat(Math.max(0, end - 2 - width(label) - (tag ? width(tag[1]) : 0)));
      body.push(`${bar} ${on ? bold(label) : label}${tag || b ? pad : ""}${tag ? tag[0](tag[1]) : ""}${b ? " " + accent(b) : ""}`);
      owner.push(select);
      for (const value of values) { body.push(`${bar}   ${value}`); owner.push(select); }
      if (on && !b) addButtons([[[button, press, "primary"]]], `${bar}   `, 4, select);
      if (on) selEnd = body.length;
    };
    // Each button (#70), by the action's own name: under it the button as it reads,
    // Resolve or ☑ Auto-pilot, with your label or its name, then the prompt it
    // sends, your own or the default; custom while either is yours.
    if (tab === 1) for (const a of P.PROMPT_KEYS) {
      const label = P.resolveLabel(st.store, a), prompt = P.resolvePrompt(st.store, a), name = P.buttonLabel(st.store, a);
      const reads = fit(a === AUTOPILOT.key ? `☑ ${name}` : name, cols - 4);
      settingRow(a, P.DEFAULT_LABELS[a], [label ? reads : dim(reads), prompt ? fit(prompt, cols - 4) : dim(fit(DEFAULT_PROMPTS[a], cols - 4))],
        label || prompt ? [accent, "custom"] : [dim, "default"], "Edit", () => editButton(a));
    }
    if (tab === 2) settingRow(MERGE_ROW, "After a merge", [fit(MERGE_MODES[mergeMode()], cols - 5)], null, "Change", () => toggleMergeMode());
    if (tab === 3) for (const [name, { title, says }] of Object.entries(DISPLAY)) {
      const forced = name === "motion" && motionForced(), value = forced ? "Off: REX_GITHUB_MOTION says so" : says[ui.prefs[name]];
      const now = name === "touch" && ui.prefs.touch === "auto" ? [dim(fit(ui.phone ? "A phone is attached now" : "No phone is attached now", cols - 5))] : [];
      settingRow(name, title, [...wrap(value, cols - 5, 3), ...now], null, "Change", () => changeDisplay(name));
    }
  }
  if (ui.tone) for (let r = selStart; r < Math.min(selEnd, body.length); r++) body[r] = over(ui.tone.row, body[r] + " ".repeat(Math.max(0, cols - width(bare(body[r])))));
  // Keep the selected entry (or field) in view. The button editor keeps the end of
  // the field you are on in view: the line you type on, and its reason, and as much
  // above it as fits. The wheel scrolls the form and the editor from there.
  const most = Math.max(0, body.length - height);
  const shown = st.mode === "prompt" ? Math.max(0, selEnd - height) : Math.min(selStart, Math.max(0, Math.min(selEnd, body.length) - height));
  const top = editing ? Math.max(0, Math.min(most, shown + (st.scroll || 0))) : shown;
  if (editing) st.scroll = top - shown;
  for (let r = 0; r < height; r++) {
    out.push(body[top + r] ?? "");
    for (const h of hits[top + r] ?? []) ui.buttons.push({ row: out.length - 1, from: h.from, to: h.to, id: h.id, action: h.action });
    const action = owner[top + r];
    if (action) ui.buttons.push({ row: out.length - 1, from: 0, to: cols, action });
  }
  out.push(...status);
  if (bar) barButtons(bar, out.length);
  out.push(...footer);
  return out;
}

// ── Input ───────────────────────────────────────────────────────────────────

function pick(view) {
  ui.view = view;
  try { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(path.join(STATE, "view"), view); } catch {}
  ui.follow = true;
  draw();
}

function move(by) {
  const items = shown(ui.view);
  if (!items.length) return;
  ui.sel[ui.view] = Math.max(0, Math.min(items.length - 1, ui.sel[ui.view] + by));
  ui.follow = true;
  draw();
}

function click(x, y) {
  // The second click of a double click on Merge or Close can land beside Confirm, as the
  // list scrolls to show the question: it does nothing, and the question stays.
  if (ui.confirm && Date.now() - ui.confirm.at < MERGE_GAP) return;
  // What was clicked is read off the frame the click was on: taking a question back
  // draws a frame without its notice, whose rows can be other items (#13).
  // A blank line or a rule beside a button counts as that button, except while one
  // asks: only Confirm merge or Confirm close itself confirms.
  const at = (row) => ui.buttons.find((b) => b.row === row && x >= b.from && x < b.to);
  const button = at(y) ?? (!ui.confirm && ui.slack.has(y) ? at(y - 1) : undefined);
  const i = ui.rows[y];
  // The search field closes, its search kept, before anything takes the press (#147): it is
  // open only while the lists are in front, so no key or paste goes to one out of sight.
  if (ui.typing) closeSearch();
  // A click anywhere but on the Merge or Close button that asked takes the question back (#13, #27).
  if (ui.confirm && (ui.confirm.kind === "close" ? button?.close : button?.merge) !== ui.confirm.number) {
    cancelMerge();
    // The other rows' buttons were off meanwhile: this press only took the question back.
    if (/^(act|merge|close|open):/.test(button?.id ?? "")) return;
  }
  // On a phone a tap is the only way to put a notice away.
  // One on the notice itself leaves it: its link is there to be tapped.
  if (ui.touch && ui.noticeRows?.includes(y) && !button) return;
  const cleared = ui.touch && ui.notice && !ui.confirm && !ui.acting;
  if (cleared) ui.notice = null;
  if (button) {
    press(button.id);
    const done = button.action(x);
    if (ui.pressed || cleared) draw();
    return done;
  }
  // Anywhere but on one of its profiles, a click closes the menu, and nothing else.
  if (ui.menu) return closeMenu();
  if (ui.settings) return;
  if (i == null || i < 0) { if (ui.touch) draw(); return; }
  // In the touch layout the first tap selects a row, and the next opens it.
  const chosen = ui.sel[ui.view] === i;
  ui.sel[ui.view] = i;
  // In Auto-pilot mode a click on a row checks or unchecks it, and opens nothing (#31).
  if (autopilotOn()) return toggleCheck(i);
  if (ui.touch && !chosen) ui.follow = true;
  draw();
  if (!ui.touch || chosen) openUrl(shown(ui.view)[i]?.url);
}

// ? opens the key list of the view it's pressed in (#37): the lists, Auto-pilot, the
// profile menu or the profiles. ?, esc or q closes it, as does a click; ↑↓ (or k and
// j) and the wheel scroll it. It takes every other key, so none reaches the view
// under it. Ctrl-C still closes the panel.
function openHelp(mode) {
  ui.help = { mode, top: 0 };
  draw();
}

function closeHelp() {
  ui.help = null;
  draw();
}

function helpKey(m) {
  const k = m[0], h = ui.help;
  if (m[1] != null) {
    const button = Number(m[1]);
    // The touch layout's ▲ and ▼ scroll; a click anywhere else closes the list.
    const x = Number(m[2]) - 1, y = Number(m[3]) - 1;
    const on = button === 0 && m[4] === "M" && ui.buttons.find((b) => b.row === y && x >= b.from && x < b.to);
    if (on) { press(on.id); return on.action(); }
    if (button === 0 && m[4] === "M") return closeHelp();
    if (button !== 64 && button !== 65) return;
    h.top += button === 64 ? -3 : 3;
  } else if (k === "\x03") return quit();
  else if (k === "?" || k === "q" || k === "\x1b") return closeHelp();
  else if (UP.includes(k) || k === "k") h.top -= 1;
  else if (DOWN.includes(k) || k === "j") h.top += 1;
  else return;
  draw();
}

// While the panel runs: the alternate screen, no cursor, mouse reports (SGR), and
// bracketed paste, so that what's pasted comes as text and not as keys.
const MODES_ON = `${ESC}?1049h${ESC}?25l${ESC}?1000h${ESC}?1006h${ESC}?2004h`;
const MODES_OFF = `${ESC}?2004l${ESC}?1006l${ESC}?1000l${ESC}?25h${ESC}?1049l`;

function quit() {
  if (inBlock) return process.send({ quit: true }, () => process.exit(0));
  process.stdout.write(MODES_OFF);
  process.exit(0);
}

// Pasted text goes into the button editor's field you are on (#70), the form's text
// field or the model being added: its line breaks and tabs as spaces, since neither
// holds one, and with no control character; so does it into the search field (#147).
// Anywhere else, on the rows, in the list or the menu, it does nothing.
function pasteText(text) {
  const st = ui.settings;
  if (ui.pasteCR && text.startsWith("\n")) text = text.slice(1);
  if (text) ui.pasteCR = text.endsWith("\r");
  const typed = text.replace(/\r\n|[\r\n\t]/g, " ");
  if (text && ui.typing) return typeText(typed);
  if (!text || (st?.mode !== "prompt" && st?.mode !== "edit")) return;
  const adding = st.mode === "edit" && st.form.adding !== null;
  const field = st.mode === "prompt" ? editTarget(st.prompt) : adding ? { key: "model", max: MODEL_MAX } : FIELDS[st.field];
  if (!field.max) return;
  const box = st.mode === "prompt" ? st.prompt : st.form, key = adding ? "adding" : field.key;
  for (const c of typed) {
    if ([...box[key]].length >= field.max) break;
    if (!/[\x00-\x1f\x7f-\x9f]/.test(c)) box[key] += c;
  }
  delete st.fieldErrors[field.key];
  st.scroll = 0;
  draw();
}

// A row's Merge or Close button (mergeFor's or closeFor's), pressed from a key.
const pressRow = (button, run) => {
  if (!button) return null;
  press(`${(button.verb ?? "Merge").toLowerCase()}:${button.number}`);
  return run(button.number);
};

const KEYS = /\x1b\[<(\d+);(\d+);(\d+)([mM])|\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b|[\s\S]/g;
const PASTE_START = "\x1b[200~", PASTE_END = "\x1b[201~";
function onInput(data) {
  // A paste comes between PASTE_START and PASTE_END, often over several chunks, so
  // ui.pasting outlasts this one. Nothing in it is a key.
  let pasted = "";
  const str = takeColors(data.toString("utf8"));
  // Whether text follows key `m` in its chunk, not only esc, arrows or clicks.
  const textAfter = (m) => [...str.slice(m.index + m[0].length).matchAll(KEYS)].some((r) => !r[0].startsWith("\x1b"));
  for (const m of str.matchAll(KEYS)) {
    const k = m[0];
    if (k === PASTE_START) { Object.assign(ui, { pasting: true, pasteCR: false }); continue; }
    if (k === PASTE_END) { ui.pasting = false; pasteText(pasted); pasted = ""; continue; }
    if (ui.pasting) { if (!k.startsWith("\x1b")) pasted += k; continue; }
    // The key list takes every key and click while it's open, over any view (#37). A
    // click that closes it drops the rest of the chunk, so a double click's second
    // press doesn't reach the view under it.
    if (ui.help) { helpKey(m); if (!ui.help && m[1] != null) return; continue; }
    // The profile views take every key and click while they're open.
    if (ui.settings) {
      // A terminal without bracketed paste sends a paste as keys, all in one chunk:
      // once one saves the prompt or the form, or leaves it, a rest of the chunk that
      // holds text is dropped rather than run as commands in the view that follows.
      // A rest of only esc, arrows or clicks is no paste's, and still counts.
      // Leaving a model being added counts too.
      const mode = ui.settings.mode, typing = mode === "edit" || mode === "prompt";
      const adding = mode === "edit" && ui.settings.form.adding !== null;
      settingsKey(m);
      if (typing && (ui.settings?.mode !== mode || (adding && ui.settings.form?.adding === null)) && textAfter(m)) return;
      continue;
    }
    // So does the profile menu: esc and q close it, not the panel.
    if (ui.menu) { menuKey(m); continue; }
    if (m[1] != null) {
      const button = Number(m[1]), x = Number(m[2]) - 1, y = Number(m[3]) - 1;
      if (button === 64) { ui.top[ui.view] -= 3; draw(); }
      else if (button === 65) { ui.top[ui.view] += 3; draw(); }
      else if (button === 0 && m[4] === "M") click(x, y);
      continue;
    }
    // The search field takes every key (#147). Once one closes it, the rest of a paste sent
    // as keys is dropped, as above.
    if (ui.typing) {
      searchKey(k);
      if (!ui.typing && textAfter(m)) return;
      continue;
    }
    // While a Merge or Close press asks, y answers it, as Confirm merge or Confirm close
    // would (#37). The key that asked, m or c, pressed again changes nothing, so a key
    // held down or repeated never merges or closes; it leaves the question and its notice.
    if (ui.confirm && k === "y") { confirmByKey(); continue; }
    if (ui.confirm && k === (ui.confirm.kind === "close" ? "c" : "m")) continue;
    // Esc and q take it back rather than close the panel (#13, #27).
    if (ui.confirm && (k === "q" || (k === "\x1b" && data.length === 1))) { cancelMerge(); continue; }
    // In Auto-pilot mode they leave the mode first, nothing checked (#31).
    const autopilot = autopilotOn();
    if (autopilot && (k === "q" || (k === "\x1b" && data.length === 1))) { leaveAutopilot(); draw(); continue; }
    // Esc then puts the find buttons away and clears what the list is searched, filtered and
    // sorted by, and closes the panel only when there is none of that (#147).
    const esc = k === "\x1b" && data.length === 1, finding = (ui.find && ui.findDrawn) || querying(ui.view);
    if (k === "q" || k === "\x03" || (esc && !finding)) return quit();
    // Any key clears a notice, except the progress of a launch, merge or close still under way.
    if (ui.notice && !(ui.acting && ui.notice.tone === "info")) { ui.notice = null; draw(); }
    // And takes back a Merge or Close press that only asked (#13, #27).
    if (ui.confirm) cancelMerge();
    if (esc) { ui.find = false; clearQuery(); }
    else if (k === "\x1b[A" || k === "\x1bOA" || k === "k") move(-1);
    else if (k === "\x1b[B" || k === "\x1bOB" || k === "j") move(1);
    else if (k === "\x1b[5~") move(-5);
    else if (k === "\x1b[6~") move(5);
    else if (k === "g" || k === "\x1b[H" || k === "\x1bOH") move(-Infinity);
    else if (k === "G" || k === "\x1b[F" || k === "\x1bOF") move(Infinity);
    else if (k === "\t" || k === "\x1b[Z" || k === "\x1b[C" || k === "\x1b[D" || k === "h" || k === "l") pick(ui.view === "prs" ? "issues" : "prs");
    else if (k === "1") pick("prs");
    else if (k === "2") pick("issues");
    // Auto-pilot (#31): p turns the mode on or off; in it, space or x checks the
    // selected issue and enter is Start, which does nothing while none is checked.
    else if (k === "p") toggleAutopilot();
    else if (autopilot && (k === " " || k === "x")) toggleCheck(ui.sel.issues);
    else if (autopilot && (k === "\r" || k === "\n")) startAutopilot();
    else if (k === "\r" || k === "\n") openUrl(shown(ui.view)[ui.sel[ui.view]]?.url);
    else if (k === "o") { press("tool:↗"); openUrl(ui.repo?.url); if (ui.pressed) draw(); }
    else if (k === "a" && !autopilot) act(ui.view, ui.sel[ui.view], "keys");
    // m and c press the selected row's Merge or Close, which asks first (#37): only
    // where the row has that button, so c does nothing in Auto-pilot mode.
    else if (k === "m" && ui.view === "prs") pressRow(mergeFor(shown("prs")[ui.sel.prs]), pressMerge);
    else if (k === "c" && ui.view === "issues" && !autopilot) pressRow(closeFor(shown("issues")[ui.sel.issues]), pressClose);
    else if (k === "/") openSearch();
    else if (k === "t" || k === "T") stepTag(k === "t" ? 1 : -1);
    else if (k === "w") stepTime();
    else if (k === "u") stepStatus();
    else if (k === "b") stepSort();
    else if (k === "0") clearQuery();
    else if (k === "f") toggleFind();
    else if (k === "s") openSettings();
    else if (k === "r") { press("tool:↻"); refresh(); }
    else if (k === "?") openHelp(autopilot ? "autopilot" : "main");
  }
  if (ui.pasting) pasteText(pasted);
}

// One message from the Rex block, through block-helper.js. A paste, a click or a turn of the
// wheel is read as the terminal's report of it, whose cells count from 1 as Rex's do.
function onMessage(m) {
  if (m.type === "resize") { setSize(m); onResize(); }
  else if (m.type === "key") onInput(m.key);
  // Without its escapes, so that none of it can end the paste and be read as keys.
  else if (m.type === "paste") onInput(PASTE_START + m.text.replaceAll("\x1b", "") + PASTE_END);
  else if (m.type === "click") onInput(`${ESC}<0;${m.x};${m.y}M`);
  else if (m.type === "wheel") onInput(`${ESC}<${m.dy < 0 ? 64 : 65};${m.x};${m.y}M`);
  else if (m.type === "answer") answer(m);
  else if (m.type === "refresh") refresh();
}
// The block's size stands in for the terminal's: a pipe has none of its own.
function setSize({ columns, rows }) {
  process.stdout.columns = columns;
  process.stdout.rows = rows;
}

// ── Width ───────────────────────────────────────────────────────────────────
// Rex's app can even out a tab's splits when a pane is added or closed, which
// leaves the panel half the tab wide: it fits itself to its width when it opens and
// whenever the panes of its tab change. Its width is COLUMNS until you drag the
// border on its left: then it's the width you dragged it to, kept in STATE so it
// outlasts a restart of Rex. A resize of Rex's window saves no width.

// The first leaf in a layout node, depth first.
const firstLeaf = (node) => (node?.block_id ? node : node?.split ? firstLeaf(node.split.before) ?? firstLeaf(node.split.after) : null);

// The left/right split whose right part is `block` alone, as { ratio, width, mine,
// left, leftWidth }: the split's and the block's width as a share of the tab, and a
// block left of the border with its width. Rex moves that border given any block on
// each side of it.
function splitLeft(node, block) {
  const s = node?.split;
  if (!s) return null;
  if (s.direction === "horizontal" && s.after?.block_id === block) {
    const left = firstLeaf(s.before);
    return left ? { ratio: s.ratio, width: node.rect[2], mine: s.after.rect[2], left: left.block_id, leftWidth: left.rect[2] } : null;
  }
  return splitLeft(s.before, block) ?? splitLeft(s.after, block);
}

// The split ratio that gives the panel `want` columns in a split `width` of the tab
// wide. `columns` and `share` measure one pane: its columns and its width as a share
// of the tab. A wide pane measures best.
function ratioFor({ columns, share, width: total }, want) {
  if (!columns || !share || !total) return null;
  const perColumn = share / (columns + CHROME);
  const part = Math.min(MAX_SHARE, ((want + CHROME) * perColumn) / total);
  return Math.max(1 - MAX_SHARE, Math.min(0.99, 1 - part));
}

// A terminal block's columns as Rex's client sized it, or null.
async function columnsOf(block) {
  const size = (await rexApi("block.method", { block_id: block, method: "size", args: {} })).result;
  return size?.columns > 0 ? size.columns : null;
}

// A block's columns once they stop changing: the same three reads 100ms apart, or
// the last read after 2s. Rex's client sizes a new or moved pane after the layout.
async function settledColumns(block) {
  let last = await columnsOf(block), same = 1;
  for (let t = 0; t < 20 && same < 3; t++) {
    await sleep(100);
    const now = await columnsOf(block);
    same = now === last ? same + 1 : 1;
    last = now;
  }
  return last;
}

// The width the user last dragged the panel to, or COLUMNS.
function savedWidth() {
  try {
    const n = Number(fs.readFileSync(path.join(STATE, "width"), "utf8").trim());
    if (Number.isInteger(n) && n >= MIN_COLUMNS && n <= MAX_COLUMNS) return n;
  } catch {}
  return COLUMNS;
}

// Keep `columns` as the panel's width, on the machine panel.js runs on.
function saveWidth(columns) {
  if (!Number.isInteger(columns) || columns < MIN_COLUMNS || columns > MAX_COLUMNS) return;
  try { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(path.join(STATE, "width"), String(columns)); } catch {}
}

// Which panes the panel's tab holds: when that changes, the app evens out its splits.
const panesOf = (window) => blocksOf(window).map((b) => b.block_id).sort().join(" ");
// The border on the panel's left in its tab, as splitLeft finds it, or null.
const borderOf = (window) => {
  const layer = window?.layers?.find((l) => l.kind === "tiled" && l.layout);
  return (layer && splitLeft(layer.layout, SELF)) || null;
};
// What the panel last saw of its tab: its panes, and the ratio of the border on its
// left. A settle that finds the same panes but the border moved saw a drag.
let panes = null, border = null, fitting = false;
// A new set of panes seen once with the border unmoved, waiting for a second look.
let pending = null;

// The most columns the panel can have in its split: MAX_SHARE of it, measured by the
// panel's own columns and share. A drag past that saves this, the width a fit reaches.
const maxColumns = ({ columns, share, width: total }) =>
  columns && share && total ? Math.floor((MAX_SHARE * total * (columns + CHROME)) / share) - CHROME : null;

// On each look at the tab (locate, every POLL): a pane opened or closed that leaves
// the border on the panel's left where it was fires no resize, so no settle sees it.
// The new panes are kept once two looks in a row find them with the border unmoved;
// a border that moved, as when Rex evens out the splits just after, stays the
// settle's to fit. Without this, the next drag would be taken for a pane change.
function notePanes(window) {
  if (fitting || panes == null || border == null) return;
  const now = panesOf(window);
  const found = borderOf(window);
  if (now === panes || !found || Math.abs(found.ratio - border) >= 0.002) { pending = null; return; }
  if (pending === now) { panes = now; pending = null; }
  else pending = now;
}

// Fit the panel to its width by moving the border on its left. A panel that isn't
// the right part of a left/right split is left as it is.
async function fitWidth() {
  if (!SELF || fitting) return;
  fitting = true;
  const target = savedWidth();
  try {
    // Aim off by what the last move missed: the frame is a guess, and columns round.
    let aim = 0;
    for (let i = 0; i < 3; i++) {
      const window = windowOf((await rexApi("session.view")).result, SELF);
      if (window) { panes = panesOf(window); pending = null; }
      const found = borderOf(window);
      if (!found) return;
      const [columns, leftColumns] = await Promise.all([settledColumns(SELF), settledColumns(found.left)]);
      if (!columns || columns === target) return;
      const measure = leftColumns > columns ? { columns: leftColumns, share: found.leftWidth } : { columns, share: found.mine };
      const want = ratioFor({ ...measure, width: found.width }, target + aim);
      if (want == null || Math.abs(want - found.ratio) < 0.002) return;
      if ((await rexApi("session.resize_pane", { direction: "horizontal", before_block_id: found.left, after_block_id: SELF, ratio: want })).error) return;
      const now = await settledColumns(SELF);
      if (!now || now === columns || now === target) return;
      // At MAX_SHARE of its split and still short: no move makes the panel wider.
      if (want === 1 - MAX_SHARE && now < target) return;
      aim = Math.max(-3, Math.min(3, aim + target - now));
    }
  } finally {
    // The border as the fit left it: the next drag is measured from here. The panes
    // stay those the fit saw, so a pane opened meanwhile still fits the panel again.
    border = borderOf(windowOf((await rexApi("session.view")).result, SELF))?.ratio ?? null;
    fitting = false;
  }
}

// Once a resize settles: a change in the tab's panes fits the width again, and
// otherwise a border on the panel's left that moved was dragged, so the panel keeps
// the width it has now. The panes come first, as Rex evening out its splits moves
// the border too. A resize of Rex's window moves no border and saves nothing.
async function settleResize() {
  if (fitting || !SELF) return;
  const window = windowOf((await rexApi("session.view")).result, SELF);
  if (!window || panes == null) return;
  if (panesOf(window) !== panes) return fitWidth();
  const found = borderOf(window);
  if (!found) return;
  const dragged = border != null && Math.abs(found.ratio - border) >= 0.002;
  border = found.ratio;
  if (!dragged) return;
  const columns = await settledColumns(SELF);
  if (!columns) return;
  // A drag past MAX_SHARE of the split saves the width a fit can bring back.
  const most = maxColumns({ columns, share: found.mine, width: found.width });
  saveWidth(most == null ? columns : Math.min(columns, most));
}

// A resize redraws, and settles 500ms after the last one, or after a fit running then.
let settle = null;
function onResize() {
  draw();
  clearTimeout(settle);
  settle = setTimeout(function again() {
    if (fitting) settle = setTimeout(again, 500);
    else settleResize();
  }, 500);
}

// ── Main ────────────────────────────────────────────────────────────────────

function main() {
  try { if (fs.readFileSync(path.join(STATE, "view"), "utf8").trim() === "issues") ui.view = "issues"; } catch {}
  if (process.argv.includes("--block") && process.send) {
    inBlock = true;
    process.on("disconnect", () => process.exit(0));
    // The first message has the block's size; nothing is drawn before it.
    process.once("message", (m) => {
      setSize(m);
      process.on("message", onMessage);
      begin();
    });
    return;
  }

  process.stdout.write(`${MODES_ON}${ESC}2J`);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.on("data", onInput);
  process.stdout.on("resize", onResize);
  for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(sig, quit);
  // Keep a crash on screen: the pane closes as soon as the process exits.
  process.on("uncaughtException", (e) => {
    process.stdout.write(MODES_OFF);
    process.stderr.write(`rex-github: ${e?.stack || e}\n\nPress any key to close.\n`);
    process.stdin.removeAllListeners("data");
    process.stdin.once("data", () => process.exit(1));
  });
  askColors();
  begin();
}

// The timers and first reads, the same in a terminal and in a block. A block doesn't say what
// its colors are, so it keeps the theme's own.
function begin() {
  // The one clock for all that moves: a spinner while something runs, and a pressed
  // button drawn back. Nothing else redraws by itself, nor while the tab is hidden.
  setInterval(() => {
    const over = ui.pressed && Date.now() >= ui.pressed.until, spins = ui.visible && motionOn() && working();
    if (over) ui.pressed = null;
    if (spins) ui.frame++;
    if (over || spins) draw();
  }, 100);
  let looks = 0;
  setInterval(async () => {
    const hidden = !ui.visible;
    await locate();
    if (hidden && ui.visible && !inBlock) askColors();
    // Fetch only while the panel's tab is on screen: a hidden panel keeps running.
    if (ui.visible && (cwd !== ui.context || Date.now() - ui.fetchedAt > STALE)) refresh();
    pollStatus();
    // Every other look: a phone attached or gone changes the layout within seconds.
    if (ui.visible && ++looks % 2 === 0) pollPhone();
  }, POLL);

  live = true;
  readPrefs();
  try { readStore(); } catch {}
  draw();
  pollPhone();
  locate().then(refresh).then(pollStatus);
  fitWidth();
}

if (require.main === module) main();
else {
  module.exports = {
    width, fit, wrap, ago, checks, clean, plain, prRow, issueRow, FORGES, remoteHost, pickHost, forgesFor, firstLine, ui, draw, click, onInput, MODES_ON, MODES_OFF,
    act, startChoice, launch, findSkill, promptFor, readStore, IDD, agentOf, agentArgv, AGENT_NAMES, flags, locate, splitLeft, ratioFor, fitWidth, COLUMNS, MAX_SHARE,
    // The width the panel keeps (#16): the settle after a resize, and a fresh start for tests.
    settleResize, savedWidth, resetWidth: () => { panes = null; border = null; fitting = false; pending = null; },
    // A pull request's Merge button (#13): its press, the rules it builds the CLI's
    // arguments by, and the refresh a merge starts.
    pressMerge, MERGE_GAP, mergeStrategy, mergeArgs, mergeGuard, refresh,
    // The merge mode (#39): the one in force now, and what a merge does with a branch.
    mergeMode, branchDelete,
    // An issue's Close button (#27): its press.
    pressClose,
    // GitHub's status in the header (#86): one read, and the tick that decides on one.
    fetchStatus, pollStatus, STATUS_POLL,
    // Every button's key, by mode, as the key list shows them (#37).
    KEYMAP,
    // What a list shows of its rows, and the search, filters and sort it goes by (#147).
    shown, noQuery, STATUSES,
    // The buttons' looks, what a merge would meet, and the touch layout.
    rowButtons, readiness, pollPhone, toneFrom, askColors, readPrefs, savePref,
    // Auto-pilot (#31): the mode's toggle, Start, the issues it sends, and the new pane's label.
    toggleAutopilot, startAutopilot, checkedNumbers, paneLabel,
    // The Rex block's side: its messages, and a switch into block mode for tests.
    spans, onMessage, setBlock: (on) => { inBlock = on; painted = null; placed = ""; },
    state: () => ({ cwd, target }),
    // Tests point the panel at another followed pane, or none.
    follow: (pane) => { target = pane; },
  };
}
