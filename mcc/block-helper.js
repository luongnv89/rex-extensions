#!/usr/bin/env node
// Runs the panels behind the Rex blocks (rex_mcc_block.lua): one `panel.js --block`
// for each open block. A Lua plugin can keep only one command running, so this is the
// one, and it passes messages between the block and its panel by the block's ID.
//
// Both ways, one JSON object a line. From the block on stdin:
//   { id, type: "open", columns, rows, details }   start a panel, or start it again
//   { id, type: "close" }                          end it
//   { id, type: "resize" | "key" | "click" | "wheel" | "look" | "refresh" | "toggle", … }
//   { id, type: "answer", n, result }              what Rex said to call n
// To the block on stdout: { id, lines, details }, { id, call, args, n } to call Rex's
// API, { id, quit: true } when the panel closed itself, or { id, error } when it
// crashed. When stdin ends, so does everything.
"use strict";
const { fork } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");

const PANEL = process.env.REX_MCC_PANEL || path.join(__dirname, "panel.js");
const panels = new Map(); // block ID → its panel's process

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

function close(id) {
  const child = panels.get(id);
  panels.delete(id);
  if (child?.connected) child.disconnect(); // the panel exits on this
}

function open({ id, columns, rows, details }) {
  close(id);
  const env = { ...process.env, REX_BLOCK: id };
  delete env.REX_SESSION; // the panel asks Rex which session holds its block
  const child = fork(PANEL, ["--block"], { env, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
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
  child.send({ type: "open", columns, rows, details });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.type === "open") open(m);
  else if (m.type === "close") close(m.id);
  else if (panels.get(m.id)?.connected) panels.get(m.id).send(m);
}).on("close", () => process.exit(0)); // the panels exit as their channel closes
