-- Tests for rex-mcc.lua's toggle(), run by rex_mcc.test.js with a plain Lua 5.1.
--
--   lua rex_mcc_spec.lua MODULE
--     runs the checks against MODULE, loaded as if it sat at made-up paths.
--   lua rex_mcc_spec.lua MODULE dump AS HOME
--     loads MODULE as if it sat at AS, runs toggle() with $HOME = HOME and prints
--     the new pane's command, one "command\t<arg>" line each, then "cwd\t<cwd>".
local MODULE = arg[1]
local load_string = loadstring or load
local failures, count = 0, 0

local function show(v) return type(v) == "string" and string.format("%q", v) or tostring(v) end
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, show(got), show(want)))
  end
end
local function list(t)
  local out = {}
  for i, v in ipairs(t or {}) do out[i] = show(v) end
  return "{ " .. table.concat(out, ", ") .. " }"
end

-- $HOME as the module reads it: os.getenv("HOME") is stubbed, the rest is real.
local HOME
local getenv = os.getenv
os.getenv = function(name)
  if name == "HOME" then return HOME end
  return getenv(name)
end

-- A stub of Rex: one tab holding the focused block "blk-1", or the tab VIEW.
local ALONE = { windows = { { layers = { {
  kind = "tiled",
  layout = { block_id = "blk-1", rect = { 0, 0, 1, 1 } },
  blocks = { { block_id = "blk-1", label = "" } },
} } } } }
local VIEW = ALONE
local run, split
local creators -- what block_creator.list answers
rex = {
  bind = function() end,
  action = function(spec) run = spec.run end,
  call = function(method, params)
    if method == "session.view" then
      return VIEW
    elseif method == "session.new_split" then
      split = params
      return { block_ids = { "blk-2" } }
    elseif method == "block_creator.list" then
      return creators and { creators = creators } or nil, "no such method"
    end
    error("unexpected rex.call " .. method)
  end,
}

local handle = assert(io.open(MODULE))
local SOURCE = handle:read("*a")
handle:close()

-- Loads the module as if it sat at `as`: its panel.js is then next to `as`.
local function load_as(as)
  assert(load_string(SOURCE, "@" .. as))()
end

-- The new pane's command and cwd when $HOME is `home`.
local function open(home)
  HOME, split = home, nil
  run({ session_id = "s-1", block_id = "blk-1" })
  local options = split.layout.block.options or {}
  return options.command, options.cwd
end

if arg[2] == "dump" then
  load_as(arg[3])
  local command, cwd = open(arg[4])
  for _, v in ipairs(command) do print("command\t" .. v) end
  print("cwd\t" .. tostring(cwd))
  os.exit(0)
end

local SCRIPT = 'p=$1; shift; exec node "$HOME$p" "$@"'
-- The command for a panel.js at `rel` under $HOME: sh resolves it on the pane's machine.
local function under_home(rel)
  return list({ "sh", "-c", SCRIPT, "rex-mcc", rel })
end

-- Under $HOME: panel.js is found under the $HOME of the pane's machine (#12).
load_as("/home/me/.config/rex/rex-extensions/mcc/rex-mcc.lua")
local command, cwd = open("/home/me")
eq(list(command), under_home("/.config/rex/rex-extensions/mcc/panel.js"), "command under $HOME")
eq(cwd, "", "the pane starts in its machine's default folder")
eq(command[3]:find("/home/me", 1, true), nil, "the script holds no path of this machine")

-- $HOME is read when the action runs, not when the module loads.
command = open("/home")
eq(list(command), under_home("/me/.config/rex/rex-extensions/mcc/panel.js"), "$HOME read at run time")

-- A trailing slash on $HOME changes nothing.
command = open("/home/me/")
eq(list(command), under_home("/.config/rex/rex-extensions/mcc/panel.js"), "$HOME with a trailing slash")

-- Not under $HOME, or no $HOME: the absolute path, as before.
local ABSOLUTE = "/home/me/.config/rex/rex-extensions/mcc/panel.js"
command, cwd = open("/home/you")
eq(list(command), list({ "node", ABSOLUTE }), "not under $HOME")
eq(cwd, "", "the pane starts in its machine's default folder when not under $HOME")
command = open("/home/m")
eq(list(command), list({ "node", ABSOLUTE }), "a $HOME that is only a prefix of a folder name")
command = open(nil)
eq(list(command), list({ "node", ABSOLUTE }), "no $HOME")
command = open("")
eq(list(command), list({ "node", ABSOLUTE }), "an empty $HOME")
command = open("/")
eq(list(command), list({ "node", ABSOLUTE }), "$HOME is /")

