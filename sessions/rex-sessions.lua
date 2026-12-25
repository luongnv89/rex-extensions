-- rex-sessions: the Claude Code sessions of the project you're in, from every mcc profile,
-- in a tab of their own.
--
-- Load it from init.lua, then bind a key to its action:
--
--   dofile("/path/to/rex-extensions/sessions/rex-sessions.lua")
--   rex.bind("cmd+shift+o", "claude_sessions")
--
-- The action opens a tab with the sessions of the project the focused pane is in. In that
-- tab it closes it again, and from another tab it goes back to the one that shows the
-- project. The tab holds a block Rex draws itself, which needs Rex Server 1.1. It is the
-- block labelled "rex-sessions", so no state is kept anywhere to find it again.

local LABEL = "rex-sessions"
local TERMINAL = "com.superlogical.terminal.shell"
-- The block rex_sessions_block.lua declares.
local BLOCK = "com.luongnv.sessions.table"

-- This file's folder: the plugin and its helper sit next to it.
local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/[^/]*$") or "."

-- Rex finds a plugin's module only through package.path. rex.plugin came with 1.1.
if rex.plugin then
  local path = package.path
  package.path = here .. "/?.lua;" .. path
  rex.plugin({ name = "rex-sessions", module = "rex_sessions_block", settings = { helper = here .. "/helper.js" } })
  package.path = path
end

-- Why the session's server can't make the block now, or nil when it can.
local function refusal()
  if not rex.plugin then return "it needs Rex Server 1.1 or later, which can draw blocks" end
  local list = rex.call("block_creator.list", {})
  for _, creator in ipairs(type(list) == "table" and list.creators or {}) do
    for _, flavor in ipairs(creator.flavors or {}) do
      if flavor.flavor == BLOCK then
        local state = creator.availability
        -- One that is starting makes the block once it has.
        if not state or state.state == "starting" then return nil end
        return "its plugin isn't running (" .. (state.message or state.reason or "no reason given") .. "). rex server status says more"
      end
    end
  end
  return "this session's Rex server doesn't have its block. That server needs Rex Server 1.1 or later, and rex-sessions in the init.lua of its machine"
end

local function method(session_id, block_id, name)
  local ok, result = pcall(rex.call, "block.method", { session_id = session_id, block_id = block_id, method = name, args = {} })
  return ok and type(result) == "table" and result or {}
end

-- The folder of the program in a terminal block, or nil.
local function cwd_of(session_id, block_id)
  local proc = method(session_id, block_id, "process")
  return (proc.foreground or {}).cwd or (proc.child or {}).cwd
end

-- Every block of `window`, in tiled and floating layers alike.
local function blocks_of(window)
  local blocks = {}
  for _, layer in ipairs(window.layers or {}) do
    for _, block in ipairs(layer.blocks or {}) do blocks[#blocks + 1] = block end
  end
  return blocks
end

-- The project a folder is in: the nearest folder with .git, itself included, else itself.
local function project_of(folder)
  local at = folder:gsub("(.)/+$", "%1")
  local root = at
  while true do
    local git = io.open((at == "/" and "" or at) .. "/.git")
    if git then git:close(); return at end
    local above = at:match("^(.*)/[^/]+$")
    if not above then return root end
    at = above == "" and "/" or above
  end
end

local function toggle(ctx)
  local view = rex.call("session.view", { session_id = ctx.session_id })
  local mine, others = nil, {}
  for _, window in ipairs(view.windows or {}) do
    local focused = false
    for _, block in ipairs(blocks_of(window)) do focused = focused or block.block_id == ctx.block_id end
    if focused then mine = window else others[#others + 1] = window end
  end
  if not mine then error("rex-sessions: no tab holds the focused pane", 0) end

  local closed = 0
  for _, block in ipairs(blocks_of(mine)) do
    if block.label == LABEL then
      rex.call("block.close", { session_id = ctx.session_id, block_id = block.block_id })
      closed = closed + 1
    end
  end
  if closed > 0 then return { closed = closed } end

  -- The focused pane's folder, else that of another terminal in the tab.
  local folder = cwd_of(ctx.session_id, ctx.block_id)
  for _, block in ipairs(blocks_of(mine)) do
    if not folder and block.flavor == TERMINAL then folder = cwd_of(ctx.session_id, block.block_id) end
  end
  if not folder then error("rex-sessions: can't tell which folder this tab is in. Focus a terminal in your project", 0) end

  local project = project_of(folder)
  for _, window in ipairs(others) do
    for _, block in ipairs(blocks_of(window)) do
      if block.label == LABEL then
        for _, root in ipairs(method(ctx.session_id, block.block_id, "folders").folders or {}) do
          if root == project then
            rex.call("session.focus_block", { session_id = ctx.session_id, block_id = block.block_id })
            return { focused = block.block_id }
          end
        end
      end
    end
  end

  local why = refusal()
  if why then error("rex-sessions: " .. why, 0) end
  local opened, err = rex.call("session.new_window", {
    session_id = ctx.session_id,
    window_label = "Sessions",
    focus = true,
    layout = { block = { flavor = BLOCK, label = LABEL, options = { folder = folder } } },
  })
  if not opened then error("rex-sessions: can't open the tab: " .. tostring(err), 0) end
  return { opened = opened.block_ids and opened.block_ids[1] }
end

rex.action({
  name = "claude_sessions",
  title = "Claude Code Sessions",
  description = "Show or hide the Claude Code sessions of the project you're in, from every mcc profile.",
  category = "Claude Code",
  keywords = "claude code sessions history resume fork transcript mcc profile cost",
  run = toggle,
})
