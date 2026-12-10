"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("../install.js");

const INSTALL = path.join(__dirname, "..", "install.js");

// A fake rex that logs each call and fails an import of a path with "bad" in it,
// and a fake defaults that reports the selected themes, or nothing.
function sandbox({ dark = "phosphor", light = "merino" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-themes-"));
  const log = path.join(dir, "calls.jsonl");
  const rex = path.join(dir, "rex");
  fs.writeFileSync(rex, `#!/usr/bin/env node
const args = process.argv.slice(2);
require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args.some((a) => a.includes("BADTHEME"))) { process.stderr.write("Error: The theme is missing valid colors for: background\\n"); process.exit(1); }
`);
  const defaults = path.join(dir, "defaults");
  fs.writeFileSync(defaults, `#!/usr/bin/env node
const key = process.argv[4];
const v = { "Workspace.darkThemeID": ${JSON.stringify(dark)}, "Workspace.lightThemeID": ${JSON.stringify(light)} }[key];
if (!v) process.exit(1);
process.stdout.write(v + "\\n");
`);
  fs.chmodSync(rex, 0o755);
  fs.chmodSync(defaults, 0o755);
  const run = (...args) => {
    const r = spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8", env: { ...process.env, REX_THEMES_REX: rex, REX_THEMES_DEFAULTS: defaults } });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    fs.rmSync(log, { force: true });
    return { ...r, calls };
  };
  return { run, dir };
}

test("parseArgs", () => {
  assert.deepEqual(parseArgs(["-C", "mac", "--use", "aura", "zed-dark"]), { names: ["zed-dark"], all: false, list: false, use: "aura", client: "mac", help: false });
  assert.throws(() => parseArgs(["--use"]), /needs a value/);
  assert.throws(() => parseArgs(["--nope"]), /unknown option/);
});

test("no arguments lists the themes and calls nothing", () => {
  const { run } = sandbox();
  const r = run();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /aura\s+dark/);
  assert.match(r.stdout, /zed-light\s+light/);
  assert.deepEqual(r.calls, []);
});

test("an unknown theme is refused before anything is imported", () => {
  const { run } = sandbox();
  const r = run("aura", "nope");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no theme named nope/);
  assert.deepEqual(r.calls, []);
});

test("installs each theme by absolute path, then puts the selected themes back", () => {
  const { run } = sandbox();
  const r = run("zed-dark", "aura", "zed-dark");
  assert.equal(r.status, 0, r.stderr);
  const imports = r.calls.filter((c) => c[1] === "client.theme.import");
  assert.deepEqual(imports.map((c) => path.basename(c[2])), ["zed-dark", "aura"]);
  for (const c of imports) assert.ok(path.isAbsolute(c[2].slice("path=".length)));
  assert.deepEqual(r.calls.slice(-2), [
    ["do", "client.setting.themes.dark.palette", "value=phosphor"],
    ["do", "client.setting.themes.light.palette", "value=merino"],
  ]);
});

test("--use imports that theme last and keeps the other appearance's theme", () => {
  const { run } = sandbox();
  const r = run("-C", "studio", "--use", "zed-light", "zed-light", "aura");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.every((c) => c[0] === "-C" && c[1] === "studio"));
  const imports = r.calls.filter((c) => c[3] === "client.theme.import").map((c) => path.basename(c[4]));
  assert.deepEqual(imports, ["aura", "zed-light"]);
  assert.deepEqual(r.calls.at(-1), ["-C", "studio", "do", "client.setting.themes.dark.palette", "value=phosphor"]);
  assert.ok(!r.calls.some((c) => c.includes("client.setting.themes.light.palette")));
  assert.match(r.stdout, /zed-light is now your light theme/);
});

test("--all installs every theme", () => {
  const { run } = sandbox();
  const r = run("--all");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.filter((c) => c[1] === "client.theme.import").length >= 8);
});

test("without readable preferences it restores nothing and says so", () => {
  const { run } = sandbox({ dark: "", light: "" });
  const r = run("aura");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.calls.some((c) => String(c[1]).startsWith("client.setting")));
  assert.match(r.stdout, /switched to the last theme/);
});

test("a failed --use import doesn't claim the switch, and both themes go back", () => {
  const { dir } = sandbox();
  const copy = path.join(dir, "themes");
  fs.mkdirSync(copy);
  fs.copyFileSync(INSTALL, path.join(copy, "install.js"));
  fs.writeFileSync(path.join(copy, "BADTHEME"), "# BADTHEME: (light)\n");
  fs.writeFileSync(path.join(copy, "good"), "# good: (dark)\n");
  const log = path.join(dir, "calls.jsonl");
  const r = spawnSync(process.execPath, [path.join(copy, "install.js"), "--use", "BADTHEME", "good"], {
    encoding: "utf8",
    env: { ...process.env, REX_THEMES_REX: path.join(dir, "rex"), REX_THEMES_DEFAULTS: path.join(dir, "defaults") },
  });
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /BADTHEME: The theme is missing valid colors/);
  assert.doesNotMatch(r.stdout, /is now your/);
  assert.deepEqual(calls.slice(-2), [
    ["do", "client.setting.themes.dark.palette", "value=phosphor"],
    ["do", "client.setting.themes.light.palette", "value=merino"],
  ]);
});

test("a failed import is reported and exits 1, and the rest still install", () => {
  const { dir } = sandbox();
  // install.js installs the themes beside it, so copy it next to a theme the fake rex rejects.
  const copy = path.join(dir, "themes");
  fs.mkdirSync(copy);
  fs.copyFileSync(INSTALL, path.join(copy, "install.js"));
  fs.writeFileSync(path.join(copy, "BADTHEME"), "# BADTHEME: (dark)\n");
  fs.writeFileSync(path.join(copy, "good"), "# good: (dark)\n");
  const r = spawnSync(process.execPath, [path.join(copy, "install.js"), "BADTHEME", "good"], {
    encoding: "utf8",
    env: { ...process.env, REX_THEMES_REX: path.join(dir, "rex"), REX_THEMES_DEFAULTS: path.join(dir, "defaults") },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /BADTHEME: The theme is missing valid colors/);
  assert.match(r.stdout, /installed good/);
});
