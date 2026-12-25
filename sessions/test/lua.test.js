"use strict";
// Runs the Lua specs with the first Lua 5.1 found: Rex runs Lua 5.1.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const LUA = ["lua5.1", "luajit", "lua"].find((bin) => !spawnSync(bin, ["-v"]).error);
for (const [module, spec] of [["rex-sessions.lua", "rex_sessions_spec.lua"], ["rex_sessions_block.lua", "rex_sessions_block_spec.lua"]]) {
  test(module, { skip: !LUA && "no Lua on PATH" }, () => {
    const r = spawnSync(LUA, [path.join(__dirname, spec), path.join(__dirname, "..", module)], { encoding: "utf8", timeout: 10000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /checks passed/);
  });
}
