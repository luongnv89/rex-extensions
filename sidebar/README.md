# Sidebar for Rex

Changes to Rex's left sidebar. It has one feature so far, sidebar labels; later ones will live here too.

## Sidebar labels

Each tab's line in the sidebar starts with the machine it runs on and the folder it works in, then its title:

```
Laptop · skills · Fix the login redirect
Laptop · api · Publishing current version to PyPI
devbox · api · Upgrade the database driver
```

The title comes last, so when the line is too long it's the title that gets cut, and you can still tell which tab is which.

## Install

```sh
node ~/.config/rex/rex-extensions/sidebar/install.js
```

`install.js` adds three lines to `init.lua`, checks the result with `rex config check`, keeps the old file as `init.lua.bak-rex-sidebar`, and runs `rex config reload`. See the [main README](../README.md#install) for the details all the extensions share.

```lua
-- rex-sidebar: changes to the left sidebar (https://github.com/luongnv89/rex-extensions/tree/main/sidebar)
dofile("/Users/you/.config/rex/rex-extensions/sidebar/rex-sidebar.lua")
rex.bind("cmd+shift+l", "sidebar_labels")
```

The key is `cmd+shift+l`, or the first free one of `cmd+alt+l`, `ctrl+shift+l` and `ctrl+alt+l`. Pass a key to choose: `node sidebar/install.js ctrl+alt+t`.

If you still have the retired **tabs** extension, [remove it](../README.md#retired-extensions) first: both name the same tabs, so `install.js` refuses to add sidebar beside it.

## Use

It runs on its own, and labels follow within half a second when a tab changes folder, machine or title. The key, **Sidebar Labels** in the command palette, or `rex do sidebar_labels` turns it off, which puts every tab's name back, and then on again. Off is remembered across restarts until you turn it on.

- **Machine.** A program running here shows this machine (`hostname -s`). In a tab running `ssh`, `mosh`, `et` or `autossh`, it's the remote machine, found from the folder the remote shell reports (OSC 7) or from a title such as `you@devbox:~/api`, which most shells set. It's remembered when a program there, such as an agent, then changes the title. With neither, as with `ssh devbox claude`, it's the host on the `ssh` command line, or else just `ssh`. A terminal on another of the server's hosts shows that host's label in `rex hosts`.
- **Folder.** The project the tab's foreground program works in: the nearest folder above it, or itself, that holds `.git`, so an agent started in `api/src` shows `api`. Outside any project, or in one that is your home folder, it's the program's own folder, `~` for your home folder. Over ssh it's the remote folder itself, never looked up as a project, left out when the remote shell doesn't report it. With several panes, the tab follows the one that has focus, and the github and mcc panels don't count.
- **Title.** The title the program set, such as the one an agent generates for its task. With none, or with a shell's default `you@host:folder` title, it's the program's name, such as `zsh`.
- **Your own names.** Rename a tab as usual: your name takes the title's place, after the machine and folder, and stays. Clear it to get the title back.
- **Session names don't change**, so `rex -s NAME` still finds them.

### Other Rex hosts

Sessions on another Rex server show in your sidebar too. To label those, name the host as `rex hosts` does:

```sh
node sidebar/install.js --host devbox       # repeat for more; works on a new or existing install
node sidebar/install.js --no-host devbox    # stop, and put that host's tab names back
```

When the host can't be reached, `--no-host` keeps it, so its tabs keep their labels, and says so: run it again once the host is back, or add `--force` to stop anyway and leave its labels as they are.

This adds a line above the `dofile`, such as `rex_sidebar = { hosts = { "devbox" } }`. Nothing is installed on the host: a second watcher runs here and connects to its server, as `rex -S devbox` does, over ssh when that's how the host is reached. The label starts with the host's name in `rex hosts`. When the connection drops, it's tried again every 30 seconds. Only the hosts you name are ever connected to.

Rex allows 128 characters in a label. A longer title ends in `…`, and a machine or folder name over 48 characters is cut too. How much of that the sidebar shows depends on its width.

## Needs

Rex on macOS or Linux, and Node 20 or later for `install.js`.

## What it runs

- `rex do watcher.lua --all --args JSON`, in the background, for as long as the Rex server runs. `rex-sidebar.lua` starts it each time `init.lua` loads, with `sh -c 'command -v rex'` to find `rex` and `mkdir -p` to make its folder. A watcher that already runs then exits. The action also runs `ps`, to see whether one runs.
- For each host you named, the watcher runs `rex -S HOST do watcher.lua --all --args JSON`, and starts it again when it ends.
- `install.js` runs `rex config check`, `rex config reload` and `rex do`, `rex hosts --json` for `--host`, and the watcher once more on each server to put names back.
- The watcher runs `hostname -s` once, and `ps` for the command line of an `ssh` whose machine nothing else tells. It asks Rex for each tab's title, folder and foreground program, and lists a tab's folder and the ones above it, up to eight, to find the nearest one with `.git`. It stops below your home folder when the tab is inside it, and below `/` otherwise. What it finds is kept for five minutes, and still used after that while a new look fails. A change in one terminal makes it ask about that tab only. It changes nothing but tab labels. It never reads what a terminal shows or types into one, and uses the network only to reach the hosts you named.
- It writes to `~/.local/state/rex-sidebar/`:
  - `watcher.pid` and `owner`, which watcher is the current one;
  - `tabs.json`, each tab's label, machine and folder, and the name you gave it, so a restart doesn't lose it, and `tabs-HOST.json`, the same for each host you named. A closed tab is dropped after an hour, once another tab closes or the watcher restarts, unless it is open again by then;
  - `off`, while it's turned off;
  - `error`, why the watcher didn't start when `init.lua` last loaded, until a start works.

## Limits

- Label each server from one place: either name a host here with `--host`, or install sidebar on it, not both. Two watchers on one server each take the other's labels for names you gave. `--host` refuses a second name for a server it can see is the same.
- On a host you named, an `ssh` running in a tab there shows as `ssh` until its remote shell reports where it is.
- The label is the tab's name everywhere Rex shows it, such as the tab bar and `rex window ls`, not only in the sidebar. A script that finds a tab by a name you gave it, such as `rex focus deploy`, has to use the tab's ID or position instead.
- It works with one Rex server per account, the one `rex` connects to by default.
- A label you set yourself to look like Rex's default, such as `Window 12ab`, counts as no name.

## Troubleshooting

- **No labels.** Check that `rex config check` is clean, and read `~/.local/state/rex-sidebar/error`, which says why the watcher didn't start when `init.lua` loaded. Then press the key twice, or run `rex do sidebar_labels` until it answers `on: true`: it shows the error when the watcher still can't start.
- **Labels stopped changing.** The watcher may have been killed: `rex config reload` starts it again. On one host only, check `rex hosts check`.
- **`Not removed: can't put the tabs' names back`.** `install.js --remove` needs Rex to undo the labels, on this machine and on each host you named. Make sure they're reachable and run it again, or add `--force` to leave an unreachable host's labels as they are. Until then the extension stays in `init.lua` and labels tabs as before, unless you had turned it off.
- **`Not removed: can't tell where the extension's lines in FILE start and end`.** One of the extension's lines shares a line or a statement with code of yours, or a bracket or string near them is never closed. Nothing was changed. Turn the labels off with the key first, which puts the tabs' names back, then take the lines out by hand, starting at the line it names.
- **`Not removed: can't read the hosts that line N of FILE names`.** `install.js --remove` reads hosts only from a plain list of strings, such as `{ "devbox" }`, not from a variable. Nothing was changed: write the list there and run it again, or add `--force` to remove the extension anyway and leave those hosts' labels as they are.
- **`Not changed: can't change the hosts at line N of FILE`.** `install.js --host` and `--no-host` only change a line like `rex_sidebar = { hosts = { "devbox" } }` above the `dofile`, with no other option or comment in it. Write the hosts that way and run it again.
- **`Not stopped for HOST: can't put the tabs' names back`.** `install.js --no-host` keeps labelling a host until it can put that host's names back. Make sure it's reachable and run the same command again, or add `--force` to stop anyway and leave its labels as they are.
- **`The file still has the edit, as it can't be put back as it was`.** Rex rejected what `install.js` added to `init.lua`, and the old file couldn't be written back, for the reason it gives. Copy the backup it names, `init.lua.bak-rex-sidebar`, over `init.lua`. When it names none, `init.lua` was empty or wasn't there before: take the lines out by hand.
- **`still loads the retired tabs extension`.** [Remove tabs](../README.md#retired-extensions), then install sidebar.

## Remove

```sh
node ~/.config/rex/rex-extensions/sidebar/install.js --remove
```

This stops the watchers, puts every tab's name back, on this machine and the hosts you named, and takes its lines and any `rex_sidebar` options out of `init.lua`. It keeps your other lines. When one of its lines shares a line or a statement with code of yours, it changes nothing, names the line and exits 1.
