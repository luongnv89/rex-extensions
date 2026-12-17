-- rex-sidebar: the pure part. Works out where a tab is (machine and folder) and
-- builds its label from that and its title. No rex calls here, so the tests run
-- it with a plain Lua 5.1.

local M = {}

-- Between the parts of a label: "devbox · skills · Fix the login redirect".
M.SEP = " · "
-- Rex refuses a label longer than this, in characters.
M.MAX = 128
-- The most characters a machine or folder takes, so both always fit.
M.PART_MAX = 48

-- Programs whose terminal is on another machine.
local REMOTE = { ssh = true, mosh = true, ["mosh-client"] = true, et = true, autossh = true }

-- One UTF-8 character: an ASCII or lead byte, then its continuation bytes.
local CHAR = "[^\128-\191][\128-\191]*"

local function trim(s) return ((s or ""):gsub("^%s+", ""):gsub("%s+$", "")) end

-- The bytes of one valid UTF-8 character outside ASCII, by its lead byte.
local function char_length(lead)
  if lead >= 194 and lead <= 223 then return 2 end
  if lead >= 224 and lead <= 239 then return 3 end
  if lead >= 240 and lead <= 244 then return 4 end
  return nil
end

-- Text that Rex keeps in a label exactly as given, so a label read back later can
-- be compared with the one set. Rex refuses control characters (U+0000 to U+001F,
-- U+007F to U+009F), trims Unicode spaces at the ends, and replaces broken UTF-8
-- (a folder name can hold any bytes). Controls and spaces become one plain space,
-- broken bytes "?".
function M.clean(s)
  s = (s or ""):gsub("[\128-\255]+", function(run)
    local out, i = {}, 1
    while i <= #run do
      local n = char_length(run:byte(i))
      local char = n and run:sub(i, i + n - 1)
      if char and #char == n and char:match("^[\194-\244][\128-\191]+$") then
        out[#out + 1] = char
        i = i + n
      else
        out[#out + 1] = "?"
        i = i + 1
      end
    end
    return table.concat(out)
  end)
  s = s:gsub("%c", " ")
    :gsub("\194[\128-\160]", " ") -- U+0080 to U+00A0
    :gsub("\225\154\128", " ") -- U+1680
    :gsub("\226\128[\128-\138\168\169\175]", " ") -- U+2000 to U+200A, U+2028, U+2029, U+202F
    :gsub("\226\129\159", " ") -- U+205F
    :gsub("\227\128\128", " ") -- U+3000
    :gsub("%s+", " ")
  return trim(s)
end

-- The first n characters of s, ending in "…" when that cuts it.
function M.cut(s, n)
  local _, len = s:gsub(CHAR, "")
  if len <= n then return s end
  local out = {}
  for c in s:gmatch(CHAR) do
    if #out == n - 1 then break end
    out[#out + 1] = c
  end
  return trim(table.concat(out)) .. "…"
end

-- The last folder of a path: "~" for the home folder, "/" for the root.
function M.basename(path, home)
  path = trim(path)
  if path == "" then return nil end
  if path ~= "/" then path = path:gsub("/+$", "") end
  if path == "" or path == "/" then return "/" end
  if path == "~" or (home and home ~= "" and path == home:gsub("/+$", "")) then return "~" end
  return path:match("([^/]+)$")
end

-- The folders a project holding path could start at, path's own first, at most
-- PROJECT_DEPTH of them. A project never starts at the home folder, above it, or
-- at the root: a home folder kept in git would make every tab in it that project.
M.PROJECT_DEPTH = 8
function M.parents(path, home)
  path = trim(path)
  if path:sub(1, 1) ~= "/" then return {} end
  path = path:gsub("/+$", "")
  home = (home or ""):gsub("/+$", "")
  if home ~= "" and path == home then return {} end
  local stop = home ~= "" and path:sub(1, #home + 1) == home .. "/" and home or ""
  local out = {}
  while path ~= stop and path ~= "" and #out < M.PROJECT_DEPTH do
    out[#out + 1] = path
    path = path:match("^(.*)/[^/]*$")
  end
  return out
end

-- The short form of a host name: "devbox" for "devbox.example.com", and an
-- IP address as it is.
function M.short_host(host)
  host = trim(host)
  if host == "" or host == "localhost" then return nil end
  if host:match("^[%d%.]+$") or host:find(":", 1, true) then return host end
  return host:match("^[^.]+")
end

-- A file:// URL as reported by OSC 7: host and decoded path.
function M.parse_pwd(url)
  if type(url) ~= "string" then return nil end
  local host, path = url:match("^file://([^/]*)(/.*)$")
  if not path then return nil end
  path = path:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end)
  return host, path
end

-- The machine and folder in a title like "user@devbox:~/workspace/skills",
-- which most shells set by default. Needs the "user@" so a title such as
-- "vim: notes.txt" doesn't pass for a host.
function M.parse_shell_title(title)
  if type(title) ~= "string" then return nil end
  local host, path = title:match("^%s*[^@%s]+@([%w%.%-_]+)%s*:%s*(.-)%s*$")
  if not host then return nil end
  return M.short_host(host), path ~= "" and path or nil
end

-- What to call a process: the script an interpreter runs, else what it calls
-- itself, else its executable. "-zsh", a login shell, is "zsh".
function M.program(proc)
  local fg = proc and proc.foreground
  if not fg then return nil end
  local name = fg.script or fg.argv0 or fg.name
  return name and M.basename((name:gsub("^%-", "")))
end

-- Where a terminal is, from its title, pwd and process replies:
--   info = { title = { title = "...", owner = { pid } }, pwd = { pwd = url, owner = { pid } },
--            process = { foreground = {...}, ancestors = {...}, home = "..." },
--            here = "Laptop",     this server's machine
--            away = true,         set when the terminal runs on another Rex host
--            host = "studio",     that host's label, when it's known
--            project = fn }       fn(folder) is the folder its project starts at, or nil
-- last is what this returned for the same tab before. An ssh tab whose program
-- changed the title (an agent on the other machine) keeps the place its shell
-- reported, for as long as the same ssh runs.
-- Returns { machine, folder, pid }; machine and folder may be nil, and pid is
-- set only for a remote program. A remote program never gets this machine's
-- name or folder: those would be the ssh client's own. The folder of a local
-- program is its project's, as "api" for one working in api/src, else its own.
function M.locate(info, last)
  local proc = info.process or {}
  local fg = proc.foreground
  local pwd = info.pwd or {}
  local pwd_host, pwd_path = M.parse_pwd(pwd.pwd)

  if fg and REMOTE[fg.name] then
    local at = { pid = fg.pid }
    if last and last.pid and last.pid == fg.pid then at.machine, at.folder = last.machine, last.folder end
    -- A remote shell that reports its folder writes it through ssh.
    if pwd_path and fg.pid and pwd.owner and pwd.owner.pid == fg.pid then
      at.machine, at.folder = M.short_host(pwd_host) or at.machine, M.basename(pwd_path)
      return at
    end
    -- Until the remote shell sets one, the title is still the local shell's.
    local title = info.title or {}
    if not title.owner or title.owner.pid == fg.pid then
      local host, path = M.parse_shell_title(title.title)
      if host then at.machine, at.folder = host, path and M.basename(path) end
    end
    return at
  end

  local cwd = (fg and fg.cwd) or (proc.ancestors and proc.ancestors[1] and proc.ancestors[1].cwd) or pwd_path
  local here = not info.away and M.short_host(info.here) or nil
  return {
    machine = info.host or here or M.short_host(pwd_host) or (info.away and "remote") or nil,
    folder = M.basename(cwd and info.project and info.project(cwd) or cwd, proc.home),
  }
end

-- ssh's one-letter options that take a value (ssh(1)); mosh's and et's -p does too.
local VALUED = "[BbcDEeFIiJLlmOoPpQRSWw]"

-- The machine an ssh command line connects to, or nil when it can't be told. ps
-- joins the arguments with spaces, so one with a space of its own, such as
-- -o "ProxyCommand nc %h", hides where the next begins: better no name than a
-- wrong one.
function M.ssh_host(command)
  if type(command) ~= "string" or command:find("Command", 1, true) then return nil end
  local words = {}
  for word in command:gmatch("%S+") do words[#words + 1] = word end
  local autossh = (words[1] or ""):match("([^/]*)$") == "autossh"
  local i = 2
  while words[i] do
    local word = words[i]
    if word:sub(1, 2) == "--" then
      i = i + 1
    elseif word:sub(1, 1) == "-" then
      -- Letters can share a word, as in -NL or -p2222: the first that takes a
      -- value takes the rest of the word, or else the next one.
      local at = word:find(autossh and "[M" .. VALUED:sub(2) or VALUED, 2)
      local value = at and word:sub(at + 1)
      i = i + 1
      if value == "" then
        value = words[i]
        i = i + 1
      end
      if at and word:sub(at, at) == "o" and not (value or ""):find("=", 1, true) then return nil end
    else
      local host = word:gsub("^ssh://", ""):gsub("^.*@", "")
      if not host:find("^%[") then host = host:gsub(":%d+$", "") end
      return M.short_host((host:gsub("[%[%]]", "")))
    end
  end
  return nil
end

-- Progress marks some programs keep changing at the start of their title:
-- braille spinners and Claude Code's stars. Left in, the label would be set
-- again at every frame.
local MARKS = { "\226[\160-\163][\128-\191]", "✳", "✢", "✶", "✻", "✽", "·" }
local function strip_marks(s)
  for _, mark in ipairs(MARKS) do
    local rest = s:match("^" .. mark .. "%s+(.+)$")
    if rest then return rest end
  end
  return s
end

-- What a terminal says it is doing: its title, or its program when the title is
-- empty or only repeats the machine and folder, as a shell's default title does.
function M.title(title, program)
  title = strip_marks(M.clean(title))
  if title == "" or M.parse_shell_title(title) then return M.clean(program) end
  return title
end

-- "Window 89abcdef": the label Rex gives a tab nobody has named.
function M.is_default_label(label)
  return label == nil or label == "" or label:match("^Window %x+$") ~= nil
end

-- The start of a tab's label: "devbox · skills · ", or "" when neither is known.
function M.prefix(machine, folder)
  local parts = {}
  for _, part in ipairs({ machine or "", folder or "" }) do
    part = M.cut(M.clean(part), M.PART_MAX)
    if part ~= "" then parts[#parts + 1] = part .. M.SEP end
  end
  return table.concat(parts)
end

-- A tab's label: the machine, the folder, then its name. A label too long for
-- Rex loses the end of the name; the machine and folder always stay whole.
function M.label(prefix, name)
  name = M.clean(name)
  if name == "" then return (prefix:gsub(M.SEP .. "$", "")) end
  local _, used = prefix:gsub(CHAR, "")
  return prefix .. M.cut(name, M.MAX - used)
end

-- The name in a label that starts with prefix, or nil when it doesn't.
function M.name_in(label, prefix)
  if not label or not prefix or prefix == "" then return nil end
  if #label > #prefix and label:sub(1, #prefix) == prefix then return label:sub(#prefix + 1) end
  return nil
end

-- What a tab's label says about its name. tab is what the watcher knows of it:
-- { set = the label it last set, was = the label before that, still there when
-- setting it failed, prefix = the start of set, name = the name a person gave the
-- tab, or nil }. prefix is the start its label would get now.
-- Returns the name a person gave it, or nil when its label is Rex's or ours.
function M.given_name(tab, label, prefix)
  if M.is_default_label(label) then return nil end
  if tab and (label == tab.set or label == tab.was) then return tab.name end
  -- Someone renamed it. If they edited the label in place, the machine and
  -- folder at its start are ours and not part of the name.
  if tab then return M.name_in(label, tab.prefix) or M.name_in(label, prefix) or label end
  -- Never seen, but it starts as ours do: made by a watcher whose record is lost.
  if M.name_in(label, prefix) or label == M.label(prefix, "") then return nil end
  return label
end

return M