-- A $HOME with Lua pattern characters is compared as plain text.
load_as("/tmp/jean-luc.x/ext/mcc/rex-mcc.lua")
command = open("/tmp/jean-luc.x")
eq(list(command), under_home("/ext/mcc/panel.js"), "a $HOME with - and .")
load_as("/tmp/aXb/ext/mcc/rex-mcc.lua")
command = open("/tmp/a.b")
eq(command[1], "node", "a . in $HOME matches only a .")

-- Quotes, $ and spaces in the path stay out of the script.
load_as('/home/me/my "ext" $HOME `x` dir/mcc/rex-mcc.lua')
command = open("/home/me")
eq(list(command), under_home('/my "ext" $HOME `x` dir/mcc/panel.js'), "a path with quotes, $ and spaces")
eq(command[3], SCRIPT, "the script is the same for every path")

-- Where the panel goes: across the tab's bottom, or right under a rex-github panel.
load_as("/tmp/ext/mcc/rex-mcc.lua")
open("/home/me")
eq(split.anchor_id, "blk-1", "alone: the panel splits the tab's root")
eq(split.direction, "vertical", "alone: the panel goes under")
eq(split.side, "after", "alone: the panel goes after")

VIEW = { windows = { { layers = { {
  kind = "tiled",
  layout = { split = { split_id = "split-1", direction = "horizontal", ratio = 0.67,
    before = { block_id = "blk-1" }, after = { block_id = "gh-1" } } },
  blocks = { { block_id = "blk-1", label = "" }, { block_id = "gh-1", label = "notes" } },
} } } } }
open("/home/me")
eq(split.anchor_id, "split-1", "no rex-github panel: the panel splits the tab's root")

VIEW.windows[1].layers[1].blocks[2].label = "rex-github"
open("/home/me")
eq(split.anchor_id, "gh-1", "a rex-github panel: the panel splits it")
eq(split.direction, "vertical", "a rex-github panel: the panel goes under it")
eq(split.side, "after", "a rex-github panel: the panel goes after it")

-- A rex-github panel in another tab, or floating, changes nothing.
VIEW = { windows = {
  { layers = { { kind = "tiled", layout = { block_id = "gh-2" }, blocks = { { block_id = "gh-2", label = "rex-github" } } } } },
  ALONE.windows[1],
} }
open("/home/me")
eq(split.anchor_id, "blk-1", "a rex-github panel in another tab")
VIEW = { windows = { { layers = {
  ALONE.windows[1].layers[1],
  { kind = "floating", blocks = { { block_id = "gh-3", label = "rex-github" } } },
} } } }
open("/home/me")
eq(split.anchor_id, "blk-1", "a floating rex-github panel")
VIEW = ALONE

-- As a block (rex_mcc.block): only when asked for, and only where the server offers it.
local OURS = "com.luongnv.mcc.usage"
local declared
local PATH = package.path
local function flavor() open("/home/me"); return split.layout.block.flavor, split.layout.block end
creators = { { name = "com.luongnv.mcc", flavors = { { flavor = OURS } } } }
rex.plugin = function(spec) declared = spec; declared.path = package.path end
load_as("/home/me/ext/mcc/rex-mcc.lua")
eq(declared, nil, "not asked for: no plugin")
eq(flavor(), "com.superlogical.terminal.shell", "not asked for: a terminal")
rex_mcc = { block = true }
load_as("/home/me/ext/mcc/rex-mcc.lua")
eq(declared.module, "rex_mcc_block", "the plugin's module")
eq(declared.path:sub(1, 21), "/home/me/ext/mcc/?.lu", "is looked for next to this file")
eq(package.path, PATH, "package.path is put back")
eq(declared.settings.helper, "/home/me/ext/mcc/block-helper.js", "the helper's path")
local name, block = flavor()
eq(name, OURS, "asked for: a block")
eq(block.label, "rex-mcc", "with the label the toggle looks for")
creators[1].availability = { state = "unavailable" }
eq(flavor(), "com.superlogical.terminal.shell", "the plugin failed: a terminal")
creators = {}
eq(flavor(), "com.superlogical.terminal.shell", "a server without the plugin: a terminal")
creators = nil
eq(flavor(), "com.superlogical.terminal.shell", "a server that doesn't answer: a terminal")
rex.plugin, declared = nil, nil
load_as("/home/me/ext/mcc/rex-mcc.lua")
eq(flavor(), "com.superlogical.terminal.shell", "Rex 1.0: a terminal")
rex_mcc = nil

-- The real module, loaded from where it is.
dofile(MODULE)
local folder = MODULE:match("^(.*)/[^/]*$")
local parent, name = folder:match("^(.*)(/[^/]*)$")
command = open(parent)
eq(list(command), under_home(name .. "/panel.js"), "the real module")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
