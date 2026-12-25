-- Tests for rex_sessions_block.lua, run by lua.test.js with a plain Lua 5.1:
--   lua rex_sessions_block_spec.lua MODULE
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

local queue, helpers, now, path_tries, start_error = {}, {}, 0, 0, nil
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
  settings = { helper = "/ext/helper.js" },
  block_type = function(spec) Type = { name = spec.name, keys = {}, on = {}, methods = {} }; return Type end,
  after = function(_, fn) later(fn) end,
  sleep = function(s) now = now + s end,
  log = function() end,
  time = { monotonic = function() return now end },
  json = { encode = encode, decode = decode },
  tui = { style = function(f) return function(text) return { text = text, fields = f } end end },
  exec = {
    login_path = function() path_tries = path_tries + 1; if path_tries < 3 then return nil, "not ready" end; return "/opt/bin" end,
    start = function(argv, opts)
      if start_error then return nil, start_error end
      local h = { argv = argv, opts = opts, sent = {} }
      local co
      function h:write(s) self.sent[#self.sent + 1] = decode(s) end
      function h:wait() if self.done then return end; co = coroutine.running(); coroutine.yield() end
      function h:exit() self.done = true; if co then queue[#queue + 1] = co end end
      function h:close_stdin() self.closed = true; self:exit() end
      function h:say(m) opts.stdout(encode(m) .. "\n") end
      helpers[#helpers + 1] = h
      return h
    end,
  },
}
dofile(MODULE)

-- A block of the declared type, as Rex makes one, and one draw of it. `asked` and `copied`
-- are what it asked for and copied, and `reply` what is typed in its prompt.
local asked, copied, reply
local function make(id, folder, state)
  local self = setmetatable({ id = id, options = folder and { folder = folder }, state = state or {}, redraws = 0 }, { __index = function(_, k)
    if k == "after" then return function(b, _, fn) later(function() fn(b) end) end end
    if k == "redraw" then return function(b) b.redraws = b.redraws + 1 end end
    if k == "input" then return function(_, ask) asked = ask; return reply end end
    if k == "copy" then return function(_, text) copied = text end end
    -- Rex's own close(), which closes the pane and runs the type's close hook.
    if k == "close" then return function(b) b.closes = (b.closes or 0) + 1; Type.close(b) end end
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
local a = make("block:a", "/work/app", { view = { sort = "cost" } })
run()
eq(#helpers, 1, "the first block starts the helper")
local h = helpers[1]
eq(table.concat(h.argv, " "), "node /ext/helper.js", "its command")
eq(h.opts.env.PATH, "/opt/bin", "the login shell's PATH")
eq(h.opts.timeout, math.huge, "no time limit: Rex's own would end it after 30 seconds")
eq(#h.sent, 0, "nothing opens before the block has a size")
eq(draw(a, 80, 9)[1], " Claude Code sessions  Loading…", "loading")
eq(last(h).type, "open", "the first draw opens the view")
eq(last(h).columns, 80, "with the block's size")
eq(last(h).folder, "/work/app", "for the folder it was opened with")
eq(last(h).state.sort, "cost", "as it was before a restart")
draw(a, 60, 9)
eq(last(h).type, "resize", "a new size is sent")
local b = make("block:b", "/work/other")
draw(b, 40, 5)
run()
eq(#helpers, 1, "a second block shares the helper")
eq(last(h).id, "block:b", "and opens its own view")

-- Lines, cut anywhere on their way, end up on the right block.
local line = encode({ id = "block:a", lines = { { " x ", { "81%", "7;31" } }, {} }, state = { sort = "time" } })
h.opts.stdout(line:sub(1, 1))
h.opts.stdout(line:sub(2) .. "\n")
eq(draw(a, 60, 9)[1], " x 81%", "a line of plain and styled pieces")
eq(a.state.view.sort, "time", "the view is saved with the block")
eq(b.lines, nil, "the other block's lines are its own")

-- Keys, the mouse and the wheel.
for _, key in ipairs({ "down", "enter", "space", "escape", "/", "0", "shift+tab" }) do
  Type.keys[key](a)
  eq(last(h).key, key, "a key goes by its name")
end
Type.on.mouse(a, { kind = "press", button = "left", x = 3, y = 1 })
eq(last(h).x .. "," .. last(h).y, "2,0", "a click counts cells from 0")
local before = #h.sent
Type.on.mouse(a, { kind = "release", button = "left", x = 3, y = 1 })
Type.on.mouse(a, { kind = "press", button = "right", x = 3, y = 1 })
eq(#h.sent, before, "a release or another button does nothing")
Type.on.mouse(a, { kind = "wheel", dy = -1, x = 1, y = 1 })
eq(last(h).dy, -1, "the wheel")

-- What the helper asks the block to do.
h:say({ id = "block:a", copy = "an-id" })
run()
eq(copied, "an-id", "copy")
reply = "typed"
h:say({ id = "block:a", ask = { title = "Search", text = "old" } })
run()
eq(asked.text, "old", "the prompt starts with the text there is")
eq(last(h).type .. " " .. last(h).text, "answer typed", "and its answer goes back")
reply = nil
h:say({ id = "block:a", ask = { title = "Search" } })
run()
eq(last(h).type, "answer", "leaving the prompt is an answer too")
eq(last(h).text, nil, "with no text")

-- Methods: the folders, by which the action finds a project's block, and refresh.
eq(table.concat(Type.methods.folders.run(a).folders, " "), "/work/app", "the folder, before the project is known")
h:say({ id = "block:a", roots = { "/work/app", "/work/tree" } })
eq(table.concat(Type.methods.folders.run(a).folders, " "), "/work/app /work/app /work/tree", "and every folder of the project after")
eq(Type.methods.refresh.run(a).ok, true, "refresh")
eq(last(h).type, "refresh", "refresh reaches the helper")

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
local c = make("block:c", "/c")
run()
eq(#helpers, 3, "a block opened meanwhile gets a helper")
Type.close(c)
run()
eq(#helpers, 3, "no helper runs with no block open")

-- Without node, it gives up after three tries and says so; r tries again, by key and click.
start_error = "not found"
local d = make("block:d", "/d")
draw(d, 60, 9)
run()
local out = draw(d, 60, 9)
eq(out[2], " r try again · q close", "the error's keys")
eq(out[3], " can't run node: not found", "why there are no sessions")
eq(Type.methods.refresh.run(d).ok, false, "refresh says it has no helper")
run()
local function click(self, x, y) Type.on.mouse(self, { kind = "press", button = "left", x = x, y = y }) end
start_error = nil
click(d, 13, 2)
run()
eq(#helpers, 3, "a click beside the keys does nothing")
click(d, 2, 2)
run()
eq(#helpers, 4, "a click on r try again starts it")
eq(last(helpers[4]).type, "open", "and opens the view")
start_error = "not found"
helpers[4]:exit()
run()
start_error = nil
Type.keys.r(d)
run()
eq(#helpers, 5, "so does the r key")

-- Each way to close closes the block, not only what is behind it.
Type.keys.q(d)
eq(d.closes, 1, "q")
run()
local e = make("block:e", "/e")
run()
helpers[#helpers]:say({ id = "block:e", quit = true })
run()
eq(e.closes, 1, "a click on Close, which the helper sees")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
