-- rex-mcc as a Rex block: the mcc usage panel drawn by Rex itself, with no terminal.
--
-- Needs Rex Server 1.1, whose Lua block API is experimental. rex-mcc.lua declares this
-- file as a plugin when init.lua asks for it (`rex_mcc = { block = true }`), and Rex
-- runs it in a process of its own.
--
-- What to show comes from panel.js, the same one the terminal panel runs, through
-- block-helper.js. This file draws the lines it sends and sends it keys, clicks and sizes.

local HELPER = (rex.settings or {}).helper
-- A helper that ends sooner than this many seconds has failed; after TRIES in a row, stop.
local HEALTHY = 30
local TRIES = 3

local Usage = rex.block_type({
  name = "com.luongnv.mcc.usage",
  title = "mcc Usage",
  description = "The 5-hour and weekly Claude Code usage of every mcc account, and this machine's stats.",
})

local blocks = {} -- the open blocks, by ID
local helper      -- the running block-helper.js, or nil
local working = false
local ended       -- the helper close() told to end, or nil
local problem     -- why there's no helper, or nil

-- ── Helper ──────────────────────────────────────────────────────────────────

local function send(self, message)
  message.id = self.id
  if helper then helper:write(rex.json.encode(message) .. "\n") end
end

-- Starts the block's panel. Nothing to do before the block has a size: draw() calls it then.
local function open(self)
  if not self.columns then return end
  self.failed = nil
  send(self, { type = "open", columns = self.columns, rows = self.rows, details = self.state.details or false })
end

-- Calls Rex's API for the panel: `session.*` on the block's own session, or a method of
-- a block in it. A plain rex.call won't do: its connection isn't attached to the session.
-- A block can't call its own methods, so its size comes from the last draw.
local function call(self, message)
  local args = message.args or {}
  local result, err
  if message.call == "block.method" and args.block_id == self.id then
    result = args.method == "size" and { columns = self.columns, rows = self.rows } or nil
  elseif message.call == "block.method" then
    local block = rex.block(args.block_id)
    result, err = block[args.method](block, args.args or {})
  else
    result, err = rex.session[message.call:match("^session%.(.+)$")](args)
  end
  if err then rex.log("debug", "rex-mcc: " .. message.call .. ": " .. tostring(err)) end
  send(self, { type = "answer", n = message.n, result = result })
end

local function receive(message)
  local self = blocks[message.id]
  if not self then return end
  if message.call then
    self:after(0, function(block) call(block, message) end)
    return
  elseif message.quit then
    self:after(0, function(block) block:close() end)
  elseif message.error then
    self.failed = message.error
  elseif message.lines then
    self.lines = message.lines
    -- Saved with the block, so the view is the same after a server restart.
    if (self.state.details or false) ~= message.details then self.state.details = message.details end
  end
  self:redraw()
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

-- Whether the block's panel is there to get a message.
local function live(self) return helper ~= nil and not self.failed end

-- Why the block shows an error instead of its panel, or nil.
local function trouble(self) return self.failed or (not helper and problem) or nil end

-- Starts a panel that failed again, and the helper when there's none.
local function recover(self)
  ensure_helper()
  open(self)
end

-- ── Block ───────────────────────────────────────────────────────────────────

function Usage:create()
  blocks[self.id] = self
  ensure_helper()
end

function Usage:close()
  send(self, { type = "close" })
  blocks[self.id] = nil
  if not next(blocks) and helper then stop() end
end

