-- Tests for lib.lua, run by lib.test.js with a plain Lua 5.1: lua lib_spec.lua LIB
local lib = dofile(arg[1])
local failures, count = 0, 0

local function show(v) return type(v) == "string" and string.format("%q", v) or tostring(v) end
local function eq(got, want, what)
  count = count + 1
  if got ~= want then
    failures = failures + 1
    io.stderr:write(string.format("FAIL %s: got %s, want %s\n", what, show(got), show(want)))
  end
end
local function pair(a, b) return tostring(a) .. "|" .. tostring(b) end

-- basename
eq(lib.basename("/Users/me/src/skills"), "skills", "basename")
eq(lib.basename("/Users/me/src/skills/"), "skills", "basename with a trailing slash")
eq(lib.basename("/"), "/", "basename of the root")
eq(lib.basename("~"), "~", "basename of ~")
eq(lib.basename("/Users/me", "/Users/me"), "~", "basename of home")
eq(lib.basename("~/workspace/skills"), "skills", "basename of a ~ path")
eq(lib.basename(""), nil, "basename of nothing")

-- short_host
eq(lib.short_host("devbox.example.com"), "devbox", "short_host drops the domain")
eq(lib.short_host("10.0.0.5"), "10.0.0.5", "short_host keeps an IP")
eq(lib.short_host("localhost"), nil, "short_host ignores localhost")
eq(lib.short_host(""), nil, "short_host of nothing")

-- parse_pwd
eq(pair(lib.parse_pwd("file://Laptop/Users/me/My%20Stuff")), "Laptop|/Users/me/My Stuff", "parse_pwd decodes")
eq(pair(lib.parse_pwd("file:///tmp")), "|/tmp", "parse_pwd without a host")
eq(lib.parse_pwd("http://x/y"), nil, "parse_pwd refuses other URLs")

-- parse_shell_title
eq(pair(lib.parse_shell_title("you@devbox:~/workspace/skills")), "devbox|~/workspace/skills", "shell title")
eq(pair(lib.parse_shell_title("me@box.lan: /srv/app")), "box|/srv/app", "shell title with a domain and a space")
eq(lib.parse_shell_title("vim: notes.txt"), nil, "a title without user@ is not a host")
eq(lib.parse_shell_title(nil), nil, "no title")

-- clean: what Rex refuses or changes in a label
eq(lib.clean("  a\tb\n c\127d  "), "a b c d", "clean: ASCII controls and runs of spaces")
eq(lib.clean("a\194\133b"), "a b", "clean: a C1 control")
eq(lib.clean("\194\160a\227\128\128b\226\128\168"), "a b", "clean: Unicode spaces")
eq(lib.clean("caf\195\169 · 日本 🚀"), "caf\195\169 · 日本 🚀", "clean keeps other characters")
eq(lib.clean("a\255b\195"), "a?b?", "clean: broken UTF-8")
eq(lib.clean(nil), "", "clean of nothing")

-- cut: in characters, not bytes
eq(lib.cut("abc", 3), "abc", "cut keeps what fits")
eq(lib.cut("abcd", 3), "ab…", "cut")
eq(lib.cut("ééé", 3), "ééé", "cut counts characters")
eq(lib.cut("éééé", 3), "éé…", "cut never splits a character")
eq(lib.cut("ab cd", 4), "ab…", "cut leaves no space before the mark")

local function at(info, last)
  local got = lib.locate(info, last)
  return pair(got.machine, got.folder)
end

-- locate: a local program
local claude = {
  title = { title = "Fix the login redirect" },
  pwd = { pwd = "file://Laptop/Users/me/rex-extensions", owner = { pid = 2 } },
  process = { foreground = { pid = 3, name = "claude", cwd = "/Users/me/rex-extensions" }, home = "/Users/me" },
  here = "Laptop.local",
}
eq(at(claude), "Laptop|rex-extensions", "locate a local program")
eq(lib.locate(claude).pid, nil, "a local program isn't remembered")

-- locate: the foreground program's folder wins over a stale pwd
eq(at({
  pwd = { pwd = "file://other/Users/me", owner = { pid = 2 } },
  process = { foreground = { pid = 3, name = "node", cwd = "/Users/me/mcc" } },
  here = "Laptop",
}), "Laptop|mcc", "locate uses the program's folder and this machine")
eq(at({ process = { foreground = { pid = 3, name = "zsh", cwd = "/Users/me" }, home = "/Users/me" }, here = "Laptop" }), "Laptop|~", "locate in the home folder")

