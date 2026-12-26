#!/usr/bin/env node
// Runs the panels behind the Rex blocks (rex_github_block.lua): one `panel.js --block`
// for each open block. A Lua plugin can keep only one command running, so this is the
// one, and it passes messages between the block and its panel by the block's ID.
//
// Both ways, one JSON object a line. From the block on stdin:
//   { id, type: "open", columns, rows, target, cwd }   start a panel, or start it again
//   { id, type: "close" }                              end it
//   { id, type: "resize" | "key" | "paste" | "click" | "wheel" | "refresh", … }
//   { id, type: "answer", n, result, error }           what Rex said to call n
// To the block on stdout: { id, lines }, { id, place } with the pane followed and its
// folder, { id, call, args, n } to call Rex's API, { id, quit: true } when the panel
// closed itself, or { id, error } when it crashed. When stdin ends, so does everything.
"use strict";
const { fork } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const PANEL = process.env.REX_GITHUB_PANEL || path.join(__dirname, "panel.js");
const panels = new Map(); // block ID → its panel's process

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

// A program in $REX_BIN_DIR, on PATH or in the Rex app on macOS, or null. Rex sets
// REX_BIN_DIR in its terminals, but not always for what a plugin starts, and your login
// shell's PATH may not have it.
const APP = path.join(os.homedir(), "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS");
function find(name) {
  for (const dir of [process.env.REX_BIN_DIR, ...(process.env.PATH || "").split(path.delimiter), APP]) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch {}
  }
  return null;
}

// What a terminal of Rex's would have given the panel: `rex`, which starts the agents, and
// a BROWSER that opens a page where you sit, not on the server's machine.
const env = { ...process.env };
delete env.REX_SESSION; // the panel asks Rex which session holds its block
env.REX_GITHUB_REX ||= find("rex") ?? "rex";
const browser = env.REX_BROWSER === "off" ? null : find("rex-open");
if (!env.BROWSER && browser) env.BROWSER = browser;

function close(id) {
  const child = panels.get(id);
  panels.delete(id);
  if (child?.connected) child.disconnect(); // the panel exits on this
}

function open({ id, columns, rows, target, cwd }) {
  close(id);
  const args = ["--block", ...(target ? ["--target", target] : []), ...(cwd ? ["--cwd", cwd] : [])];
  // Without a folder to follow, it starts in the home folder, as a terminal does.
  const child = fork(PANEL, args, { env: { ...env, REX_BLOCK: id }, cwd: os.homedir(), execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  panels.set(id, child);
  let stderr = "";
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  // A message from a panel that was closed or replaced meanwhile is dropped.
  const mine = () => panels.get(id) === child;
  child.on("message", (m) => { if (mine()) say({ id, ...m }); });
  child.on("error", (e) => { stderr = stderr || e.message; });
  child.on("close", (code) => {
    if (!mine()) return;
    panels.delete(id);
    if (code !== 0) say({ id, error: stderr.split("\n").find((l) => /^\s*(\w*Error|error)\b.*:/i.test(l))?.trim() || `panel.js ended (${code ?? "killed"})` });
  });
  child.send({ type: "open", columns, rows });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === "open") open(m);
  else if (m.type === "close") close(m.id);
  else if (panels.get(m.id)?.connected) panels.get(m.id).send(m);
}).on("close", () => process.exit(0)); // the panels exit as their channel closes
