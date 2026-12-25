-- Tests for rex-sessions.lua's action, run by lua.test.js with a plain Lua 5.1:
--   lua rex_sessions_spec.lua MODULE
local MODULE = arg[1]
local failures, count = 0, 0
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, tostring(got), tostring(want)))
  end
end

local TERMINAL, BLOCK = "com.superlogical.terminal.shell", "com.luongnv.sessions.table"
local function tab(...) return { layers = { { kind = "tiled", blocks = { ... } } } } end
local function shell(id) return { block_id = id, flavor = TERMINAL, label = "shell" } end
local function ours(id) return { block_id = id, flavor = BLOCK, label = "rex-sessions" } end

-- A stub of Rex: the session's tabs, the folder of each terminal, the folders each of our
-- blocks shows, and what the server can make.
local windows, cwds, folders, creators, declared, run
-- The folders that have .git.
local repos
local open = io.open
io.open = function(path, ...)
  local folder = path:match("^(.*)/%.git$")
  if not folder then return open(path, ...) end
  return repos[folder == "" and "/" or folder] and { close = function() end } or nil
end
local calls
rex = {
  action = function(spec) run = spec.run; eq(spec.name, "claude_sessions", "the action's name") end,
  plugin = function(spec) declared = spec; declared.path = package.path end,
  call = function(method, args)
    calls[#calls + 1] = method
    calls[method] = args
    if method == "session.view" then return { windows = windows } end
    if method == "block_creator.list" then return creators and { creators = creators } or nil, "no such method" end
    if method == "session.new_window" then return { block_ids = { "new" } } end
    if method == "block.method" and args.method == "process" then
      if not cwds[args.block_id] then error("not a terminal") end
      return { foreground = { cwd = cwds[args.block_id] } }
    end
    if method == "block.method" then return { folders = folders[args.block_id] } end
    return {}
  end,
}
local function press(block)
  calls = {}
  local ok, result = pcall(run, { session_id = "s", block_id = block or "a" })
  return ok and result or {}, not ok and result or nil
end
local function reset()
  windows, cwds, folders = { tab(shell("a")), tab(shell("b")) }, { a = "/work/app/src", b = "/work/other" }, {}
  creators = { { flavors = { { flavor = BLOCK } } } }
  repos = { ["/work/app"] = true, ["/trees/app"] = true }
end

local PATH = package.path
dofile(MODULE)
eq(declared.module, "rex_sessions_block", "the plugin's module")
local here = MODULE:match("^(.*)/")
eq(declared.path:sub(1, #here + 6), here .. "/?.lua", "is looked for next to this file")
eq(package.path, PATH, "package.path is put back")
eq(declared.settings.helper, here .. "/helper.js", "the helper's path")

-- Opening, in a tab of its own.
reset()
eq(press().opened, "new", "it opens")
local made = calls["session.new_window"]
eq(made.layout.block.flavor, BLOCK, "a block")
eq(made.layout.block.label, "rex-sessions", "with the label it is found by")
eq(made.layout.block.options.folder, "/work/app/src", "for the focused pane's folder")
eq(made.focus, true, "and goes there")
windows[1] = tab({ block_id = "a", flavor = "com.luongnv.mcc.usage" }, shell("c"))
cwds = { c = "/work/c" }
press()
eq(calls["session.new_window"].layout.block.options.folder, "/work/c", "from a pane that isn't a terminal, another one's folder")
cwds = {}
local _, err = press()
eq(err, "rex-sessions: can't tell which folder this tab is in. Focus a terminal in your project", "with no terminal it says so")

-- Closing, in its own tab, from any pane there.
reset()
windows[1] = tab(ours("a"), shell("c"))
for _, from in ipairs({ "a", "c" }) do
  eq(press(from).closed, 1, "it closes from " .. from)
  eq(calls["block.close"].block_id, "a", "the block")
  eq(calls["session.new_window"], nil, "and opens none")
end

-- From another tab: back to the one that shows the project, else a new one.
reset()
windows[3], folders.o = tab(ours("o")), { "/work/app", "/trees/app" }
eq(press().focused, "o", "a subfolder of its project")
eq(calls["session.focus_block"].block_id, "o", "is shown there")
cwds.a = "/trees/app"
eq(press().focused, "o", "so is a worktree")
repos["/work/app/vendor/lib"] = true
for _, folder in ipairs({ "/work/app-old", "/work", "/work/other", "/work/app/vendor/lib/src" }) do
  cwds.a = folder
  eq(press().opened, "new", folder .. " is another project")
end
folders.o = { "/work/notes" }
cwds.a = "/work/notes/"
eq(press().focused, "o", "outside git, the same folder")
cwds.a = "/work/notes/today"
eq(press().opened, "new", "but not one below it")
folders.o, cwds.a, repos = { "/" }, "/etc", { ["/"] = true }
eq(press().focused, "o", "a repo at /")

-- Servers that can't make the block.
reset()
creators[1].availability = { state = "unavailable", reason = "plugin_crashed", message = "the plugin crashed" }
_, err = press()
eq(err, "rex-sessions: its plugin isn't running (the plugin crashed). rex server status says more", "a plugin that failed")
creators[1].availability.state = "starting"
eq(press().opened, "new", "one that is starting makes it in a moment")
for _, list in ipairs({ {}, false }) do
  creators = list or nil
  _, err = press()
  eq(err:match("^rex%-sessions: this session's Rex server doesn't have its block"), "rex-sessions: this session's Rex server doesn't have its block", "a server without it")
end
rex.plugin = nil
dofile(MODULE)
_, err = press()
eq(err, "rex-sessions: it needs Rex Server 1.1 or later, which can draw blocks", "Rex 1.0")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
