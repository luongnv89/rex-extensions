-- rex-sidebar watcher: keeps every tab's label as "<machine> · <folder> · <title>",
-- the line Rex's sidebar shows for it. rex-sidebar.lua starts it with
--
--   rex do watcher.lua --all --args '{"state": DIR, "owner": TOKEN}'
--
-- With "hosts": [LABEL, ...] and "rex": PATH it also keeps one more watcher
-- running for each of those Rex hosts, here, connected to that host's server:
--
--   rex -S LABEL do watcher.lua --all --args '{"state": DIR, "owner": TOKEN, "host": LABEL}'
--
-- and stops it by creating DIR/off: the watcher then puts the labels back as
-- they were and exits. mode=restore only puts the labels back.
--
-- DIR/owner holds the token of the watchers that may set labels, one per server. Two
-- on one server would each take the other's labels for names a person gave, so each start
-- writes a new token, and a watcher that finds another's there exits.
--
-- Session labels are never touched: rex -s NAME finds a session by its label.

local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/[^/]*$") or "."
local lib = dofile(here .. "/lib.lua")

local TERMINAL = "com.superlogical.terminal"
local STATE = assert(rex.args.state, "rex-sidebar: pass state=DIR")
local OWNER = STATE .. "/owner"
local OFF = STATE .. "/off"
-- The Rex host this watcher labels, or nil for the server on this machine. Files
-- and commands are this machine's either way.
local HOST = rex.args.host
local NAMES = STATE .. "/tabs" .. (HOST and "-" .. HOST:gsub("[^%w._-]", "_") or "") .. ".json"
local DEBOUNCE = 0.3
-- How long a new watcher waits, so the one it replaces has finished its last tab.
local TAKEOVER = 0.5
-- How long a closed tab is remembered, in seconds: Rex can reopen one, with its ID.
local CLOSED = 3600
-- How often a host whose watcher ended, as when its connection drops, is tried again.
local RETRY = 30

local function read(path)
  local f = io.open(path, "r")
  if not f then return nil end
  local text = f:read("*a")
  f:close()
  return text
end

local function owns() return read(OWNER) == rex.args.owner end

local function call(method, args)
  local result, err = rex.call(method, args)
  if not result and err then rex.log("debug", "rex-sidebar: " .. method .. ": " .. tostring(err)) end
  return result
end

local function block_call(session_id, block_id, method)
  local ok, result = pcall(rex.block.call, TERMINAL, method, { session_id = session_id, block_id = block_id })
  if ok then return result end
  return nil
end

local HERE = HOST or (function()
  local r = rex.exec({ "hostname", "-s" })
  local name = r and r.ok and r.stdout:gsub("%s+$", "") or ""
  return name ~= "" and name or nil
end)()

-- window_id -> { set, was, prefix, name, at, closed }: the first four as
-- lib.given_name describes, at what lib.locate last returned, closed when the tab
-- was. Kept on disk too: IDs and labels outlive this process and the server, and
-- without it a name someone gave a tab couldn't be told from a title after a
-- restart. Nil until the first pass, when the watcher before this one is done.
local tabs
local function load_tabs()
  local ok, saved = pcall(rex.json.decode, read(NAMES) or "{}")
  tabs = ok and type(saved) == "table" and saved or {}
end

local function save()
  local temp = NAMES .. ".tmp"
  local f = io.open(temp, "w")
  if not f then return end
  f:write(next(tabs) and rex.json.encode(tabs) or "{}")
  f:close()
  os.rename(temp, NAMES)
end

-- Whether a block runs on another Rex host than this server's machine, and the
-- label that host has in rex hosts, when it has one.
local own_host, hosts
local function host_of(block)
  if not block.host_id then return false end
  if not own_host then own_host = (call("server.status", {}) or {}).host_id end
  if not own_host or block.host_id == own_host then return false end
  if not (hosts and hosts[block.host_id]) then
    hosts = {}
    for _, h in ipairs((call("hosts.list", {}) or {}).hosts or {}) do
      if h.host_id then hosts[h.host_id] = h.label end
    end
  end
  return true, hosts[block.host_id]
