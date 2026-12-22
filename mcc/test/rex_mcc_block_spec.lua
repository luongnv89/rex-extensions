-- Tests for rex_mcc_block.lua, run by block.test.js with a plain Lua 5.1:
--   lua rex_mcc_block_spec.lua MODULE
-- against a stand-in for Rex 1.1's block API: callbacks that wait are coroutines.
local MODULE = arg[1]
local failures, count = 0, 0
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, tostring(got), tostring(want)))
  end
end

local queue, helpers, now, calls, path_tries, start_error = {}, {}, 0, {}, 0, nil
local Type
local function later(fn) queue[#queue + 1] = coroutine.create(fn) end
local function run()
  while #queue > 0 do
    local co = table.remove(queue, 1)
    local ok, err = coroutine.resume(co)
    if not ok then error(err, 0) end
  end
end

-- JSON stays a Lua table here: encode keeps it under a number, decode looks it up.
local texts = {}
local function encode(v) texts[#texts + 1] = v; return "#" .. #texts end
local function decode(s) return texts[tonumber(s:match("#(%d+)"))] end

rex = {
  settings = { helper = "/ext/block-helper.js" },
  block_type = function(spec) Type = { name = spec.name, keys = {}, on = {}, methods = {} }; return Type end,
  after = function(_, fn) later(fn) end,
  sleep = function(s) now = now + s end,
  log = function() end,
  time = { monotonic = function() return now end },
  json = { encode = encode, decode = decode },
  tui = { style = function(f) return function(text) return { text = text, fields = f } end end },
  session = setmetatable({}, { __index = function(_, method)
    return function(args) calls[#calls + 1] = { method, args }; return { session_id = "session:s" } end
  end }),
  block = function(id) return { process = function(_, args) calls[#calls + 1] = { "process", id, args }; return { cwd = "/x" } end } end,
  exec = {
    login_path = function() path_tries = path_tries + 1; if path_tries < 3 then return nil, "not ready" end; return "/opt/bin" end,
    start = function(argv, opts)
      if start_error then return nil, start_error end
      local h = { argv = argv, opts = opts, sent = {} }
      local co
      function h:write(s) self.sent[#self.sent + 1] = decode(s) end
      function h:wait() co = coroutine.running(); coroutine.yield() end
      function h:exit() self.done = true; queue[#queue + 1] = co end
      function h:close_stdin() self.closed = true; self:exit() end
      function h:say(m) opts.stdout(encode(m) .. "\n") end
      helpers[#helpers + 1] = h
      return h
    end,
  },
}
dofile(MODULE)

-- A block of the declared type, as Rex makes one, and one draw of it.
local function make(id)
  local self = setmetatable({ id = id, state = {}, redraws = 0 }, { __index = function(_, k)
    if k == "after" then return function(b, _, fn) later(function() fn(b) end) end end
    if k == "redraw" then return function(b) b.redraws = b.redraws + 1 end end
    return Type[k]
  end })
  self:create()
  return self
end
local function draw(self, width, height)
  local out = {}
  self:draw({ width = width, height = height, print = function(_, _, y, ...)
    local s = ""
    for _, p in ipairs({ ... }) do s = s .. (type(p) == "table" and p.text or p) end
    out[y] = s
  end })
  return out
end
local function last(h) return h.sent[#h.sent] end

-- Opening: the helper starts once, with the login PATH once Rex has it.
local a = make("block:a")
run()
eq(#helpers, 1, "the first block starts the helper")
local h = helpers[1]
eq(table.concat(h.argv, " "), "node /ext/block-helper.js", "its command")
eq(h.opts.env.PATH, "/opt/bin", "the login shell's PATH")
eq(h.opts.timeout, math.huge, "no time limit: Rex's own would end it after 30 seconds")
eq(#h.sent, 0, "nothing opens before the block has a size")
eq(draw(a, 80, 9)[1], " mcc usage  Loading…", "loading")
eq(last(h).type, "open", "the first draw opens the panel")
eq(last(h).columns, 80, "with the block's size")
draw(a, 60, 9)
eq(last(h).type, "resize", "a new size is sent")
local b = make("block:b")
draw(b, 40, 5)
run()
eq(#helpers, 1, "a second block shares the helper")
eq(last(h).id, "block:b", "and opens its own panel")

-- Lines, cut anywhere on their way, end up on the right block.
local line = encode({ id = "block:a", lines = { { " x ", { "81%", "33" } }, {} }, details = true })
h.opts.stdout(line:sub(1, 1))
h.opts.stdout(line:sub(2) .. "\n")
eq(draw(a, 60, 9)[1], " x 81%", "a line of plain and styled pieces")
eq(a.state.details, true, "the view is saved with the block")
eq(b.lines, nil, "the other block's lines are its own")

-- Keys, mouse and methods.
Type.keys.d(a)
eq(last(h).key, "d", "a key")
Type.keys.up(a)
eq(last(h).key, "\27[A", "an arrow, as panel.js reads it")
Type.on.mouse(a, { kind = "press", button = "left", x = 3, y = 1 })
eq(last(h).x, 2, "a click counts cells from 0")
eq(last(h).y, 0, "in both directions")
local before = #h.sent
Type.on.mouse(a, { kind = "release", button = "left", x = 3, y = 1 })
Type.on.mouse(a, { kind = "press", button = "right", x = 3, y = 1 })
eq(#h.sent, before, "a release or another button does nothing")
Type.on.mouse(a, { kind = "wheel", dy = -1, x = 1, y = 1 })
eq(last(h).dy, -1, "the wheel")
eq(Type.methods.refresh.run(a).ok, true, "refresh")
eq(last(h).type, "refresh", "refresh reaches the panel")

-- A burst of events is one look.
before = #h.sent
Type.on["terminal.pwd_changed"](a)
Type.on.session_view_changed(a)
run()
eq(#h.sent, before + 1, "two events, one look")
eq(last(h).type, "look", "look")

-- Rex's API, called for the panel.
h:say({ id = "block:a", call = "session.view", args = {}, n = 7 })
run()
eq(calls[#calls][1], "view", "session.view goes to the block's session")
eq(last(h).n, 7, "the answer names its call")
eq(last(h).result.session_id, "session:s", "and has the result")
h:say({ id = "block:a", call = "block.method", args = { block_id = "block:z", method = "process", args = {} }, n = 8 })
run()
eq(calls[#calls][2], "block:z", "another block's method")
before = #calls
h:say({ id = "block:a", call = "block.method", args = { block_id = "block:a", method = "size", args = {} }, n = 9 })
run()
eq(#calls, before, "a block can't call itself")
eq(last(h).result.rows, 9, "so its size is the one it was drawn at")

-- A panel that crashed says why, and r starts it again.
h:say({ id = "block:a", error = "Error: broke" })
eq(draw(a, 60, 9)[2], " Error: broke", "a crash is shown")
Type.keys.r(a)
eq(last(h).type, "open", "r opens it again")
eq(last(h).details, true, "in the view it had")

-- A helper that dies is started again, and every block reopened.
h:exit()
run()
eq(#helpers, 2, "a new helper")
eq(#helpers[2].sent, 2, "both blocks are reopened")

-- Closing the last block ends the helper; one opened before it's gone gets another.
Type.close(a)
eq(helpers[2].closed, nil, "a block is still open")
Type.close(b)
eq(helpers[2].closed, true, "the last block ends the helper")
local c = make("block:c")
run()
eq(#helpers, 3, "a block opened meanwhile gets a helper")
Type.close(c)
run()
eq(#helpers, 3, "no helper runs with no block open")

-- Without node, it gives up after three tries and says so; r tries again.
start_error = "not found"
local d = make("block:d")
draw(d, 60, 9)
run()
eq(draw(d, 60, 9)[2], " can't run node: not found", "why there's no panel")
start_error = nil
Type.keys.r(d)
run()
eq(#helpers, 4, "r tries again")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
