"use strict";
// Runs the Lua specs with the first Lua 5.1 found: Rex runs Lua 5.1.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LUA = ["lua5.1", "luajit", "lua"].find((bin) => !spawnSync(bin, ["-v"]).error);

function spec(t, name, file, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-sidebar-spec-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync(LUA, [path.join(__dirname, name), path.join(__dirname, "..", file), dir], {
    encoding: "utf8",
    env: { ...process.env, REX_SIDEBAR_STATE: dir, REX_SIDEBAR_REX: "", REX_SIDEBAR_NO_START: "", ...env },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /checks passed/);
}

const skip = !LUA && "no Lua on PATH";
test("lib.lua", { skip }, (t) => spec(t, "lib_spec.lua", "lib.lua"));
test("watcher.lua", { skip }, (t) => spec(t, "watcher_spec.lua", "watcher.lua"));
test("rex-sidebar.lua", { skip }, (t) => spec(t, "rex_sidebar_spec.lua", "rex-sidebar.lua"));
test("rex-sidebar.lua under rex config check", { skip }, (t) =>
  spec(t, "rex_sidebar_spec.lua", "rex-sidebar.lua", { REX_SIDEBAR_NO_START: "1" }));
