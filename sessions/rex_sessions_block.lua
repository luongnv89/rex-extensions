-- rex-sessions as a Rex block: the Claude Code sessions of a project, drawn by Rex itself.
--
-- Needs Rex Server 1.1, whose Lua block API is experimental. rex-sessions.lua declares this
-- file as a plugin, and Rex runs it in a process of its own.
--
-- What to show comes from helper.js, which reads the sessions and runs the actions. This
-- file draws the lines it sends, and sends it keys, clicks and sizes.

local HELPER = (rex.settings or {}).helper
-- A helper that ends sooner than this many seconds has failed; after TRIES in a row, stop.
local HEALTHY = 30
local TRIES = 3

local Sessions = rex.block_type({
  name = "com.luongnv.sessions.table",
  title = "Claude Code Sessions",
  description = "The Claude Code sessions of a project, from every mcc profile: find, resume, fork or delete one.",
  options = { type = "object", properties = { folder = { type = "string", description = "A folder of the project." } } },
})

local blocks = {} -- the open blocks, by ID
local helper      -- the running helper.js, or nil
local working = false
local ended       -- the helper close() told to end, or nil
local problem     -- why there's no helper, or nil

-- ── Helper ──────────────────────────────────────────────────────────────────

local function send(self, message)
  message.id = self.id
  if helper then helper:write(rex.json.encode(message) .. "\n") end
end

local function folder_of(self) return (self.options or {}).folder or os.getenv("HOME") or "/" end

-- Starts the block's view. Nothing to do before the block has a size: draw() calls it then.
local function open(self)
  if not self.columns then return end
  send(self, { type = "open", columns = self.columns, rows = self.rows, folder = folder_of(self), state = self.state.view })
end

local function receive(message)
  local self = blocks[message.id]
  if not self then return end
  if message.quit then
    self:after(0, function(block) block:close() end)
  elseif message.copy then
    self:after(0, function(block) block:copy(message.copy) end)
  elseif message.ask then
    -- One prompt at a time: the block hears nothing else until it's answered.
    self:after(0, function(block)
      send(block, { type = "answer", text = block:input(message.ask) })
    end)
  elseif message.roots then
    self.roots = message.roots
  elseif message.lines then
    self.lines = message.lines
    -- Saved with the block, so the view is the same after a server restart.
    local state = rex.json.encode(message.state)
    if state ~= self.saved then self.saved, self.state.view = state, message.state end
    self:redraw()
  end
end

-- Your login shell's PATH, which has node and mcc: the server's own can be shorter.
-- Rex may still be reading it just after it starts.
local function login_path()
  for _ = 1, 20 do
    local path = rex.exec.login_path()
    if path then return path end
    rex.sleep(0.25)
  end
  return nil
end

local function redraw_all()
  for _, block in pairs(blocks) do block:redraw() end
end

-- Ends the helper. work() sees by `ended` that it didn't fail.
local function stop()
  ended = helper
  helper:close_stdin()
end

-- Keeps block-helper.js running while a block is open. Rex ends a command with the
-- callback that started it, so this callback waits for as long as the helper runs.
local function work()
  local failures = 0
  while next(blocks) do
    -- The last block can close during either wait: here, or while the helper starts.
    local path = login_path()
    if not next(blocks) then break end
    local started = rex.time.monotonic()
    local rest = "" -- output can stop anywhere in a line
    local complaint = ""
    local handle, err = rex.exec.start({ "node", HELPER }, {
      timeout = math.huge, -- in a plugin, Rex stops a command after 30 seconds otherwise
      stdin = true,
      env = { PATH = path },
      stdout = function(piece)
        rest = rest .. piece
        while true do
          local line, after = rest:match("^([^\n]*)\n(.*)$")
          if not line then break end
          rest = after
          local message = rex.json.decode(line)
          if type(message) == "table" then receive(message) end
        end
      end,
      stderr = function(piece) complaint = (complaint .. piece):sub(-2000) end,
    })
    if handle then
      helper, problem = handle, nil
      if not next(blocks) then stop() end
      for _, block in pairs(blocks) do open(block) end
      redraw_all()
      handle:wait()
      helper = nil
    end
    -- With no block left, close() ended it. A block opened since gets a new helper at once.
    if handle and handle == ended then
      ended = nil
    else
      failures = rex.time.monotonic() - started > HEALTHY and 1 or failures + 1
      problem = err and ("can't run node: " .. tostring(err)) or complaint:match("[^\n]*Error[^\n]*") or "the panel's helper ended"
      redraw_all()
      if failures >= TRIES then break end
      rex.sleep(failures)
    end
  end
  working = false
end

local function ensure_helper()
  if working then return end
  working, problem = true, nil
  rex.after(0, work)
end

-- Whether the helper is there to get a message.
local function live() return helper ~= nil end

-- Why the block shows an error instead of its sessions, or nil.
local function trouble() return not helper and problem or nil end