-- The styles of panel.js's SGR codes.
local FIELDS = {
  ["1"] = { "bold", true }, ["7"] = { "reverse", true },
  ["30"] = { "fg", "black" }, ["31"] = { "fg", "red" }, ["32"] = { "fg", "green" }, ["33"] = { "fg", "yellow" },
  ["35"] = { "fg", "magenta" }, ["36"] = { "fg", "cyan" }, ["90"] = { "fg", "bright_black" }, ["97"] = { "fg", "bright_white" },
  ["41"] = { "bg", "red" }, ["42"] = { "bg", "green" },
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

function Usage:draw(frame)
  if frame.width ~= self.columns or frame.height ~= self.rows then
    local first = not self.columns
    self.columns, self.rows = frame.width, frame.height
    if first then open(self) else send(self, { type = "resize", columns = self.columns, rows = self.rows }) end
  end
  local why = trouble(self)
  if why then
    frame:print(1, 1, style("1")(" mcc usage"))
    -- Above the reason, so a long one never pushes them out. Usage.on.mouse knows where they are.
    if frame.height >= 2 then frame:print(1, 2, style("90")(" r try again · q close")) end
    for i, row in ipairs(wrap(why, frame.width - 1)) do
      if i + 2 > frame.height then break end
      frame:print(1, i + 2, " ", style("31")(row))
    end
    return
  end
  if not self.lines then
    frame:print(1, 1, style("1")(" mcc usage"), style("90")("  Loading…"))
    return
  end
  for y, line in ipairs(self.lines) do
    local pieces = {}
    for i, span in ipairs(line) do
      pieces[i] = type(span) == "table" and style(span[2])(span[1]) or span
    end
    if y <= frame.height and #pieces > 0 then frame:print(1, y, unpack(pieces)) end
  end
end

-- ── Input ───────────────────────────────────────────────────────────────────

-- Rex's name for each key, and what panel.js reads for it.
local KEYS = {
  r = "r", c = "c", d = "d", j = "j", k = "k", enter = "\r", space = " ", up = "\27[A", down = "\27[B",
}
for name, key in pairs(KEYS) do
  Usage.keys[name] = function(self)
    if name == "r" and not live(self) then
      recover(self)
    else
      send(self, { type = "key", key = key })
    end
  end
end
-- Closes the block even when the panel behind it doesn't answer.
Usage.keys.q = function(self) self:close() end
Usage.keys["ctrl+c"] = Usage.keys.q

Usage.on.mouse = function(self, event)
  if event.kind == "wheel" then
    if event.dy and event.dy ~= 0 then send(self, { type = "wheel", dy = event.dy }) end
  elseif event.kind == "press" and event.button == "left" then
    if trouble(self) then
      -- No panel to click on: only the two keys the error names, by their cells.
      if event.y == 2 and event.x >= 2 and event.x <= 12 then Usage.keys.r(self)
      elseif event.y == 2 and event.x >= 16 and event.x <= 22 then Usage.keys.q(self) end
      return
    end
    send(self, { type = "click", x = event.x - 1, y = event.y - 1 })
  end
end

-- Where you work changed: the panel looks which profile that folder has. Events come in
-- bursts, so it looks once, a moment after the first.
local function look(self)
  if self.looking then return end
  self.looking = true
  self:after(0.3, function(block)
    block.looking = nil
    send(block, { type = "look" })
  end)
end
for _, event in ipairs({ "session_view_changed", "terminal.pwd_changed", "terminal.process_changed" }) do
  Usage.on[event] = look
end

-- ── Methods ─────────────────────────────────────────────────────────────────
-- For `rex block call`, other blocks, and the command palette. `ok` says whether there
-- was a panel to do it: a refresh without one only starts it again, as the r key does.

Usage.methods.refresh = {
  title = "Refresh mcc Usage",
  description = "Look every account's usage up live, as the panel's refresh button does.",
  run = function(self)
    local ok = live(self)
    if ok then send(self, { type = "refresh" }) else recover(self) end
    return { ok = ok }
  end,
}
Usage.methods.toggle = {
  title = "Collapse or Expand mcc Usage",
  description = "Collapse the panel to its title row, or expand it.",
  run = function(self)
    local ok = live(self)
    if ok then send(self, { type = "toggle" }) end
    return { ok = ok }
  end,
}
