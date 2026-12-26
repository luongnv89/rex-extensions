-- Tests for rex_github_block.lua, run by block.test.js with a plain Lua 5.1:
--   lua rex_github_block_spec.lua MODULE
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
local printed -- the pieces of the last first row drawn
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
    if method == "missing" then return nil end
    if method == "fails" then return function() return nil, "no luck" end end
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

-- A block of the declared type, as Rex makes one, and one draw of it.
local function make(id)
  local self = setmetatable({ id = id, state = {}, options = { cwd = "/start", target = "block:t" }, redraws = 0 }, { __index = function(_, k)
    if k == "after" then return function(b, _, fn) later(function() fn(b) end) end end
    if k == "redraw" then return function(b) b.redraws = b.redraws + 1 end end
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
    printed = y == 1 and { ... } or printed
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
eq(draw(a, 80, 9)[1], " GitHub  Loading…", "loading")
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
local line = encode({ id = "block:a", lines = { { " x ", { "bug", "1;#d73a4a" }, { "#7", "4;36", "https://x/7" } }, {} } })
h.opts.stdout(line:sub(1, 1))
h.opts.stdout(line:sub(2) .. "\n")
eq(draw(a, 60, 9)[1], " x bug#7", "a line of plain and styled pieces")
eq(printed[2].fields.fg, "#d73a4a", "a color given by its parts")
eq(printed[2].fields.bold, true, "with the other codes")
eq(printed[2].fields.link, nil, "and no link")
eq(printed[3].fields.link, "https://x/7", "a link")
eq(printed[3].fields.underline, true, "underlined")
eq(printed[3].fields.fg, "cyan", "in its color")
eq(b.lines, nil, "the other block's lines are its own")

-- Keys, pastes, mouse and methods.
for name, key in pairs({ s = "s", G = "G", ["?"] = "?", ["/"] = "/", q = "q", up = "\27[A", escape = "\27", enter = "\r", space = " ",
  backspace = "\127", ["shift+tab"] = "\27[Z", ["é"] = "é", ["Đ"] = "Đ", ["ữ"] = "ữ", ["ctrl+t"] = "\20" }) do
  Type.keys[name](a)
  eq(last(h).key, key, "the key " .. name .. ", as panel.js reads it")
end
Type.on.paste(a, { text = "m\ny" })
eq(last(h).type, "paste", "a paste isn't keys")
eq(last(h).text, "m\ny", "and comes whole")
Type.on.mouse(a, { kind = "press", button = "left", x = 3, y = 1 })
eq(last(h).x, 3, "a click, its cells counted from 1")
eq(last(h).y, 1, "in both directions")
local before = #h.sent
Type.on.mouse(a, { kind = "release", button = "left", x = 3, y = 1 })
Type.on.mouse(a, { kind = "press", button = "right", x = 3, y = 1 })
eq(#h.sent, before, "a release or another button does nothing")
Type.on.mouse(a, { kind = "wheel", dy = -1, x = 1, y = 1 })
eq(last(h).dy, -1, "the wheel")
eq(Type.methods.refresh.run(a).ok, true, "refresh")
eq(last(h).type, "refresh", "refresh reaches the panel")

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
h:say({ id = "block:a", call = "session.fails", args = {}, n = 10 })
run()
eq(last(h).result, nil, "a call that failed has no result")
eq(last(h).error, "no luck", "but says why")
h:say({ id = "block:a", call = "session.missing", args = {}, n = 11 })
run()
eq(last(h).error, "this Rex has no session.missing", "as does one this Rex doesn't have")

-- Where the panel is comes back after a restart of the server.
eq(h.sent[1].cwd, "/start", "it opens where the action says")
eq(h.sent[1].target, "block:t", "following that pane")
h:say({ id = "block:a", place = { target = "block:u", cwd = "/moved" } })
eq(a.state.place.cwd, "/moved", "the folder is saved with the block")

-- A panel that crashed says why, and r starts it again.
h:say({ id = "block:a", error = "Error: broke" })
eq(draw(a, 60, 9)[3], " Error: broke", "a crash is shown")
Type.keys.r(a)
eq(last(h).type, "open", "r opens it again")
eq(last(h).cwd, "/moved", "where it was")
eq(last(h).target, "block:u", "following the pane it did")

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
eq(draw(d, 60, 9)[3], " can't run node: not found", "why there's no panel")
start_error = nil
Type.keys.r(d)
run()
eq(#helpers, 4, "r tries again")

-- The error screen's hints are buttons, and nothing else there is.
local g = helpers[4]
local function click(self, x, y) Type.on.mouse(self, { kind = "press", button = "left", x = x, y = y }) end
for _, x in ipairs({ 2, 12 }) do
  g:say({ id = "block:d", error = "Error: broke" })
  eq(draw(d, 60, 9)[2], " r try again · q close", "the hints")
  before = #g.sent
  for _, at in ipairs({ { 1, 2 }, { 13, 2 }, { 15, 2 }, { 23, 2 }, { x, 1 }, { x, 3 } }) do click(d, at[1], at[2]) end
  eq(#g.sent, before, "a click beside the hints does nothing")
  eq(d.closes, nil, "and closes nothing")
  click(d, x, 2)
  eq(last(g).type, "open", "a click on r try again opens the panel, cell " .. x)
end
click(d, 16, 2)
eq(last(g).type, "click", "with a panel, the same cells are the panel's")
eq(d.closes, nil, "and don't close the block")

-- A long reason is wrapped to the pane, whole, between characters; a short pane shows what fits.
for _, why in ipairs({
  "Error: Cannot find module '/Users/you/.config/rex/rex-extensions/github/panel.js'",
  "Error: " .. ("é"):rep(80),
}) do
  g:say({ id = "block:d", error = why })
  local out, text, widest, split = draw(d, 36, 9), "", 0, false
  for y = 3, 9 do
    local row = out[y] or ""
    text = text .. row
    widest = math.max(widest, #row:gsub("[\128-\191]", ""))
    split = split or row:find("^ [\128-\191]") ~= nil
  end
  eq(text:gsub(" ", ""), (why:gsub(" ", "")), "the whole reason is there")
  eq(widest <= 36, true, "no row is wider than the pane")
  eq(split, false, "no character is cut in two")
  eq(out[2], " r try again · q close", "the hints keep their row")
  for height = 1, 4 do
    local lowest = 0
    for y in pairs(draw(d, 36, height)) do lowest = math.max(lowest, y) end
    eq(lowest, height, "nothing is drawn below a pane " .. height .. " high")
  end
end
g:say({ id = "block:d", error = "Error: Cannot find module 'x'" })
eq(draw(d, 27, 9)[3], " Error: Cannot find module", "a row is cut at a space, which can be just past it")
eq(draw(d, 27, 9)[4], " 'x'", "and the next starts with the word")

-- Refresh without a panel starts it again, and says it did no more. Other keys and pastes are dropped.
g:say({ id = "block:d", error = "Error: broke" })
before = #g.sent
Type.keys.m(d)
Type.on.paste(d, { text = "x" })
eq(#g.sent, before, "a key or a paste with no panel to get it")
eq(Type.methods.refresh.run(d).ok, false, "refresh has no panel to reach")
eq(#g.sent, before + 1, "so it sends one thing")
eq(last(g).type, "open", "which opens the panel again")
eq(Type.methods.refresh.run(d).ok, true, "and then it works")
eq(last(g).type, "refresh", "and reaches it")

-- Each way to close closes the pane, not only the panel behind it.
-- q is the panel's while there is one, as it also leaves a menu or is typed in a field.
local e = make("block:e")
Type.keys.q(e)
eq(e.closes, nil, "q goes to the panel")
eq(last(g).key, "q", "which says what it does")
g:say({ id = "block:e", error = "Error: broke" })
Type.keys.q(e)
eq(e.closes, 1, "with no panel, q closes the block")
e = make("block:e")
Type.keys["ctrl+c"](e)
eq(e.closes, 1, "ctrl+c closes the block")
e = make("block:e")
g:say({ id = "block:e", quit = true })
run()
eq(e.closes, 1, "a panel that quit closes the block")
for _, x in ipairs({ 16, 22 }) do
  e = make("block:e")
  g:say({ id = "block:e", error = "Error: broke" })
  click(e, x, 2)
  eq(e.closes, 1, "a click on q close closes the block, cell " .. x)
end

-- With no helper, refresh starts one.
start_error = "not found"
g:exit()
run()
eq(Type.methods.refresh.run(d).ok, false, "refresh without a helper")
start_error = nil
run()
eq(#helpers, 5, "starts one")
eq(last(helpers[5]).type, "open", "and it opens the panel")
Type.close(d)
run()

-- The last block closes before the helper is up: while Rex reads the PATH, or starts node.
for _, name in ipairs({ "login_path", "start" }) do
  local real, f = rex.exec[name], make("block:f")
  before = #helpers
  rex.exec[name] = function(...)
    rex.exec[name] = real
    Type.close(f)
    return real(...)
  end
  run()
  eq(#helpers - before, name == "start" and 1 or 0, "helpers started when the block closes in " .. name)
  local running = 0
  for _, one in ipairs(helpers) do if not one.done then running = running + 1 end end
  eq(running, 0, "no helper is left when the block closes in " .. name)
  before = #helpers
  f = make("block:f")
  run()
  eq(#helpers, before + 1, "and the next block gets one, after " .. name)
  Type.close(f)
  run()
end

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
