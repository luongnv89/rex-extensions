#!/usr/bin/env node
// Installs the themes in this folder into Rex as custom themes, through the Rex
// app's "Import Theme File" action. Rex keeps them in Settings > Theme with its
// own; importing a theme again replaces it, so this is also the update step.
//
//   node install.js                       list the themes
//   node install.js aura zed-dark         install these
//   node install.js --all                 install every theme
//   node install.js --use aura aura ...   switch to aura afterwards
//   node install.js -C macbook aura       install into that Rex app (rex client ls)
//
// Importing a theme also switches to it. On macOS this puts your dark and light
// themes back as they were afterwards, unless --use names the one to switch to.
"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const REX = process.env.REX_THEMES_REX || "rex";
const DEFAULTS = process.env.REX_THEMES_DEFAULTS || "defaults";
const DOMAIN = "com.superlogical.rex";
const DIR = __dirname;

const USAGE = `usage: node install.js [-C CLIENT] [--use NAME] (--all | NAME...)
       node install.js --list`;

// The themes here: the files with no extension, each a Ghostty theme file.
function listThemes(dir = DIR) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.includes(".") && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();
}

// "dark" or "light", from the comment convert.js writes at the top.
function appearance(name, dir = DIR) {
  const head = fs.readFileSync(path.join(dir, name), "utf8").split("\n", 1)[0];
  return /\(light\)/.test(head) ? "light" : "dark";
}

function parseArgs(argv) {
  const opts = { names: [], all: false, list: false, use: null, client: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--all" || a === "-a") opts.all = true;
    else if (a === "--list" || a === "-l") opts.list = true;
    else if (a === "--use" || a === "-u") opts.use = value();
    else if (a === "-C" || a === "--client") opts.client = value();
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a.startsWith("-")) throw new Error(`unknown option ${a}`);
    else opts.names.push(a);
  }
  return opts;
}

const rex = (client, args) =>
  execFileSync(REX, client ? ["-C", client, ...args] : args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });

// What a failed rex call said: Rex's own "Error: …" line, else its first line.
function rexError(e) {
  if (e.code === "ENOENT") return "rex isn't installed, or isn't on PATH";
  const lines = `${e.stderr || ""}${e.stdout || ""}`.split(/\r?\n/).filter((l) => l.trim());
  return (lines.find((l) => l.startsWith("Error:")) || lines[0] || e.message).replace(/^Error:\s*/, "").trim();
}

// The dark and light theme IDs Rex has selected now, read from its macOS
// preferences. null when they can't be read (another OS, or never set).
function currentThemes() {
  const read = (key) => {
    try {
      return execFileSync(DEFAULTS, ["read", DOMAIN, key], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch {
      return null;
    }
  };
  const dark = read("Workspace.darkThemeID");
  const light = read("Workspace.lightThemeID");
  return dark || light ? { dark, light } : null;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}\n`);
    return 2;
  }
  const available = listThemes();
  if (opts.help || opts.list || (!opts.all && !opts.names.length && !opts.use)) {
    if (opts.help || (!opts.list && !opts.names.length)) process.stdout.write(`${USAGE}\n\n`);
    process.stdout.write("Themes:\n");
    for (const n of available) process.stdout.write(`  ${n.padEnd(20)} ${appearance(n)}\n`);
    return 0;
  }

  // The order given, without repeats; --use's theme goes last, so it ends selected.
  let names = opts.all ? available.slice() : [...new Set(opts.names)];
  if (opts.use && !names.includes(opts.use)) names.push(opts.use);
  const unknown = names.filter((n) => !available.includes(n));
  if (unknown.length) {
    process.stderr.write(`no theme named ${unknown.join(", ")}. Themes: ${available.join(", ")}\n`);
    return 2;
  }
  if (opts.use) names = [...names.filter((n) => n !== opts.use), opts.use];

  const before = currentThemes();
  let failed = 0;
  let useFailed = false;
  for (const name of names) {
    try {
      rex(opts.client, ["do", "client.theme.import", `path=${path.join(DIR, name)}`]);
      process.stdout.write(`installed ${name} (${appearance(name)})\n`);
    } catch (e) {
      failed++;
      if (name === opts.use) useFailed = true;
      process.stderr.write(`${name}: ${rexError(e)}\n`);
      if (e.code === "ENOENT") return 1;
    }
  }

  // Each import selected its theme. Put back what was selected before: both
  // appearances, or with --use only the one --use's theme isn't for. When
  // --use's theme failed to import, it selected nothing: put both back.
  const restore = [];
  let restoreFailed = false;
  if (before) {
    const used = opts.use && !useFailed ? appearance(opts.use) : null;
    for (const mode of ["dark", "light"]) {
      if (mode !== used && before[mode]) restore.push([mode, before[mode]]);
    }
    for (const [mode, id] of restore) {
      try {
        rex(opts.client, ["do", `client.setting.themes.${mode}.palette`, `value=${id}`]);
      } catch (e) {
        restoreFailed = true;
        process.stderr.write(`couldn't switch the ${mode} theme back to ${id}: ${rexError(e)}\n`);
      }
    }
  }
  const installed = names.length - failed;
  if (opts.use && !useFailed) process.stdout.write(`${opts.use} is now your ${appearance(opts.use)} theme\n`);
  else if (!installed) {
    // Nothing changed.
  } else if (before && before.dark && before.light && !restoreFailed) {
    process.stdout.write("kept your current themes; pick one in Settings > Theme, or run with --use NAME\n");
  } else {
    process.stdout.write("Rex may have switched to the last theme installed for each appearance; pick another in Settings > Theme\n");
  }
  return failed ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { listThemes, appearance, parseArgs, main };
