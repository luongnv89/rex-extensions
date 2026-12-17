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
- **Folder.** The folder the tab's foreground program is in, `~` for your home folder: an agent started in `api/src` shows `src`. Over ssh it's the remote folder, left out when the remote shell doesn't report it. With several panes, the tab follows the one that has focus, and the github and mcc panels don't count.
- **Title.** The title the program set, such as the one an agent generates for its task. With none, or with a shell's default `you@host:folder` title, it's the program's name, such as `zsh`.
- **Your own names.** Rename a tab as usual: your name takes the title's place, after the machine and folder, and stays. Clear it to get the title back.
- **Session names don't change**, so `rex -s NAME` still finds them.

Rex allows 128 characters in a label. A longer title ends in `…`, and a machine or folder name over 48 characters is cut too. How much of that the sidebar shows depends on its width.

## Needs

Rex on macOS or Linux, and Node 20 or later for `install.js`.

## What it runs

- `rex do watcher.lua --all state=DIR owner=TOKEN`, in the background, for as long as the Rex server runs. `rex-sidebar.lua` starts it each time `init.lua` loads, with `sh -c 'command -v rex'` to find `rex` and `mkdir -p` to make its folder. A watcher that already runs then exits. The action also runs `ps`, to see whether one runs.
- The watcher runs `hostname -s` once, and `ps` for the command line of an `ssh` whose machine nothing else tells. It asks Rex for each tab's title, folder and foreground program, and changes nothing but tab labels. It never reads what a terminal shows, types into one, or uses the network.
- It writes to `~/.local/state/rex-sidebar/`:
  - `watcher.pid` and `owner`, which watcher is the current one;
  - `tabs.json`, each tab's label, machine and folder, and the name you gave it, so a restart doesn't lose it. A closed tab is dropped after an hour, once another tab closes or the watcher restarts;
  - `off`, while it's turned off.

## Limits

- It labels the tabs of the Rex server on the machine it's installed on. Sessions on another Rex server show in your sidebar too, but to label those, install it on that machine as well.
- The label is the tab's name everywhere Rex shows it, such as the tab bar and `rex window ls`, not only in the sidebar. A script that finds a tab by a name you gave it, such as `rex focus deploy`, has to use the tab's ID or position instead.
- It works with one Rex server per account, the one `rex` connects to by default.
- A label you set yourself to look like Rex's default, such as `Window 12ab`, counts as no name.

## Troubleshooting

- **No labels.** Check that `rex config check` is clean, then press the key twice, or run `rex do sidebar_labels` until it answers `on: true`.
- **Labels stopped changing.** The watcher may have been killed: `rex config reload` starts it again.
- **`Not removed: can't put the tabs' names back`.** `install.js --remove` needs Rex to undo the labels. Start Rex, then run it again.
- **`still loads the retired tabs extension`.** [Remove tabs](../README.md#retired-extensions), then install sidebar.

## Remove

```sh
node ~/.config/rex/rex-extensions/sidebar/install.js --remove
```

This stops the watcher, puts every tab's name back and takes the three lines out of `init.lua`.
