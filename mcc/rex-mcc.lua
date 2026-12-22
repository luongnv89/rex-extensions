-- rex-mcc: the 5-hour and weekly Claude Code usage of every mcc account, in a
-- strip along the bottom of a Rex tab.
--
-- Load it from init.lua, then bind a key to its action:
--
--   dofile("/path/to/rex-extensions/mcc/rex-mcc.lua")
--   rex.bind("cmd+shift+u", "mcc_usage")
--
-- The action opens the panel under the tab's rex-github panel when it has one,
-- else across the bottom of the focused pane's tab, or closes it when that tab
-- already has one. A panel is the block labelled
-- "rex-mcc", so no state is kept anywhere to find it again. The panel fits its
-- own height to the accounts once it starts.
--
-- With Rex Server 1.1, the panel can be a block Rex draws itself instead of a terminal
-- (experimental). Ask for it before the dofile:
--
--   rex_mcc = { block = true }
--
-- A session whose server doesn't offer the block gets the terminal panel.

local LABEL = "rex-mcc"
-- The rex-github panel: when the tab has one, the panel goes right under it.
local GITHUB = "rex-github"
local TERMINAL = "com.superlogical.terminal.shell"
-- The panel's share of the tab's height until it fits itself.
local HEIGHT = 0.25

-- This file's folder: panel.js sits next to it.
local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/[^/]*$") or "."
local PANEL = here .. "/panel.js"

-- The block rex_mcc_block.lua declares.
local BLOCK = "com.luongnv.mcc.usage"
local wants_block = type(rex_mcc) == "table" and rex_mcc.block == true

-- Rex finds a plugin's module only through package.path. rex.plugin came with 1.1.
if wants_block and rex.plugin then
  local path = package.path
  package.path = here .. "/?.lua;" .. path
  rex.plugin({ name = "rex-mcc", module = "rex_mcc_block", settings = { helper = here .. "/block-helper.js" } })
  package.path = path
end

-- Whether the session's server can make the block now: it's a Rex without plugins, or
-- another machine whose init.lua doesn't declare it, or the plugin failed, when not.
local function offers_block()
  if not wants_block then return false end
  local list = rex.call("block_creator.list", {})
  for _, creator in ipairs(type(list) == "table" and list.creators or {}) do
    for _, flavor in ipairs(creator.flavors or {}) do
      if flavor.flavor == BLOCK then return creator.availability == nil end
    end
  end
  return false
end

-- The command that runs panel.js. Rex runs it on the machine of the server holding
-- the session, which can be a remote host where PANEL, a path of this machine,
-- doesn't exist (#12). So a PANEL under $HOME is found under that machine's $HOME:
-- the extension must sit at the same $HOME-relative path there. The relative path
-- goes to sh as an argument, never into its script.
local function panel_command()
  local home = (os.getenv("HOME") or ""):gsub("/+$", "")
  if home ~= "" and PANEL:sub(1, #home + 1) == home .. "/" then
    return { "sh", "-c", 'p=$1; shift; exec node "$HOME$p" "$@"', LABEL, PANEL:sub(#home + 1) }
  end
  return { "node", PANEL }
end

-- The window holding `block_id`, in tiled and floating layers alike, and its blocks.
local function find_window(view, block_id)
  for _, window in ipairs(view.windows or {}) do
    local blocks = {}
    local mine = false
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        table.insert(blocks, block)
        if block.block_id == block_id then mine = true end
      end
    end
    if mine then return window, blocks end
  end
  return nil, {}
end

-- The tiled layer's root: a whole-tab split puts the panel along the tab's bottom edge.
local function root_of(window)
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" and layer.layout then
      local node = layer.layout
      return (node.split and node.split.split_id) or node.block_id
    end
  end
  return nil
end

-- The block labelled `label` in `window`'s tiled layer, or nil.
local function tiled_block(window, label)
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" then
      for _, block in ipairs(layer.blocks or {}) do
        if block.label == label then return block.block_id end
      end
    end
  end
  return nil
end

local function toggle(ctx)
  local view = rex.call("session.view", { session_id = ctx.session_id })
  local window, blocks = find_window(view, ctx.block_id)
  if not window then error("rex-mcc: no window holds the focused block") end

  local closed = 0
  for _, block in ipairs(blocks) do
    if block.label == LABEL then
      rex.call("block.close", { session_id = ctx.session_id, block_id = block.block_id })
      closed = closed + 1
    end
  end
  if closed > 0 then return { closed = closed } end

  local panel = offers_block() and { flavor = BLOCK, label = LABEL }
    or { flavor = TERMINAL, label = LABEL, options = { command = panel_command(), cwd = "" } }
  local opened = rex.call("session.new_split", {
    session_id = ctx.session_id,
    anchor_id = tiled_block(window, GITHUB) or root_of(window) or ctx.block_id,
    direction = "vertical",
    side = "after",
    ratio = 1 - HEIGHT,
    focus = false,
    layout = { block = panel },
  })
  return { opened = opened.block_ids and opened.block_ids[1] }
end

rex.action({
  name = "mcc_usage",
  title = "mcc Usage Panel",
  description = "Show or hide the 5-hour and weekly Claude Code usage of every mcc account.",
  category = "mcc",
  keywords = "mcc claude usage limit quota account 5h weekly",
  run = toggle,
})
