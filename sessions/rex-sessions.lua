-- rex-sessions: the Claude Code sessions of the project you're in, from every mcc profile,
-- in a side panel.
--
-- Load it from init.lua, then bind a key to its action:
--
--   dofile("/path/to/rex-extensions/sessions/rex-sessions.lua")
--   rex.bind("cmd+shift+o", "claude_sessions")
--
-- The action opens the panel on the right of the focused pane's tab, about as wide as Rex's
-- sidebar, with the sessions of the project that pane is in, or closes it when that tab
-- already has one. The panel is a block Rex draws itself, which needs Rex Server 1.1. It is
-- the block labelled "rex-sessions", so no state is kept anywhere to find it again.

local LABEL = "rex-sessions"
local TERMINAL = "com.superlogical.terminal.shell"
-- The block rex_sessions_block.lua declares.
local BLOCK = "com.luongnv.sessions.table"
-- The panel's width in columns: about Rex's sidebar (291pt at 8pt a column).
local COLUMNS = 36
-- Its share of the tab when the tab's width in columns can't be read, and the
-- most and least it takes of a tab, so neither side gets too narrow to use.
local WIDTH, MOST, LEAST = 0.33, 0.5, 0.15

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

-- The window holding `block_id`, in tiled and floating layers alike, and its blocks.
local function find_window(view, block_id)
  for _, window in ipairs(view.windows or {}) do
    local blocks, mine = {}, false
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        blocks[#blocks + 1] = block
        mine = mine or block.block_id == block_id
      end
    end
    if mine then return window, blocks end
  end
  return nil, {}
end

-- The layout of a window's tiled layer, or nil.
local function layout_of(window)
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" and layer.layout then return layer.layout end
  end
  return nil
end

-- The layout's root: a whole-tab split puts the panel at the tab's right edge.
local function root_of(layout)
  if not layout then return nil end
  return (layout.split and layout.split.split_id) or layout.block_id
end

-- The rect of `block_id` in a layout tree, as fractions of the layer: { x, y, w, h }.
local function rect_of(node, block_id)
  if not node then return nil end
  if node.block_id == block_id then return node.rect end
  if node.split then return rect_of(node.split.before, block_id) or rect_of(node.split.after, block_id) end
  return nil
end

-- The panel's share of the tab: COLUMNS of the tab's columns, read from the focused
-- block's columns and its share of the tab. WIDTH when either can't be read.
local function share(ctx, layout)
  local columns = method(ctx.session_id, ctx.block_id, "size").columns
  local rect = rect_of(layout, ctx.block_id)
  if not columns or columns <= 0 or not rect or not rect[3] or rect[3] <= 0 then return WIDTH end
  return math.max(LEAST, math.min(MOST, COLUMNS / (columns / rect[3])))
end

local function toggle(ctx)
  local view = rex.call("session.view", { session_id = ctx.session_id })
  local window, blocks = find_window(view, ctx.block_id)
  if not window then error("rex-sessions: no tab holds the focused pane", 0) end

  local closed = 0
  for _, block in ipairs(blocks) do
    if block.label == LABEL then
      rex.call("block.close", { session_id = ctx.session_id, block_id = block.block_id })
      closed = closed + 1
    end
  end
  if closed > 0 then return { closed = closed } end

  -- The focused pane's folder, else that of another terminal in the tab.
  local folder = cwd_of(ctx.session_id, ctx.block_id)
  for _, block in ipairs(blocks) do
    if not folder and block.flavor == TERMINAL then folder = cwd_of(ctx.session_id, block.block_id) end
  end
  if not folder then error("rex-sessions: can't tell which folder this tab is in. Focus a terminal in your project", 0) end

  local why = refusal()
  if why then error("rex-sessions: " .. why, 0) end
  local layout = layout_of(window)
  local opened, err = rex.call("session.new_split", {
    session_id = ctx.session_id,
    anchor_id = root_of(layout) or ctx.block_id,
    direction = "horizontal",
    side = "after",
    ratio = 1 - share(ctx, layout),
    focus = true,
    -- The panel opens sessions beside its opener.
    layout = { block = { flavor = BLOCK, label = LABEL, options = { folder = folder, opener = ctx.block_id } } },
  })
  if not opened then error("rex-sessions: can't open the panel: " .. tostring(err), 0) end
  -- Rex's app may even out the tab's splits right after: width.js then fits the panel's width.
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
