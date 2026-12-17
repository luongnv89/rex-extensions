-- Tests for watcher.lua with a stand-in rex, run by lua.test.js with a plain
-- Lua 5.1: lua watcher_spec.lua WATCHER DIR
local WATCHER, DIR = arg[1], arg[2]
local failures, count = 0, 0
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, tostring(got), tostring(want)))
  end
end
local function exists(path) local f = io.open(path) if f then f:close() end return f ~= nil end

-- The clock the watcher reads, which a test can move on.
local now, clock = os.time(), os.time
os.time = function(t) if t then return clock(t) end return now end

-- rex.json keeps the decoded tables by the text it made: enough for a file the
-- watcher wrote itself.
local encoded, serial = {}, 0
local function copy(v)
  if type(v) ~= "table" then return v end
  local out = {}
  for k, x in pairs(v) do out[k] = copy(x) end
  return out
end

-- The server: one session, its tabs and their terminals. reads counts what the
-- watcher asks without changing anything: views, and "method block" for each
-- terminal call. git holds the folders with a .git in them.
local server = { label = "work", windows = {}, calls = {}, reads = {}, views = 0, git = {} }
local function add(id, term) server.windows[#server.windows + 1] = { id = id, label = "Window " .. id, term = term } end
local function find(id) for i, w in ipairs(server.windows) do if w.id == id then return w, i end end end

local starts = 0
local function start(mode, extra)
  local env = { handlers = {}, timers = {}, every = {}, children = {} }
  starts = starts + 1
  local owner = io.open(DIR .. "/owner", "w")
  owner:write("w" .. starts)
  owner:close()
  local api = {
    args = { state = DIR, mode = mode, owner = "w" .. starts, host = extra and extra.host, hosts = extra and extra.hosts, rex = "/bin/rex" },
    log = function() end,
    stop = function(code) env.stopped = code end,
    exec = setmetatable({ start = function(argv, opts)
      local child = { argv = argv, detached = opts.detach, alive = true }
      function child.running() return child.alive end
      env.children[#env.children + 1] = child
      return child
    end }, { __call = function(_, argv)
      if argv[1] == "ps" then return { ok = true, stdout = "ssh you@box.lan claude\n" } end
      return { ok = true, stdout = "Laptop\n" }
    end }),
    on = function(event, fn) env.handlers[event] = fn end,
    after = function(_, fn) env.timers[#env.timers + 1] = fn return {} end,
    every = function(_, fn) env.every[#env.every + 1] = fn end,
    json = {
      encode = function(v) serial = serial + 1 encoded["json" .. serial] = copy(v) return "json" .. serial end,
      decode = function(s) return copy(encoded[s]) or {} end,
    },
    call = function(method, args)
      if method == "server.status" then return { host_id = "here" } end
      if method == "hosts.list" then return { hosts = { { host_id = "there", label = server.host or "studio" } } } end
      if method == "session.list" then return { sessions = { { session_id = "s" } } } end
      if method == "session.view" then
        server.views = server.views + 1
        if (server.fail_view or 0) > 0 then
          server.fail_view = server.fail_view - 1
          return nil, "busy"
        end
        if server.on_view then server.on_view() end
        local windows = {}
        for i, w in ipairs(server.windows) do
          local blocks = { { block_id = w.id, creator_name = "com.superlogical.terminal", host_id = w.term.host or "here", label = "shell" } }
          for _, pane in ipairs(w.panes or {}) do
            blocks[#blocks + 1] = { block_id = pane.id, creator_name = "com.superlogical.terminal", host_id = "here", label = pane.label }
          end
          windows[i] = { window_id = w.id, label = w.label, focused_block_id = w.focus or w.id, layers = { { blocks = blocks } } }
        end
        return { label = server.label, windows = windows }
      end
      server.calls[#server.calls + 1] = method
      if server.refuse then return nil, "refused" end
      if method == "session.set_window_label" then
        local w = find(args.window_id)
        w.label = args.label ~= "" and args.label or "Window " .. w.id
        return { revision = 1 }
      end
      return nil, "unexpected " .. method
    end,
    block = { call = function(_, method, args)
      server.reads[#server.reads + 1] = method .. " " .. args.block_id
      if method == "list_dir" then
        if (server.fail_list or 0) > 0 then
          server.fail_list = server.fail_list - 1
          error("unknown method")
        end
        -- server.links: a folder that is a link to another, as Rex reports it.
        local path = (server.links or {})[args.path] or args.path
        if (server.denied or {})[path] then return { path = path, home = "/Users/me", status = "denied", entries = {} } end
        local entries = { { name = ".github" } }
        if server.git[path] then entries[2] = { name = ".git" } end
        return { path = path, home = "/Users/me", status = "ok", entries = entries }
      end
      local w = find(args.block_id)
      local term = w and w.term
      for _, other in ipairs(server.windows) do
        for _, pane in ipairs(other.panes or {}) do
          if pane.id == args.block_id then term = pane.term end
        end
      end
      if method == "title" then return { title = term.title, owner = term.owner } end
      if method == "pwd" then return term.pwd or {} end
      return { home = "/Users/me", foreground = { name = term.program or "claude", pid = term.pid or 1, cwd = term.cwd } }
    end },
  }
  rex = api
  dofile(WATCHER)
  function env.settle()
    rex = api
    while #env.timers > 0 do table.remove(env.timers, 1)() end
  end
  -- block: the terminal a terminal.* event is about.
  function env.fire(event, ev, block)
    rex = api
    env.handlers[event]({ session_id = "s", block_id = block }, ev or {})
    env.settle()
  end
  function env.tick() rex = api for _, fn in ipairs(env.every) do fn() end end
  env.settle()
  return env
end
local function label(id) return find(id).label end

add("a1", { title = "Cut release", cwd = "/src/skills" })
add("b2", { title = "Cut release", cwd = "/src/api", host = "there" })
add("c3", { title = "you@devbox:~/db", program = "ssh", pid = 7, cwd = "/Users/me" })
find("a1").label = "mine"

local w = start()
eq(label("a1"), "Laptop · skills · mine", "a name given before the watcher ran is kept")
eq(label("b2"), "studio · api · Cut release", "a tab on another Rex host")
eq(label("c3"), "devbox · db · ssh", "an ssh tab at its prompt")

-- Each part follows its own change.
find("a1").label = "Window a1"
w.fire("session_view_changed")
eq(label("a1"), "Laptop · skills · Cut release", "a cleared name gives the title back")
find("a1").term.title = "Write the changelog"
w.fire("terminal.title_changed", nil, "a1")
eq(label("a1"), "Laptop · skills · Write the changelog", "the title changed")
find("a1").term.cwd = "/src/mcc"
w.fire("terminal.process_changed", nil, "a1")
eq(label("a1"), "Laptop · mcc · Write the changelog", "the folder changed")
find("c3").term.title = "Upgrade the driver"
w.fire("terminal.title_changed", nil, "c3")
eq(label("c3"), "devbox · db · Upgrade the driver", "an agent over ssh keeps the machine and folder")

-- Nothing new, nothing set.
local before = #server.calls
w.fire("session_view_changed")
eq(#server.calls, before, "no label is set again when nothing changed")

-- Names people give.
find("a1").label = "deploy"
w.fire("session_view_changed")
eq(label("a1"), "Laptop · mcc · deploy", "a new name")
find("a1").term.title = "Something else"
w.fire("terminal.title_changed", nil, "a1")
eq(label("a1"), "Laptop · mcc · deploy", "a given name outlives the next title")

-- Several panes: the tab follows the focused one, but never a panel of these extensions.
add("e5", { title = "Shell one", cwd = "/src/one" })
find("e5").panes = {
  { id = "e5b", label = "shell", term = { title = "Shell two", cwd = "/src/two" } },
  { id = "e5c", label = "rex-mcc", term = { title = "", program = "node", cwd = "/Users/me" } },
}
w.fire("session_view_changed")
eq(label("e5"), "Laptop · one · Shell one", "the first pane has focus")
find("e5").focus = "e5b"
w.fire("session_view_changed")
eq(label("e5"), "Laptop · two · Shell two", "the second pane has focus")
find("e5").focus = "e5c"
w.fire("session_view_changed")
eq(label("e5"), "Laptop · two · Shell two", "a focused panel leaves the pane used before it")
table.remove(find("e5").panes, 1)
w.fire("session_view_changed")
eq(label("e5"), "Laptop · one · Shell one", "that pane closed: the other one, not the panel")
table.remove(server.windows, 4)

-- A host renamed in rex hosts.
server.host = "attic"
w.fire("hosts_changed")
eq(label("b2"), "attic · api · Cut release", "a renamed host")

-- Renamed while the watcher reads the terminal: the second look sees it.
local views = 0
find("a1").label = "Window a1"
w.fire("session_view_changed")
find("a1").term.title = "Yet another title"
server.on_view = function() views = views + 1 if views == 2 then find("a1").label = "deploy" end end
w.fire("terminal.title_changed", nil, "a1")
server.on_view = nil
eq(label("a1"), "Laptop · mcc · deploy", "a name given at the last moment isn't overwritten")

-- Rex refuses a label: the tab keeps its old one, which is still ours.
find("c3").term.title = "Refused"
server.refuse = true
w.fire("terminal.title_changed", nil, "c3")
server.refuse = false
find("c3").term.title = "Accepted"
w.fire("terminal.title_changed", nil, "c3")
eq(label("c3"), "devbox · db · Accepted", "a label left by a failed call isn't a person's name")
find("c3").term.title = "Upgrade the driver"
w.fire("terminal.title_changed", nil, "c3")

-- An ssh straight into a program: only its command line says where.
add("d4", { title = "Laptop title", owner = { pid = 1 }, program = "ssh", pid = 8, cwd = "/Users/me" })
w.fire("session_view_changed")
eq(label("d4"), "box · Laptop title", "the machine from the ssh command line")
table.remove(server.windows, 4)

-- A change in one terminal reads the tab showing it, however many the session has.
local function reads_of(block)
  local own, others = 0, 0
  for _, r in ipairs(server.reads) do
    if r:match(" (.*)$") == block then own = own + 1 else others = others + 1 end
  end
  return own, others
end
for i = 1, 20 do add("ab" .. i, { title = "Task " .. i, cwd = "/src/t" .. i }) end
find("ab6").panes = { { id = "ab6f", label = "shell", term = { title = "Tests", cwd = "/src/t6" } } }
w.fire("session_view_changed")
eq(label("ab20"), "Laptop · t20 · Task 20", "twenty more tabs")
server.reads, server.views = {}, 0
find("ab5").term.title = "Task five"
w.fire("terminal.title_changed", nil, "ab5")
local own, others = reads_of("ab5")
eq(label("ab5"), "Laptop · t5 · Task five", "a title changed among 23 tabs")
eq(others, 0, "no other tab is read")
eq(own, 3, "that tab's title, program and folder are")
eq(server.views, 2, "one view, and one more before its label is set")
server.reads, server.views = {}, 0
w.fire("session_view_changed")
eq(#server.reads, 0, "the view that follows our own label reads no terminal")
eq(server.views, 1, "only the view")
find("ab5").term.title = "✳ Task five"
w.fire("terminal.title_changed", nil, "ab5")
own, others = reads_of("ab5")
eq(own .. " " .. others, "3 0", "a spinner's next frame reads that tab once")
server.reads = {}
find("ab6").panes[1].term.title = "Still testing"
w.fire("terminal.title_changed", nil, "ab6f")
eq(#server.reads, 0, "a pane the tab doesn't show is not read")
find("ab6").focus = "ab6f"
find("ab5").term.title = "Task 5 again"
w.fire("terminal.title_changed", nil, "ab5")
w.fire("session_view_changed")
eq(label("ab6"), "Laptop · t6 · Still testing", "a refocus that another tab's burst saw first")
find("ab5").term.title = "Task 5 at last"
server.fail_view = 1
w.fire("terminal.title_changed", nil, "ab5")
eq(label("ab5"), "Laptop · t5 · Task 5 at last", "a change whose view couldn't be read is tried again")
server.fail_view, server.views = 10, 0
find("ab5").term.title = "Task 5 unseen"
w.fire("terminal.title_changed", nil, "ab5")
eq(server.views, 4, "a view that keeps failing is tried again three times, no more")
eq(label("ab5"), "Laptop · t5 · Task 5 at last", "and nothing is set from it")
server.fail_view = 0
w.fire("terminal.title_changed", nil, "ab5")
eq(label("ab5"), "Laptop · t5 · Task 5 unseen", "the next change reads it")
-- A terminal event that names no terminal reads every tab of its session.
find("ab3").term.title = "Task three"
find("ab4").term.title = "Task four"
server.reads = {}
w.fire("terminal.title_changed")
eq(label("ab3"), "Laptop · t3 · Task three", "a terminal event without a block")
eq(label("ab4"), "Laptop · t4 · Task four", "updates every tab it changed")
local unread = {}
for _, tab in ipairs(server.windows) do
  local shown_block = tab.focus or tab.id
  if reads_of(shown_block) == 0 then unread[#unread + 1] = tab.id end
end
eq(#server.windows .. " tabs, unread: " .. table.concat(unread, " "), "23 tabs, unread: ", "and reads every tab of the session")
find("ab8").term.title = "Refused once"
server.refuse = true
w.fire("terminal.title_changed", nil, "ab8")
server.refuse = false
w.fire("terminal.title_changed", nil, "ab9")
eq(label("ab8"), "Laptop · t8 · Refused once", "a label Rex refused is set at the next look")
server.reads = {}
local calls = #server.calls
find("ab7").label = "review"
w.fire("session_view_changed")
own, others = reads_of("ab7")
eq(label("ab7"), "Laptop · t7 · review", "a renamed tab")
eq(others, 0, "and only that tab is read")
eq(#server.calls, calls + 1, "and only its label set")
server.reads = {}
add("ab21", { title = "Task 21", cwd = "/src/t21" })
w.fire("session_view_changed")
eq(label("ab21"), "Laptop · t21 · Task 21", "a new tab")
eq(select(2, reads_of("ab21")), 0, "and only that tab is read")
server.host = "loft"
w.fire("hosts_changed")
eq(label("b2"), "loft · api · Cut release", "a renamed host reads every tab")
server.host = "attic"
w.fire("hosts_changed")
for i = #server.windows, 1, -1 do
  if server.windows[i].id:match("^ab") then table.remove(server.windows, i) end
end

-- A tab in a project's subfolder shows the project: the nearest folder with .git,
-- never the home folder.
server.git = { ["/src/api"] = true, ["/src/web"] = true, ["/Users/me"] = true }
add("cd1", { title = "Serve", cwd = "/src/api/src" })
add("cd2", { title = "Build", cwd = "/src/web/src" })
add("cd3", { title = "Sort", cwd = "/Users/me/Downloads" })
add("cd4", { title = "Try", cwd = "/tmp/scratch" })
add("cd5", { title = "Hide", cwd = "/src/api/secret" })
add("cd6", { title = "Jot", cwd = "/home2/me/notes" })
server.denied = { ["/src/api/secret"] = true }
server.links = { ["/home2/me"] = "/Users/me" }
server.reads = {}
w.fire("session_view_changed")
eq(label("cd1"), "Laptop · api · Serve", "a tab in api/src shows api")
eq(label("cd2"), "Laptop · web · Build", "a tab in web/src shows web")
eq(label("cd3"), "Laptop · Downloads · Sort", "a home folder in git is no project")
eq(label("cd4"), "Laptop · scratch · Try", "outside any project, the tab's own folder")
eq(label("cd5"), "Laptop · secret · Hide", "a folder Rex may not read keeps its own name")
eq(label("cd6"), "Laptop · notes · Jot", "a home folder reached by a link is no project either")
find("cd1").term.title = "Serve again"
server.reads = {}
w.fire("terminal.title_changed", nil, "cd1")
eq(#server.reads, 3, "a folder already looked at isn't listed again")
local listed = false
for _, r in ipairs(server.reads) do listed = listed or r == "list_dir c3" end
w.fire("terminal.title_changed", nil, "c3")
for _, r in ipairs(server.reads) do listed = listed or r == "list_dir c3" end
eq(listed, false, "an ssh tab's remote folder isn't looked for here")
server.fail_list = 1
add("cd7", { title = "Once", cwd = "/src/web/lib" })
w.fire("session_view_changed")
eq(label("cd7"), "Laptop · lib · Once", "a list that failed: the tab's own folder")
find("cd1").term.title = "Serve once more"
w.fire("terminal.title_changed", nil, "cd1")
eq(label("cd1"), "Laptop · api · Serve once more", "and a project already found stays")
server.fail_list = 2
for _, id in ipairs({ "cd7", "cd7", "cd7", "cd7" }) do
  find(id).term.title = find(id).term.title .. "!"
  w.fire("terminal.title_changed", nil, id)
end
eq(server.fail_list, 0, "a host whose lists keep failing")
server.reads = {}
find("cd7").term.title = "Quiet"
w.fire("terminal.title_changed", nil, "cd7")
eq(#server.reads, 3, "isn't asked to list again for a while")
now = now + 301
w.fire("terminal.title_changed", nil, "cd7")
eq(label("cd7"), "Laptop · web · Quiet", "and is, after that")
-- cd1's answers expired long ago: a list that fails now keeps its project.
server.fail_list = 1
find("cd1").term.title = "Serve late"
w.fire("terminal.title_changed", nil, "cd1")
eq(server.fail_list, 0, "an expired answer is asked again")
eq(label("cd1"), "Laptop · api · Serve late", "and a list that fails keeps the project the tab showed")
server.fail_list = 3
for _, title in ipairs({ "Serve 1", "Serve 2", "Serve 3", "Serve 4" }) do
  now = now + 301
  find("cd1").term.title = title
  w.fire("terminal.title_changed", nil, "cd1")
  eq(label("cd1"), "Laptop · api · " .. title, "lists that keep failing keep it too: " .. title)
end
eq(server.fail_list, 0, "lists that keep failing")
server.git["/src/api"] = nil
now = now + 301
find("cd1").term.title = "Serve gone"
w.fire("terminal.title_changed", nil, "cd1")
eq(label("cd1"), "Laptop · src · Serve gone", "until a list says the project is gone")
server.fail_list = 0
for i = #server.windows, 1, -1 do
  if server.windows[i].id:match("^cd") then table.remove(server.windows, i) end
end
server.git, server.denied, server.links = {}, nil, nil

-- Another watcher (after a Rex restart) picks up where this one stopped.
w = start()
eq(label("a1"), "Laptop · mcc · deploy", "a given name survives a restart")
eq(label("c3"), "devbox · db · Upgrade the driver", "an ssh tab's place survives a restart")
find("a1").term.cwd = "/src/themes"
w.fire("terminal.process_changed", nil, "a1")
eq(label("a1"), "Laptop · themes · deploy", "and is still a name, not part of the label")

-- A closed tab can be reopened, with its ID and label: its name is still known.
local closed = table.remove(server.windows, 1)
w.fire("window_closed", { window_id = "a1" })
w = start()
table.insert(server.windows, 1, closed)
w.fire("session_view_changed")
eq(label("a1"), "Laptop · themes · deploy", "a tab reopened after it was closed")

-- Recorded closed, and open again when a watcher starts two hours later, as after
-- a long stop of Rex: the name is kept. A tab that stayed closed is forgotten.
local function saved()
  local f = io.open(DIR .. "/tabs.json")
  local text = f:read("*a")
  f:close()
  return encoded[text] or {}
end
add("f6", { title = "Notes", cwd = "/src/notes" })
w.fire("session_view_changed")
find("f6").label = "notes"
w.fire("session_view_changed")
eq(label("f6"), "Laptop · notes · notes", "another named tab")
closed = table.remove(server.windows, 1)
w.fire("window_closed", { window_id = "a1" })
table.remove(server.windows, #server.windows)
w.fire("window_closed", { window_id = "f6" })
now = now + 2 * 3600
table.insert(server.windows, 1, closed)
w = start()
eq(label("a1"), "Laptop · themes · deploy", "a name outlives a watcher away for two hours")
eq(saved().a1 ~= nil and saved().a1.closed, nil, "and the tab is open, not closed")
eq(saved().f6, nil, "a tab closed two hours ago is forgotten")
now = now + 2 * 3600
w = start()
eq(label("a1"), "Laptop · themes · deploy", "and still kept two hours after that")

-- A config reload starts a second watcher: the first one stops, leaving the labels.
local old = w
w = start()
find("a1").term.cwd = "/src/mcc"
before = #server.calls
old.fire("terminal.process_changed", nil, "a1")
eq(#server.calls, before, "a replaced watcher sets nothing more")
eq(old.stopped, 0, "and exits")
w.tick()
eq(w.stopped, nil, "the new one runs on")
w.fire("terminal.process_changed", nil, "a1")
eq(label("a1"), "Laptop · mcc · deploy", "and labels the tabs")

-- Off: every name goes back, and the watcher stops.
w.tick()
eq(w.stopped, nil, "still running without an off file")
io.open(DIR .. "/off", "w"):close()
w.fire("terminal.title_changed", nil, "a1")
w.tick()
eq(label("a1"), "deploy", "off gives a person's name back")
eq(label("c3"), "Window c3", "off gives Rex's default back")
eq(w.stopped, 0, "off stops the watcher")
w.fire("terminal.title_changed", nil, "a1")
eq(label("c3"), "Window c3", "no label is set while off")

-- mode=restore does the same when no watcher runs.
os.remove(DIR .. "/off")
w = start()
eq(label("c3"), "box · Upgrade the driver", "on again")
server.refuse = true
eq(start("restore").stopped, 1, "restore says when a name can't be put back")
server.refuse = false
w = start("restore")
eq(label("a1"), "deploy", "restore: a person's name")
eq(label("c3"), "Window c3", "restore: Rex's default")
eq(w.stopped, 0, "restore ends by itself")

-- Another Rex host: a watcher of its own, here, labels that server's tabs.
find("a1").label = "Window a1"
w = start(nil, { hosts = { "devbox", "gpu box" } })
eq(#w.children, 2, "one watcher per host")
eq(w.children[1].argv[2] .. " " .. w.children[1].argv[3], "-S devbox", "connected to that host's server")
local child = encoded[w.children[2].argv[8]]
eq(child.host, "gpu box", "told which host it labels")
eq(child.owner, "w" .. starts, "with this watcher's token, so they end together")
eq(w.children[1].detached, true, "outliving the timer that starts it")
w.tick()
eq(#w.children, 2, "a running one isn't started again")
w.children[1].alive = false
w.tick()
eq(#w.children, 3, "one that ended, as when the connection drops, is")
eq(w.children[3].argv[3], "devbox", "for the same host")
for _, tab in ipairs(server.windows) do tab.label = "Window " .. tab.id end
local there = start(nil, { host = "gpu box" })
eq(label("a1"), "gpu box · mcc · Yet another title", "the host's label is the machine")
eq(label("c3"), "ssh · Upgrade the driver", "this machine's ps says nothing about a program there")
eq(#there.children, 0, "a host's watcher starts no others")
eq(exists(DIR .. "/tabs-gpu_box.json"), true, "its tabs are recorded apart")
start("restore", { host = "gpu box" })
eq(label("a1"), "Window a1", "and put back from there")

-- rex -s NAME finds a session by its label.
eq(server.label, "work", "the session's label is left alone")
local only = true
for _, method in ipairs(server.calls) do only = only and method == "session.set_window_label" end
eq(only, true, "nothing but tab labels was ever changed")
eq(exists(DIR .. "/tabs.json.tmp"), false, "no temporary file is left")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
