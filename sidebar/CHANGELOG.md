# Changelog: sidebar

## Unreleased

## 0.1.1 (2026-12-22)

### Fixed

- `install.js --remove` takes the extension out whole. With a blank line, a comment or a line such as `rex_sidebar.hosts = { "devbox" }` among the lines the installer added, it said it took the extension out but left the `dofile` and `rex.bind` lines, so it still loaded and its key still worked. It now takes out those lines and every `rex_sidebar` option wherever they are in `init.lua`, puts the names back on every host those options name, keeps your other lines, and also clears what an earlier `--remove` left behind. When one of them shares a line or a statement with code of yours, or names hosts it can't read, it changes nothing, names the line and exits 1. `--force` removes it when only the hosts can't be read. (#124)
- `install.js --host` and `--no-host` find the hosts line wherever it is above the `dofile`, not only right under the installer's comment, where they reported a change that had no effect. When the hosts are set in a way they can't change, they change nothing, name the line and exit 1. (#124)
- `install.js` no longer adds the extension twice when its path is built in Lua. With a line such as `dofile(dir .. "/rex-sidebar.lua")` in `init.lua`, it didn't see the extension, so it added a second `dofile` and bound a second key, and `--no-host` said the extension wasn't there. It also no longer takes a `dofile` line inside a `--[[ … ]]` comment for the extension, and still sees one below a string continued with `\z` or a first line that starts with `#`. (#131, #134)
- `install.js` says why when `init.lua` can't be written. When `init.lua`, its backup or its folder couldn't be written, for example because `init.lua` is read-only, installing the extension, `--host` and `--no-host` ended with a stack trace. It now says the extension wasn't installed, or the hosts weren't changed, and why, leaves `init.lua` as it was and exits 1. (#140)
- `install.js` keeps `init.lua` whole when a write fails partway. When the disk filled up during the write, installing the extension, `--remove`, `--host` and `--no-host` left `init.lua` cut short. It's now left as it was. An `init.lua` that is a link stays one, and the file keeps its permissions. (#143)
- `install.js` says so when it can't put `init.lua` back. When Rex rejected the edit and the old `init.lua` couldn't be written back, installing the extension, `--host` and `--no-host` ended with a stack trace. It now says that the file still has the edit, why, and where the backup is, and exits 1. `--no-host` does the same when it can't put back a host it couldn't stop labelling. An empty `init.lua` is put back empty instead of being deleted. (#142)
- `install.js` says why when a path or a host's label can't go into `init.lua`. With a control character, such as a tab, in the path of the extension's folder, or in a label already in `init.lua` for `--host` and `--no-host`, it ended with a stack trace. It now says the extension wasn't installed, or the hosts weren't changed, shows the text with that character visible, and exits 1. (#144)
- When `install.js --remove` keeps the extension, because a host can't be reached, or `init.lua` or the watcher's `owner` file can't be written, the labels go on as before. They stayed off, on this machine too, without a word, and installing again didn't turn them back on. Labels you had turned off yourself stay off. (#132, #135)

## 0.1.0 (2026-12-17)

### Added

- Sidebar labels: each tab's line in the left sidebar reads `<machine> · <folder> · <title>`, so a title that's cut off still leaves the machine and project in view. Labels follow the tab's folder, machine and title, work over ssh, and keep the names you give tabs. Session names are left alone. (#101)
- The `sidebar_labels` action (**Sidebar Labels**, `cmd+shift+l`) turns the labels off, which puts every tab's name back, or on again.
- `install.js --host LABEL` labels the tabs of another Rex host too, from this machine, with nothing installed there. `--no-host LABEL` stops and puts its names back.
- `install.js` adds the extension to `init.lua`; `--remove` stops it, puts the names back and takes it out.

### Changed

- A title, folder or program change in one terminal makes the watcher ask Rex about that tab only, not every tab of its session, and the view Rex sends after a label is set asks about no terminal at all. A renamed, new or refocused tab, and a renamed host, still update every label they affect. (#105)
- The folder in a label is the project the tab works in, the nearest folder with `.git`, so tabs in `api/src` and `web/src` read `api` and `web` instead of both `src`. Outside any project it's still the tab's own folder. (#106)

### Fixed

- A watcher that can't start when `init.lua` loads leaves the reason in `~/.local/state/rex-sidebar/error`, instead of a `rex.log` warning that Rex never showed. (#107)
- A tab recorded as closed that is open again when the watcher starts keeps the name you gave it, even after the watcher or Rex was stopped for more than an hour. (#103)
- A tab in a project's subfolder keeps showing the project when Rex can't list folders on its machine for a while, instead of its own folder, as `src` for a tab in `api/src`. A list that works again still says when the project is gone. (#113)
- `install.js --no-host LABEL` keeps a host it can't reach in `init.lua` and exits 1, so running it again once the host is back puts its tab names back, and `--remove` still does too. Before, a second run restored nothing and reported success. `--force` stops anyway, as with `--remove`. (#104)