-- locate: a terminal on another Rex host
local away = { process = { foreground = { pid = 3, name = "zsh", cwd = "/srv/api" } }, here = "Laptop", away = true }
eq(at(away), "remote|api", "another host without a name is never this machine")
away.pwd = { pwd = "file://studio.lan/srv/api" }
eq(at(away), "studio|api", "another host named by its pwd")
away.host = "Studio"
eq(at(away), "Studio|api", "another host by its label")

-- locate: ssh, the remote shell's title has the place
local ssh = {
  title = { title = "you@devbox:~/workspace/skills" },
  pwd = { pwd = "file://Laptop/Users/me", owner = { pid = 2 } },
  process = { foreground = { pid = 9, name = "ssh", cwd = "/Users/me" } },
  here = "Laptop",
}
eq(at(ssh), "devbox|skills", "locate over ssh from the title")
-- then an agent there changes the title: the place is remembered
local last = lib.locate(ssh)
ssh.title = { title = "Upgrade the driver" }
eq(at(ssh, last), "devbox|skills", "an ssh tab keeps the place its shell reported")
eq(at(ssh), "nil|nil", "ssh without clues is never this machine")
ssh.process.foreground.pid = 10
eq(at(ssh, last), "nil|nil", "another ssh doesn't inherit the place")
-- the local shell's title is still up while ssh connects
ssh.title = { title = "you@Laptop:~/api", owner = { pid = 2, name = "zsh" } }
eq(at(ssh), "nil|nil", "the local shell's title isn't the remote machine")
ssh.title = { title = "you@devbox:~/api", owner = { pid = 10, name = "ssh" } }
eq(at(ssh, { pid = 10, machine = "box" }), "devbox|api", "the remote shell's title replaces an earlier guess")

-- locate: ssh, the remote shell reports its folder through ssh
eq(at({
  title = { title = "whatever" },
  pwd = { pwd = "file://devbox.internal/home/admin/api", owner = { pid = 9 } },
  process = { foreground = { pid = 9, name = "ssh", cwd = "/Users/me" } },
  here = "Laptop",
}), "devbox|api", "locate over ssh from the remote pwd")

-- ssh_host
eq(lib.ssh_host("ssh devbox"), "devbox", "ssh HOST")
eq(lib.ssh_host("/usr/bin/ssh -p 2222 -tt -i ~/.ssh/key you@devbox.example.com claude --resume x"), "devbox", "ssh with options and a command")
eq(lib.ssh_host("ssh -o StrictHostKeyChecking=no -J jump ssh://you@devbox:22\n"), "devbox", "ssh URL")
eq(lib.ssh_host("ssh you@10.0.0.5"), "10.0.0.5", "ssh to an IP")
eq(lib.ssh_host("autossh -M 0 devbox"), "devbox", "autossh's monitor port")
eq(lib.ssh_host("ssh -M devbox"), "devbox", "ssh's -M takes no value")
eq(lib.ssh_host("ssh -o ProxyCommand=nc -X 5 %h %p devbox"), nil, "a command inside an option hides the host")
eq(lib.ssh_host("ssh -NL 8080:localhost:80 devbox"), "devbox", "letters that share a word")
eq(lib.ssh_host("ssh -tp 2222 devbox claude"), "devbox", "the last letter's value is the next word")
eq(lib.ssh_host("ssh -Ai /k/id devbox claude"), "devbox", "a key after shared letters")
eq(lib.ssh_host("ssh -p2222 -oPort=22 devbox"), "devbox", "values in the same word")
eq(lib.ssh_host("ssh -o StrictHostKeyChecking no devbox"), nil, "an option with a space hides the host")
eq(lib.ssh_host("mosh --ssh=x -p 60001 devbox"), "devbox", "mosh")
eq(lib.ssh_host("ssh"), nil, "ssh alone")
eq(lib.ssh_host(nil), nil, "no command")

-- program
eq(lib.program({ foreground = { name = "zsh", argv0 = "-zsh" } }), "zsh", "a login shell")
eq(lib.program({ foreground = { name = "node", argv0 = "node", script = "/opt/bin/codex" } }), "codex", "an interpreter's script")
eq(lib.program({}), nil, "no program")
eq(lib.program(nil), nil, "no process")

-- title
eq(lib.title("Cut release", "vibe"), "Cut release", "a title")
eq(lib.title("", "zsh"), "zsh", "no title: the program")
eq(lib.title(nil, nil), "", "no title and no program")
eq(lib.title("you@Laptop:~/skills", "zsh"), "zsh", "a shell's default title repeats the place")
eq(lib.title("⠋ Cut release", "vibe"), "Cut release", "a braille spinner")
eq(lib.title("✳ Cut release", "claude"), "Cut release", "Claude Code's mark")
eq(lib.title("✳", "claude"), "✳", "a title that is only a mark")

