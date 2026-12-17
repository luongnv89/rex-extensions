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
-- How long whether a folder holds .git is remembered, in seconds, so a title that
-- keeps changing doesn't list folders each time.
local PROJECT_TTL = 300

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

local function block_call(session_id, block_id, method, args)
  local params = { session_id = session_id, block_id = block_id }
  for k, v in pairs(args or {}) do params[k] = v end
  local ok, result = pcall(rex.block.call, TERMINAL, method, params)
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

-- Whether a folder on the terminal's machine holds .git (a folder, or a file in a
-- worktree): true, false, "home" for the home folder however it's reached (a
-- link), "unknown" when it can't be read, or nil when the call failed. list_dir runs where the terminal does, so
-- this works on another Rex host too. A host whose last three lists failed isn't
-- asked again for a while, so a tab there costs no failing call at each change.
-- When a list fails, or isn't asked for, an answer that expired still stands: a
-- tab keeps the project it showed until a list says otherwise.
local has_git = {} -- host_id .. " " .. folder -> { yes, at }
local failed_lists = {} -- host_id -> { count, at }: the calls that failed in a row
local function git_in(session_id, block, folder)
  local host = block.host_id or ""
  local key = host .. " " .. folder
  local known = has_git[key]
  if known and os.time() - known.at < PROJECT_TTL then return known.yes end
  local failed = failed_lists[host]
  if failed and failed.count >= 3 and os.time() - failed.at < PROJECT_TTL then return known and known.yes end
  local list = block_call(session_id, block.block_id, "list_dir", { path = folder, prefix = ".git", files = true, limit = 100 })
  if not list then
    failed_lists[host] = { count = (failed and failed.count or 0) + 1, at = os.time() }
    return known and known.yes
  end
  failed_lists[host] = nil
  local yes = false
  if list.status ~= "ok" then
    -- A folder it may not read, or that's gone, could still be a project: better
    -- the tab's own folder than one further up.
    yes = "unknown"
  elseif list.home and list.home ~= "" and list.path == list.home then
    yes = "home"
  else
    for _, entry in ipairs(list.entries or {}) do yes = yes or entry.name == ".git" end
  end
  has_git[key] = { yes = yes, at = os.time() }
  return yes
end

-- The folder the project a terminal works in starts at: the nearest one with
-- .git, below the home folder.
local function project_of(session_id, block, home)
  return function(cwd)
    for _, folder in ipairs(lib.parents(cwd, home)) do
      local yes = git_in(session_id, block, folder)
      if yes == nil or yes == "home" or yes == "unknown" then return nil end
      if yes then return folder end
    end
    return nil
  end
end

-- Tabs whose last update stopped short, as when their process couldn't be read
-- or their label couldn't be set: the next look at their session takes them
-- again. read_from is the terminal each tab was last read from.
local unfinished, read_from = {}, {}

local function update_tab(session_id, window)
  local id = window.window_id
  local block = focused_terminal(window)
  if not block then return end
  unfinished[id] = true
  local title = block_call(session_id, block.block_id, "title") or {}
  local process = block_call(session_id, block.block_id, "process")
  -- Without its process the folder would be missing for a moment: wait for the next look.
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
    project = project_of(session_id, block, process.home),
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
  unfinished[id], read_from[id] = nil, block.block_id
  if label == "" then return end
  if tab and not tab.closed and tab.set == label and current == label and tab.name == name and (tab.at or {}).pid == at.pid then return end
  -- Saved before it's set: a watcher killed in between still knows both labels.
  tabs[id] = { set = label, was = current, prefix = prefix, name = name, at = at }
  save()
  if label ~= current and not set_label(session_id, id, label) then unfinished[id] = true end
end

-- Whether a tab needs reading again. what is what changed in its session since
-- the last look: all, a view (tabs renamed, added, focused or split) or the
-- terminals in blocks. A change in one terminal reads only the tab showing it, and
-- a view reads only the tabs it changed, so a title that keeps changing, or the
-- view that follows a label set, doesn't read every tab of the session.
local function due(window, what)
  if what.all then return true end
  local id = window.window_id
  if unfinished[id] then return true end
  -- Which terminal the tab shows, without settling it: only a tab that is read does.
  local before = shown[id]
  local block = focused_terminal(window)
  shown[id] = before
  local block_id = block and block.block_id
  if block_id and what.blocks[block_id] then return true end
  if not what.view then return false end
  local tab = tabs[id]
  return not tab or tab.closed ~= nil or window.label ~= tab.set or block_id ~= read_from[id]
end

local soon
local function refresh(session_id, what)
  if not tabs or read(OFF) then return end
  what = what or { all = true, blocks = {} }
  local view = call("session.view", { session_id = session_id })
  -- Unread, the changes would wait for that terminal's next one: look again,
  -- a few times, as a closed session never answers.
  if not view then
    if (what.tries or 0) < 3 then soon(session_id, what) end
    return
  end
  for _, window in ipairs(view and view.windows or {}) do
    if due(window, what) then
      if not owns() then return rex.stop(0) end
      update_tab(session_id, window)
    end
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
-- first one; later ones ride along, adding what they changed. (Waiting for a quiet
-- moment instead would never refresh a tab whose title keeps changing, as an
-- agent's does.) Without a block or "view", everything in the session changed.
-- A what instead of a block_id adds that refresh's changes, to try them again.
local pending = {} -- session_id -> { all, view, blocks = { block_id = true }, tries }
function soon(session_id, block_id, view)
  if not session_id then return end
  local what = pending[session_id]
  if not what then
    what = { blocks = {} }
    pending[session_id] = what
    rex.after(DEBOUNCE, function()
      pending[session_id] = nil
      refresh(session_id, what)
    end)
  end
  if type(block_id) == "table" then
    local failed = block_id
    what.all, what.view = what.all or failed.all, what.view or failed.view
    for id in pairs(failed.blocks) do what.blocks[id] = true end
    what.tries = math.max(what.tries or 0, (failed.tries or 0) + 1)
  elseif block_id then
    what.blocks[block_id] = true
  elseif view then
    what.view = true
  else
    what.all = true
  end
end

-- session_view_changed also follows a tab's rename, so a new name is picked up
-- from the next view, never from an event that may be older than our own label.
rex.on("session_view_changed", function(ctx, ev) soon(ctx.session_id or ev.session_id, nil, true) end)
rex.on("session_created", function(ctx, ev) soon(ctx.session_id or ev.session_id) end)
-- A terminal changed: only the tab showing it, when the event says which it is.
local function on_terminal(ctx, ev) soon(ctx.session_id or ev.session_id, ctx.block_id or ev.block_id) end
for _, event in ipairs({
  "terminal.title_changed",
  "terminal.pwd_changed",
  "terminal.process_changed",
}) do rex.on(event, on_terminal) end

-- A host was renamed, added or removed.
rex.on("hosts_changed", function()
  hosts = nil
  each_session(soon)
end)

rex.on("window_closed", function(_, ev)
  shown[ev.window_id], unfinished[ev.window_id], read_from[ev.window_id] = nil, nil, nil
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
