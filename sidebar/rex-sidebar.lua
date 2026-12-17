-- rex-sidebar: changes to Rex's left sidebar. Its first feature names every tab
-- by where it is and what it's doing, so it can be told apart even when the
-- sidebar cuts its title:
--
--   Laptop · skills · Fix the login redirect
--   devbox · api · Upgrade the database driver
--
-- Load it from init.lua, then bind a key to its action:
--
--   dofile("/path/to/rex-extensions/sidebar/rex-sidebar.lua")
--   rex.bind("cmd+shift+l", "sidebar_labels")
--
-- To label the tabs of other Rex hosts too, name them, as rex hosts does, before
-- the dofile:
--
--   rex_sidebar = { hosts = { "devbox" } }
--
-- init.lua is never sent events, so loading this file starts watcher.lua in the
-- background, unless it was turned off. It takes over from one that already runs,
-- so a config reload also loads an updated watcher. The action turns it off,
-- which puts every tab's name back, or on again. Off is remembered across
-- restarts by the off file in STATE.

local HOSTS = type(rex_sidebar) == "table" and rex_sidebar.hosts or {}

local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/[^/]*$") or "."
local WATCHER = here .. "/watcher.lua"
local HOME = os.getenv("HOME") or ""

-- $NAME, or nil when it's unset or empty.
local function env(name)
  local value = os.getenv(name)
  return value ~= "" and value or nil
end

-- Not under XDG_STATE_HOME: the Rex app's server doesn't see what a shell exports,
-- and install.js --remove, run from one, has to find the same folder.
local STATE = env("REX_SIDEBAR_STATE") or HOME .. "/.local/state/rex-sidebar"
local OWNER = STATE .. "/owner"
local PIDFILE = STATE .. "/watcher.pid"
local OFF = STATE .. "/off"
-- Why the watcher didn't start at load: rex.log has no effect in init.lua.
local ERROR = STATE .. "/error"

local function read(path)
  local f = io.open(path, "r")
  if not f then return nil end
  local text = f:read("*a")
  f:close()
  return text
end

local function write(path, text)
  local f = io.open(path, "w")
  if not f then return false end
  f:write(text)
  f:close()
  return true
end

-- The `rex` on PATH, else the one inside the Rex app on macOS: the server may
-- load this file with a PATH that doesn't have it.
local APP_REX = HOME
  .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
local function rex_bin()
  if env("REX_SIDEBAR_REX") then return env("REX_SIDEBAR_REX") end
  local r = rex.exec({ "sh", "-c", "command -v rex" })
  local path = r and r.ok and r.stdout:gsub("%s+$", "") or ""
  if path ~= "" then return path end
  if read(APP_REX) then return APP_REX end
  return "rex"
end

-- Whether the watcher in the pid file still runs, for the action to tell on from dead. The command line is checked
-- too, so a reused pid doesn't count.
local function running()
  local pid = tonumber(read(PIDFILE) or "")
  if not pid then return false end
  local r = rex.exec({ "ps", "-ww", "-p", tostring(pid), "-o", "command=" })
  return r and r.ok and r.stdout:find(WATCHER, 1, true) ~= nil
end

local function start()
  rex.exec({ "mkdir", "-p", STATE })
  -- A new token: a watcher that still runs with another one exits (see watcher.lua).
  local owner = "w" .. os.time() .. tostring({}):gsub("%W", "")
  if not write(OWNER, owner) then return nil, "can't write " .. OWNER end
  local bin = rex_bin()
  local args = { state = STATE, owner = owner }
  if #HOSTS > 0 then args.hosts, args.rex = HOSTS, bin end
  local argv = { bin, "do", WATCHER, "--all", "--args", rex.json.encode(args) }
  local h, err = rex.exec.start(argv, { detach = true, cwd = here, stdout = false, stderr = false })
  if not h then return nil, tostring(err) end
  write(PIDFILE, tostring(h.pid))
  os.remove(ERROR)
  return true
end

local function toggle()
  if running() and not read(OFF) then
    if not write(OFF, "") then error("rex-sidebar: can't write " .. OFF, 0) end
    return { on = false }
  end
  -- Off, or the watcher died.
  os.remove(OFF)
  local ok, err = start()
  if not ok then error("rex-sidebar: can't start the watcher: " .. err, 0) end
  return { on = true }
end

rex.action({
  name = "sidebar_labels",
  title = "Sidebar Labels",
  description = "Show or hide each tab's machine and folder before its title in the sidebar.",
  category = "Sidebar",
  keywords = "sidebar tab session machine host folder project directory title name label",
  run = toggle,
})

-- At load, start the watcher unless it was turned off. A script
-- run with rex do (install.js reads the config with one) has rex.args and skips
-- it; `rex config check` hasn't, so install.js sets REX_SIDEBAR_NO_START for it.
if rex.args == nil and not env("REX_SIDEBAR_NO_START") and not read(OFF) then
  local ok, err = start()
  -- When STATE can't be written this can't be either; the action still says why.
  if not ok then write(ERROR, "rex-sidebar: can't start the watcher: " .. err .. "\n") end
end