-- default labels
eq(lib.is_default_label("Window 8bff1484"), true, "default label")
eq(lib.is_default_label("Window"), false, "a tab named Window")
eq(lib.is_default_label("deploy"), false, "a named tab")

-- prefix and label
local P = lib.prefix("Laptop", "skills")
eq(P, "Laptop · skills · ", "prefix: machine, then folder")
eq(lib.prefix("Laptop", nil), "Laptop · ", "prefix without a folder")
eq(lib.prefix(nil, nil), "", "prefix of nothing")
eq(lib.label(P, "Cut release"), "Laptop · skills · Cut release", "label: machine, folder, title")
eq(lib.label(P, ""), "Laptop · skills", "label without a title")
eq(lib.label("", "Cut release"), "Cut release", "label without a place")

local function chars(s) return select(2, s:gsub("[^\128-\191]", "")) end
local long = lib.label(P, string.rep("é", 300))
eq(chars(long), lib.MAX, "a long label fills exactly what Rex allows")
eq(long:sub(1, #P), P, "a long title never costs the machine or folder")
eq(long:sub(-3), "…", "a cut title ends in …")
local wide = lib.label(lib.prefix(string.rep("m", 200), string.rep("f", 200)), string.rep("t", 200))
eq(chars(wide), lib.MAX, "a long machine and folder still fit")
eq(wide:find("f… · t", 1, true) ~= nil, true, "with room left for the title")
eq(lib.label(P, "Cut release") ~= lib.label(lib.prefix("devbox", "skills"), "Cut release"), true, "same title and folder, another machine")

-- given_name: which names are a person's
local tab = { set = "Laptop · skills · Cut release", prefix = P }
eq(lib.given_name(nil, "Window 8bff1484", P), nil, "Rex's default isn't a name")
eq(lib.given_name(nil, "deploy", P), "deploy", "a name given before the watcher ran")
eq(lib.given_name(nil, "Laptop · skills · Cut release", P), nil, "a label of ours whose record is lost")
eq(lib.given_name(nil, "Laptop · skills", P), nil, "a label of ours without a title")
eq(lib.given_name(tab, tab.set, P), nil, "the label the watcher set")
eq(lib.given_name(tab, "deploy", P), "deploy", "renamed")
eq(lib.given_name(tab, "Laptop · skills · deploy", P), "deploy", "renamed by editing the label")
eq(lib.given_name(tab, "Laptop · skills · deploy", lib.prefix("Laptop", "api")), "deploy", "edited, then the folder changed")
eq(lib.given_name(tab, "Window 8bff1484", P), nil, "name cleared")
tab.was = "Laptop · skills · Write tests"
eq(lib.given_name(tab, tab.was, P), nil, "our label before the last, when setting the last failed")
tab.name = "deploy"
tab.set = "Laptop · skills · deploy"
eq(lib.given_name(tab, tab.set, P), "deploy", "a given name is kept")
eq(lib.given_name(tab, "Window 8bff1484", P), nil, "a given name cleared")

-- parents: where a project could start, nearest first
eq(table.concat(lib.parents("/Users/me/src/api/src", "/Users/me"), ","), "/Users/me/src/api/src,/Users/me/src/api,/Users/me/src", "parents stop below home")
eq(#lib.parents("/Users/me", "/Users/me/"), 0, "home itself is no project")
eq(table.concat(lib.parents("/srv/web/", "/Users/me"), ","), "/srv/web,/srv", "parents stop below the root")
eq(#lib.parents("/", "/Users/me"), 0, "the root is no project")
eq(#lib.parents("~/src", "/Users/me"), 0, "a path that isn't absolute isn't looked up")
eq(#lib.parents("/a/b/c/d/e/f/g/h/i/j", nil), lib.PROJECT_DEPTH, "parents go up a few folders at most")

-- locate: a local program in a project's subfolder shows the project
local function project(cwd) return cwd:match("^(/src/%w+)/") end
local function in_folder(cwd, fg_name)
  return { process = { foreground = { pid = 3, name = fg_name or "claude", cwd = cwd }, home = "/Users/me" }, here = "Laptop", project = project }
end
eq(at(in_folder("/src/api/src")), "Laptop|api", "locate names the project")
eq(at(in_folder("/src/web/src")), "Laptop|web", "and tells it from another project's src")
eq(at(in_folder("/tmp/scratch")), "Laptop|scratch", "locate outside any project")
local ssh_info = in_folder("/src/api/src", "ssh")
ssh_info.title = { title = "you@devbox:~/db/src" }
eq(at(ssh_info), "devbox|src", "a remote folder isn't looked up here")

if failures > 0 then
  io.stderr:write(string.format("%d of %d checks failed\n", failures, count))
  os.exit(1)
end
print(string.format("%d checks passed", count))