end

-- The terminal a tab is about: the one it last focused, else its first. A panel
-- of these extensions, labelled rex-<name>, says nothing about the tab's work, so
-- focusing one leaves the tab with the terminal it had, as long as it has another.
local shown = {} -- window_id -> block_id
local function focused_terminal(window)
  local focused, before, first, panel
  for _, layer in ipairs(window.layers or {}) do
    for _, block in ipairs(layer.blocks or {}) do
      if block.creator_name == TERMINAL then
        if (block.label or ""):match("^rex%-%l+$") then
          panel = panel or block
        else
          first = first or block
          if block.block_id == window.focused_block_id then focused = block end
          if block.block_id == shown[window.window_id] then before = block end
        end
      end
    end
  end
  local block = focused or before or first or panel
  shown[window.window_id] = block and block.block_id
  return block
end

local function set_label(session_id, window_id, label)
  return call("session.set_window_label", { session_id = session_id, window_id = window_id, label = label })
end

-- A tab's label right now: reading its terminal takes a moment, and someone may
-- have renamed it meanwhile.
local function label_now(session_id, window_id)
  for _, window in ipairs((call("session.view", { session_id = session_id }) or {}).windows or {}) do
    if window.window_id == window_id then return window.label end
  end
  return nil
end

-- The machine in a remote program's command line, else the program's name, which
-- at least says it isn't this machine. On another host, ps here can't see it.
local function machine_from_command(program)
  if HOST then return program.name end
  local r = rex.exec({ "ps", "-ww", "-p", tostring(program.pid), "-o", "command=" })
  return r and r.ok and lib.ssh_host(r.stdout) or program.name
end

local function update_tab(session_id, window)
  local id = window.window_id
  local block = focused_terminal(window)
  if not block then return end
  local title = block_call(session_id, block.block_id, "title") or {}
  local process = block_call(session_id, block.block_id, "process")
  -- Without its process the folder would be missing for a moment: wait for the next event.
  if not process then return end
  local tab = tabs[id]
  local away, host = host_of(block)
  local at = lib.locate({
    title = title,
    pwd = block_call(session_id, block.block_id, "pwd"),
    process = process,
    here = HERE,
    away = away,
    host = host,
  }, tab and tab.at)
  if at.pid and not at.machine then at.machine = machine_from_command(process.foreground) end

  local prefix = lib.prefix(at.machine, at.folder)
  local function wanted(current)
    local name = lib.given_name(tab, current, prefix)
    return lib.label(prefix, name or lib.title(title.title, lib.program(process))), name
  end
  local current = window.label
  local label, name = wanted(current)
  if label ~= current then
    current = label_now(session_id, id)
    if not current then return end
    label, name = wanted(current)
  end
  if label == "" then return end
  if tab and not tab.closed and tab.set == label and current == label and tab.name == name and (tab.at or {}).pid == at.pid then return end
  -- Saved before it's set: a watcher killed in between still knows both labels.
  tabs[id] = { set = label, was = current, prefix = prefix, name = name, at = at }
  save()
  if label ~= current then set_label(session_id, id, label) end
end

local function refresh(session_id)
  if not tabs or read(OFF) then return end
  local view = call("session.view", { session_id = session_id })
  for _, window in ipairs(view and view.windows or {}) do
    if not owns() then return rex.stop(0) end
    update_tab(session_id, window)
  end
end

-- Forget tabs closed a while ago.
local function forget_closed()
  for id, tab in pairs(tabs) do
    if tab.closed and os.time() - tab.closed > CLOSED then tabs[id] = nil end
  end
  save()
end

