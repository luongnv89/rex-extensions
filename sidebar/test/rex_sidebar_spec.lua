-- Tests for rex-sidebar.lua with a stand-in rex, run by lua.test.js with a plain
-- Lua 5.1: lua rex_sidebar_spec.lua MODULE DIR (REX_SIDEBAR_STATE=DIR)
local MODULE, DIR = arg[1], arg[2]
local failures, count = 0, 0
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, tostring(got), tostring(want)))
  end
end
local function exists(name) local f = io.open(DIR .. "/" .. name) if f then f:close() end return f ~= nil end
local function touch(name, text) local f = io.open(DIR .. "/" .. name, "w") f:write(text or "") f:close() end
local function cat(name) local f = io.open(DIR .. "/" .. name) if not f then return nil end local text = f:read("*a") f:close() return text end
local function reset() os.remove(DIR .. "/off") os.remove(DIR .. "/watcher.pid") end

-- ps answers with the command line of the pids in alive. exec.start fails with
-- fail_start when it's set.
local alive, started, action, fail_start
local function load(args)
  action = nil
  rex = {
    args = args,
    log = function() end,
    json = { encode = function(v)
      return "state=" .. v.state .. " owner=" .. v.owner .. (v.hosts and " hosts=" .. table.concat(v.hosts, ",") .. " rex=" .. v.rex or "")
    end },
    action = function(spec) action = spec end,
    exec = setmetatable({ start = function(argv, opts)
      if fail_start then return nil, fail_start end
      started[#started + 1] = argv
      local pid = 100 + #started
      alive[pid] = table.concat(argv, " ")
      return { pid = pid, detached = opts.detach }
    end }, { __call = function(_, argv)
      if argv[1] == "ps" then
        local line = alive[tonumber(argv[4])]
        return { ok = line ~= nil, stdout = line or "" }
      end
      return { ok = true, stdout = "/bin/rex\n" }
    end }),
  }
  dofile(MODULE)
end
local function fresh() reset() alive, started = {}, {} end

-- install.js sets it for `rex config check`, which runs init.lua.
if os.getenv("REX_SIDEBAR_NO_START") == "1" then
  fresh()
  load(nil)
  eq(#started, 0, "REX_SIDEBAR_NO_START keeps the watcher from starting")
  eq(action ~= nil, true, "and the action is still there")
  if failures > 0 then os.exit(1) end
  print("2 checks passed")
  return
end

fresh()
load(nil)
eq(#started, 1, "loading it from init.lua starts the watcher")
eq(started[1][2] .. " " .. started[1][4] .. " " .. started[1][5], "do --all --args", "for every session")
local f = io.open(DIR .. "/owner")
local owner = f:read("*a")
f:close()
eq(started[1][6], "state=" .. DIR .. " owner=" .. owner, "with its state folder, and the token that makes it the one that may set labels")
eq(started[1][3]:match("[^/]+$"), "watcher.lua", "the watcher")
eq(action.name, "sidebar_labels", "the action install.js binds")
load(nil)
eq(#started, 2, "a config reload starts one that takes over")
eq(started[2][6] ~= started[1][6], true, "with a token of its own")
alive[102] = "vim notes.txt"
eq(action.run().on, true, "a reused pid isn't the watcher, so the action starts it")
eq(#started, 3, "again")

fresh()
rex_sidebar = { hosts = { "devbox", "gpu" } }
load(nil)
eq(started[1][6]:match(" hosts=.*"), " hosts=devbox,gpu rex=/bin/rex", "with the hosts init.lua names")
rex_sidebar = nil

fresh()
load({ file = "init.lua" })
eq(#started, 0, "a rex do script doesn't start it")
eq(action ~= nil, true, "but has its action")

fresh()
load(nil)
eq(action.run().on, false, "the action turns a running watcher off")
eq(exists("off"), true, "through the off file")
eq(action.run().on, true, "and on again")
eq(exists("off"), false, "which takes the off file away")
eq(#started, 2, "and starts one that takes over from the one turned off")
action.run()
alive = {}
load(nil)
eq(#started, 2, "off is remembered across restarts")
eq(action.run().on, true, "on after a restart")
eq(#started, 3, "starts it")
alive = {}
eq(action.run().on, true, "the action restarts a watcher that died")
eq(#started, 4, "with a new process")

-- install.js --remove stops the watcher with the off file and an owner token of its own. When
-- it keeps the extension, it takes the off file away and reloads the config.
fresh()
load(nil)
touch("off")
touch("owner", "r1")
load(nil)
eq(#started, 1, "a reload while --remove works starts nothing")
os.remove(DIR .. "/off")
load(nil)
eq(#started, 2, "the reload after a --remove that kept the extension starts the watcher again")
eq(cat("owner"):match("^w") ~= nil, true, "with a new token in place of --remove's")
eq(started[2][6], "state=" .. DIR .. " owner=" .. cat("owner"), "which is the watcher's own")

-- rex.log has no effect in init.lua, so a failed start at load is kept in the
-- error file instead.
fresh()
fail_start = "no such file"
load(nil)
eq(cat("error"), "rex-sidebar: can't start the watcher: no such file\n", "a failed start at load leaves its reason in the error file")
load({ file = "init.lua" })
eq(exists("error"), true, "which a rex do script leaves alone")
fail_start = nil
load(nil)
eq(exists("error"), false, "and a start that works takes away")
fresh()
fail_start = "no such file"
load(nil)
fail_start = nil
eq(action.run().on, true, "the action starts it after a failed load")
eq(exists("error"), false, "and takes the error file away too")

-- A folder it can't write leaves no error file, but the load still doesn't fail.
fresh()
os.remove(DIR .. "/error")
os.remove(DIR .. "/owner")
os.execute("chmod 500 '" .. DIR .. "'")
-- Root writes anyway; then there's nothing to check.
local probe = io.open(DIR .. "/probe", "w")
if probe then
  probe:close()
  os.execute("chmod 700 '" .. DIR .. "'")
  os.remove(DIR .. "/probe")
else
  local loaded = pcall(load, nil)
  os.execute("chmod 700 '" .. DIR .. "'")
  eq(loaded, true, "a failed start in a folder it can't write doesn't stop the load")
  eq(#started, 0, "and starts nothing")
  eq(exists("error"), false, "and leaves no error file")
end

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
