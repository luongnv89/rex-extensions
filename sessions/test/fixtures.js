"use strict";
// A home folder with Claude Code profiles, transcripts and an mcc config, for the tests.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const encoded = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-");
const at = (minute, second = 0) => new Date(Date.UTC(2026, 0, 2, 10, minute, second)).toISOString();

// `process.env` points at it until the test ends. `dir` has no symlink in it, as git reports.
function world(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rex-sessions-")));
  const env = { HOME: path.join(dir, "home"), XDG_STATE_HOME: path.join(dir, "state") };
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const claude = path.join(env.HOME, ".claude");
  fs.mkdirSync(claude, { recursive: true });
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const lines = (records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
  return {
    dir, claude, write, env,
    mcc: (toml) => write(path.join(env.HOME, ".mcc", "config.toml"), toml),
    profile: (folder) => { const at = path.join(env.HOME, ".mcc", "profiles", folder); fs.mkdirSync(at, { recursive: true }); return at; },
    // A git repo with one commit.
    repo(name) {
      const at = path.join(dir, name);
      fs.mkdirSync(at, { recursive: true });
      const git = (...args) => execFileSync("git", ["-C", at, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "--no-verify", "-m", "first");
      return { at, git };
    },
    transcript: (config, cwd, n, records) => write(path.join(config, "projects", encoded(cwd), id(n) + ".jsonl"), lines(records)),
    history: (config, entries) => write(path.join(config, "history.jsonl"), lines(entries)),
    running: (config, pid, data) => write(path.join(config, "sessions", pid + ".json"), JSON.stringify({ pid, ...data })),
  };
}

// Records as Claude Code writes them, with only the fields the reader looks at.
const typed = (cwd, minute, text) => ({ type: "user", cwd, timestamp: at(minute), gitBranch: "main", version: "2.1.358", origin: { kind: "human" }, message: { role: "user", content: text } });
const said = (cwd, minute, content, more = {}) => ({
  type: "assistant", cwd, timestamp: at(minute), gitBranch: "main",
  message: { id: "msg_" + minute, model: "claude-opus-5-6", usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 }, content: typeof content === "string" ? [{ type: "text", text: content }] : content, ...more },
});
const result = (cwd, minute, call, content, bad = false) => ({ type: "user", cwd, timestamp: at(minute), message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content, is_error: bad }] } });
const cost = (usd, more = {}) => ({
  type: "cost-state", totalCostUSD: usd, totalDuration: 5 * 60000, totalLinesAdded: 7, totalLinesRemoved: 2,
  modelUsage: { "claude-opus-5-6": { inputTokens: 100, outputTokens: 200, cacheReadInputTokens: 3000, cacheCreationInputTokens: 400, costUSD: usd } }, ...more,
});

module.exports = { world, id, at, encoded, typed, said, result, cost };
