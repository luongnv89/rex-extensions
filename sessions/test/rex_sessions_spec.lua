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
-- The layout of `blocks` side by side: the first takes half of what is left, and so on.
local function layout(blocks, i, x, w)
  local rect = { x, 0, w, 1 }
  if i == #blocks then return { rect = rect, block_id = blocks[i].block_id } end
  return { rect = rect, split = { split_id = "split" .. i, direction = "horizontal", ratio = 0.5,
    before = { rect = { x, 0, w / 2, 1 }, block_id = blocks[i].block_id }, after = layout(blocks, i + 1, x + w / 2, w / 2) } }
end
local function tab(...)
  local blocks = { ... }
  return { layers = { { kind = "floating", blocks = {} }, { kind = "tiled", blocks = blocks, layout = layout(blocks, 1, 0, 1) } } }
end
local function shell(id) return { block_id = id, flavor = TERMINAL, label = "shell" } end
local function ours(id) return { block_id = id, flavor = BLOCK, label = "rex-sessions" } end

-- A stub of Rex: the session's tabs, the folder and the columns of each pane, what the server
-- can make, and why it can't split, if so.
local windows, cwds, sizes, creators, refused, declared, run
local calls
rex = {
  action = function(spec) run = spec.run; eq(spec.name, "claude_sessions", "the action's name") end,
  plugin = function(spec) declared = spec; declared.path = package.path end,
  call = function(method, args)
    calls[#calls + 1] = method
    calls[method] = args
    if method == "session.view" then return { windows = windows } end
    if method == "block_creator.list" then return creators and { creators = creators } or nil, "no such method" end
    if method == "session.new_split" then
      if refused then return nil, refused end
      return { block_ids = { "new" } }
    end
    if method == "block.method" and args.method == "process" then
      if not cwds[args.block_id] then error("not a terminal") end
      return { foreground = { cwd = cwds[args.block_id] } }
    end
    if method == "block.method" and args.method == "size" then
      if not sizes[args.block_id] then error("no client has sized it") end
      return { columns = sizes[args.block_id], rows = 40 }
    end
    return {}
  end,
}
local function press(block)
  calls = {}
  local ok, result = pcall(run, { session_id = "s", block_id = block or "a" })
  return ok and result or {}, not ok and result or nil
end
local function reset()
  windows, cwds, sizes = { tab(shell("a")), tab(shell("b")) }, { a = "/work/app/src", b = "/work/other" }, { a = 180 }
  creators, refused = { { flavors = { { flavor = BLOCK } } } }, nil
end

local PATH = package.path
dofile(MODULE)
eq(declared.module, "rex_sessions_block", "the plugin's module")
local here = MODULE:match("^(.*)/")
eq(declared.path:sub(1, #here + 6), here .. "/?.lua", "is looked for next to this file")
eq(package.path, PATH, "package.path is put back")
eq(declared.settings.helper, here .. "/helper.js", "the helper's path")

-- Opening, in a panel at the right edge of the focused pane's tab.
reset()
eq(press().opened, "new", "it opens")
eq(calls["session.new_window"], nil, "in no tab of its own")
local made = calls["session.new_split"]
eq(made.session_id, "s", "in the same session")
eq(made.anchor_id .. " " .. made.direction .. " " .. made.side, "a horizontal after", "right of the only pane")
eq(made.layout.block.flavor, BLOCK, "a block")
eq(made.layout.block.label, "rex-sessions", "with the label it is found by")
eq(made.layout.block.options.folder, "/work/app/src", "for the focused pane's folder")
eq(made.layout.block.options.opener, "a", "which knows the pane it was opened from")
eq(made.focus, true, "and goes there")
windows[1] = tab(shell("c"), shell("a"), shell("d"))
press()
eq(calls["session.new_split"].anchor_id, "split1", "with several panes, right of them all")
windows[1].layers[2].layout = nil
press()
eq(calls["session.new_split"].anchor_id, "a", "right of the focused pane when the layout can't be read")

-- As wide as rex-github: 36 columns, from 15% to half of the tab, and a third when unknown.
local function ratio(columns, ...)
  reset()
  windows[1], sizes.a = tab(...), columns
  press()
  return string.format("%.2f", calls["session.new_split"].ratio)
end
eq(ratio(180, shell("a")), "0.80", "36 of 180 columns")
eq(ratio(90, shell("a"), shell("c")), "0.80", "the same tab, measured by a pane that has half of it")
eq(ratio(60, shell("a")), "0.50", "at most half of a narrow tab")
eq(ratio(400, shell("a")), "0.85", "at least 15% of a wide one")
eq(ratio(nil, shell("a")), "0.67", "a third when the pane has no size")
eq(ratio(0, shell("a")), "0.67", "or an empty one")

-- The folder, from the panes of the tab.
reset()
windows[1] = tab({ block_id = "a", flavor = "com.luongnv.mcc.usage" }, shell("c"))
cwds = { c = "/work/c" }
press()
eq(calls["session.new_split"].layout.block.options.folder, "/work/c", "from a pane that isn't a terminal, another one's folder")
cwds = {}
local _, err = press()
eq(err, "rex-sessions: can't tell which folder this tab is in. Focus a terminal in your project", "with no terminal it says so")

-- Closing, from any pane of its tab.
reset()
windows[1] = tab(ours("a"), shell("c"))
for _, from in ipairs({ "a", "c" }) do
  eq(press(from).closed, 1, "it closes from " .. from)
  eq(calls["block.close"].block_id, "a", "the block")
  eq(calls["session.new_split"], nil, "and opens none")
end

-- One panel a tab: the one of another tab stays as it is, for the same project too.
reset()
windows[3], cwds.p = tab(shell("p"), ours("o")), "/work/app"
eq(press().opened, "new", "another tab gets its own")
eq(calls["block.close"], nil, "the other isn't closed")
eq(calls["session.focus_block"], nil, "nor gone to")

-- What Rex says when it can't.
reset()
refused = "too small"
_, err = press()
eq(err, "rex-sessions: can't open the panel: too small", "a split that Rex refuses")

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