-- Mark the tabs closed while no watcher ran, and clear the mark of each one open
-- again: Rex reopens a tab with its ID, however long it was closed. Only when every
-- session answered: a tab that just couldn't be read isn't closed.
local function find_closed()
  local list = call("session.list", {})
  if not list then return end
  local open = {}
  for _, s in ipairs(list.sessions or {}) do
    local view = call("session.view", { session_id = s.session_id })
    if not view then return end
    for _, window in ipairs(view.windows or {}) do open[window.window_id] = true end
  end
  for id, tab in pairs(tabs) do
    if open[id] then tab.closed = nil else tab.closed = tab.closed or os.time() end
  end
  forget_closed()
end

-- Put a session's tabs back: the name someone gave each, or Rex's default,
-- which shows the tab's own title again. Returns whether every one went back.
local function restore(session_id)
  local view = call("session.view", { session_id = session_id })
  if not view then return false end
  local done = true
  for _, window in ipairs(view.windows or {}) do
    local tab = tabs[window.window_id]
    if tab then
      local name = lib.given_name(tab, window.label, tab.prefix) or ""
      if name == window.label or set_label(session_id, window.window_id, name) then
        tabs[window.window_id] = nil
      else
        done = false
      end
    end
  end
  return done
end

local function each_session(fn)
  local list = call("session.list", {})
  local done = list ~= nil
  for _, s in ipairs(list and list.sessions or {}) do done = fn(s.session_id) ~= false and done end
  return done
end

local function restore_all()
  local done = each_session(restore)
  save()
  return done
end

-- With --all, other sessions can be reached only once the top level has
-- finished, so the first pass runs from a timer.
if rex.args.mode == "restore" then
  -- Without a handler, --all doesn't attach the script to the other sessions.
  rex.on("session_created", function() end)
  rex.after(TAKEOVER, function()
    load_tabs()
    rex.stop(restore_all() and 0 or 1)
  end)
  return
end

-- Changes come in bursts, so a session is refreshed once, shortly after the
-- first one; later ones ride along. (Waiting for a quiet moment instead would
-- never refresh a tab whose title keeps changing, as an agent's does.)
local pending = {}
local function soon(session_id)
  if not session_id or pending[session_id] then return end
  pending[session_id] = rex.after(DEBOUNCE, function()
    pending[session_id] = nil
    refresh(session_id)
  end)
end

-- session_view_changed also follows a tab's rename, so a new name is picked up
-- from the next view, never from an event that may be older than our own label.
local function on_change(ctx, ev) soon(ctx.session_id or ev.session_id) end
for _, event in ipairs({
  "session_view_changed",
  "session_created",
  "terminal.title_changed",
  "terminal.pwd_changed",
  "terminal.process_changed",
}) do rex.on(event, on_change) end

-- A host was renamed, added or removed.
rex.on("hosts_changed", function()
  hosts = nil
  each_session(soon)
end)

rex.on("window_closed", function(_, ev)
  shown[ev.window_id] = nil
  local tab = tabs and tabs[ev.window_id]
  if not tab or not owns() then return end
  tab.closed = os.time()
  forget_closed()
end)

-- rex-sidebar.lua asks the watcher to stop by creating the off file.
rex.every(1, function()
  if not owns() then return rex.stop(0) end
  if not tabs or not read(OFF) then return end
  restore_all()
  rex.stop(0)
end)

-- One watcher per host in "hosts". They end by themselves: each checks the off
-- and owner files, as this one does.
local children = {} -- label -> handle
local function watch_hosts()
  if read(OFF) or not owns() then return end
  for _, label in ipairs(rex.args.hosts or {}) do
    if not (children[label] and children[label]:running()) then
      children[label] = rex.exec.start({
        rex.args.rex or "rex", "-S", label, "do", here .. "/watcher.lua", "--all",
        "--args", rex.json.encode({ state = STATE, owner = rex.args.owner, host = label }),
      }, { detach = true, stdout = false, stderr = false })
    end
  end
end
if not HOST then rex.every(RETRY, watch_hosts) end

rex.after(TAKEOVER, function()
  if not owns() then return rex.stop(0) end
  load_tabs()
  watch_hosts()
  find_closed()
  each_session(refresh)
end)
