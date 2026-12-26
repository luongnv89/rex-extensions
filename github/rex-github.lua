-- rex-github: the current repo's open pull requests and issues, in a side pane of Rex.
--
-- Load it from init.lua, then bind a key to its action:
--
--   dofile("/path/to/rex-extensions/github/rex-github.lua")
--   rex.bind("cmd+shift+g", "github_panel")
--
-- The action opens the panel on the right of the focused pane's tab, about as wide
-- as Rex's sidebar, or closes it when that tab already has one. A panel is the block
-- labelled "rex-github", so no state is kept anywhere to find it again.
--
-- With Rex Server 1.1, the panel can be a block Rex draws itself instead of a terminal
-- (experimental). Ask for it before the dofile:
--
--   rex_github = { block = true }
--
-- A session whose server doesn't offer the block gets the terminal panel.

local LABEL = "rex-github"
local TERMINAL = "com.superlogical.terminal.shell"
-- The panel's width in columns: about Rex's sidebar (291pt at 8pt a column).
local COLUMNS = 36
-- Its share of the tab when the tab's width in columns can't be read, and the
-- most and least it takes of a tab, so neither side gets too narrow to use.
local WIDTH, MOST, LEAST = 0.33, 0.5, 0.15

-- This file's folder: panel.js sits next to it.
local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/[^/]*$") or "."
local PANEL = here .. "/panel.js"

-- The block rex_github_block.lua declares.
local BLOCK = "com.luongnv.github.panel"
local wants_block = type(rex_github) == "table" and rex_github.block == true

-- Rex finds a plugin's module only through package.path. rex.plugin came with 1.1.
if wants_block and rex.plugin then
  local path = package.path
  package.path = here .. "/?.lua;" .. path
  rex.plugin({ name = "rex-github", module = "rex_github_block", settings = { helper = here .. "/block-helper.js" } })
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

-- The start of the command that runs panel.js. Rex runs it on the machine of the
-- server holding the session, which can be a remote host where PANEL, a path of
-- this machine, doesn't exist (#12). So a PANEL under $HOME is found under that
-- machine's $HOME: the extension must sit at the same $HOME-relative path there.
-- The relative path goes to sh as an argument, never into its script.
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

-- The tiled layer's root: a whole-tab split puts the panel at the tab's right edge.
local function root_of(window)
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" and layer.layout then
      local node = layer.layout
      return (node.split and node.split.split_id) or node.block_id
    end
  end
  return nil
end

-- The working directory of the program in a terminal block, or nil.
local function cwd_of(session_id, block_id)
  local ok, proc = pcall(rex.call, "block.method", { session_id = session_id, block_id = block_id, method = "process", args = {} })
  if not ok or type(proc) ~= "table" then return nil end
  local fg, child = proc.foreground or {}, proc.child or {}
  return fg.cwd or child.cwd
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
local function share(ctx, window)
  local ok, size = pcall(rex.call, "block.method", { session_id = ctx.session_id, block_id = ctx.block_id, method = "size", args = {} })
  if not ok or type(size) ~= "table" or not size.columns or size.columns <= 0 then return WIDTH end
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" then
      local rect = rect_of(layer.layout, ctx.block_id)
      if rect and rect[3] and rect[3] > 0 then
        local tab = size.columns / rect[3]
        return math.max(LEAST, math.min(MOST, COLUMNS / tab))
      end
    end
  end
  return WIDTH
end

local function toggle(ctx)
  local view = rex.call("session.view", { session_id = ctx.session_id })
  local window, blocks = find_window(view, ctx.block_id)
  if not window then error("rex-github: no window holds the focused block") end

  local closed = 0
  for _, block in ipairs(blocks) do
    if block.label == LABEL then
      rex.call("block.close", { session_id = ctx.session_id, block_id = block.block_id })
      closed = closed + 1
    end
  end
  if closed > 0 then return { closed = closed } end

  local cwd = cwd_of(ctx.session_id, ctx.block_id)
  local panel
  if offers_block() then
    panel = { flavor = BLOCK, label = LABEL, options = { target = ctx.block_id, cwd = cwd } }
  else
    local command = panel_command()
    table.insert(command, "--target")
    table.insert(command, ctx.block_id)
    if cwd then
      table.insert(command, "--cwd")
      table.insert(command, cwd)
    end
    panel = { flavor = TERMINAL, label = LABEL, options = { command = command, cwd = cwd or "" } }
  end
  local ratio = 1 - share(ctx, window)
  local opened = rex.call("session.new_split", {
    session_id = ctx.session_id,
    anchor_id = root_of(window) or ctx.block_id,
    direction = "horizontal",
    side = "after",
    ratio = ratio,
    focus = true,
    layout = { block = panel },
  })
  -- Rex's app may even out the tab's splits right after: panel.js then fits its
  -- own width.
  return { opened = opened.block_ids and opened.block_ids[1] }
end

rex.action({
  name = "github_panel",
  title = "PR and Issue Panel",
  description = "Show or hide the open pull requests and issues of the repo you're in.",
  category = "GitHub",
  keywords = "github gitlab pull request merge issue pr mr",
  run = toggle,
})