-- ── Block ───────────────────────────────────────────────────────────────────

function Sessions:create()
  blocks[self.id] = self
  ensure_helper()
end

function Sessions:close()
  send(self, { type = "close" })
  blocks[self.id] = nil
  if not next(blocks) and helper then stop() end
end

-- The styles of view.js's SGR codes.
local FIELDS = {
  ["1"] = { "bold", true }, ["7"] = { "reverse", true },
  ["31"] = { "fg", "red" }, ["32"] = { "fg", "green" }, ["33"] = { "fg", "yellow" },
  ["35"] = { "fg", "magenta" }, ["36"] = { "fg", "cyan" }, ["90"] = { "fg", "bright_black" },
}
local styles = {}
local function style(codes)
  if not styles[codes] then
    local fields = {}
    for code in codes:gmatch("%d+") do
      local field = FIELDS[code]
      if field then fields[field[1]] = field[2] end
    end
    styles[codes] = rex.tui.style(fields)
  end
  return styles[codes]
end

-- The rows `text` takes at `width` characters: cut at a space when a row has one, else
-- anywhere, as in a long path.
local function wrap(text, width)
  local chars, rows, first = {}, {}, 1
  for char in text:gmatch(".[\128-\191]*") do chars[#chars + 1] = char end -- whole UTF-8 characters
  while first <= #chars do
    local last = math.min(first + math.max(width, 1) - 1, #chars)
    if last < #chars then
      for i = last + 1, first + 1, -1 do
        if chars[i] == " " then last = i; break end
      end
    end
    rows[#rows + 1] = table.concat(chars, "", first, last):gsub(" $", "")
    first = last + 1
  end
  return rows
end

function Sessions:draw(frame)
  if frame.width ~= self.columns or frame.height ~= self.rows then
    local first = not self.columns
    self.columns, self.rows = frame.width, frame.height
    if first then open(self) else send(self, { type = "resize", columns = self.columns, rows = self.rows }) end
  end
  local why = trouble()
  if why then
    frame:print(1, 1, style("1")(" Claude Code sessions"))
    -- Above the reason, so a long one never pushes them out. on.mouse knows where they are.
    if frame.height >= 2 then frame:print(1, 2, style("90")(" r try again · q close")) end
    for i, row in ipairs(wrap(why, frame.width - 1)) do
      if i + 2 > frame.height then break end
      frame:print(1, i + 2, " ", style("31")(row))
    end
    return
  end
  if not self.lines then
    frame:print(1, 1, style("1")(" Claude Code sessions"), style("90")("  Loading…"))
    return
  end
  for y, line in ipairs(self.lines) do
    local pieces = {}
    for i, piece in ipairs(line) do
      pieces[i] = type(piece) == "table" and style(piece[2])(piece[1]) or piece
    end
    if y <= frame.height and #pieces > 0 then frame:print(1, y, unpack(pieces)) end
  end
end

-- ── Input ───────────────────────────────────────────────────────────────────

local KEYS = "a b c d e f g h i j k l m n o p r s t u v w x y z 0 1 2 3 4 5 6 7 8 9 / "
  .. "up down left right pageup pagedown home end enter space tab shift+tab backspace escape"
for name in KEYS:gmatch("%S+") do
  Sessions.keys[name] = function(self)
    if name == "r" and not live() then ensure_helper() else send(self, { type = "key", key = name }) end
  end
end
-- Closes the block even when the helper doesn't answer.
Sessions.keys.q = function(self) self:close() end
Sessions.keys["ctrl+c"] = Sessions.keys.q

Sessions.on.mouse = function(self, event)
  if event.kind == "wheel" then
    if event.dy and event.dy ~= 0 then send(self, { type = "wheel", dy = event.dy }) end
  elseif event.kind == "press" and event.button == "left" then
    if trouble() then
      -- Only the two keys the error names, by their cells.
      if event.y == 2 and event.x >= 2 and event.x <= 12 then Sessions.keys.r(self)
      elseif event.y == 2 and event.x >= 16 and event.x <= 22 then Sessions.keys.q(self) end
      return
    end
    send(self, { type = "click", x = event.x - 1, y = event.y - 1 })
  end
end

-- ── Methods ─────────────────────────────────────────────────────────────────

-- What rex-sessions.lua asks to find the block that shows a project.
Sessions.methods.folders = {
  description = "The folders of the project the block shows: the one it was opened for, and the project's worktrees.",
  run = function(self)
    local folders = { folder_of(self) }
    for _, root in ipairs(self.roots or {}) do folders[#folders + 1] = root end
    return { folders = folders }
  end,
}
Sessions.methods.refresh = {
  title = "Refresh Claude Code Sessions",
  description = "Read the sessions again, as the block's Refresh button does.",
  run = function(self)
    local ok = live()
    if ok then send(self, { type = "refresh" }) else ensure_helper() end
    return { ok = ok }
  end,
}
