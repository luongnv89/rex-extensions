# Development

How to work on the extensions: what you need, how to run the checks CI runs, how to try a change in Rex, and how to add an extension. For how the extensions hook into Rex, see [ARCHITECTURE.md](ARCHITECTURE.md). For the contribution process, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Requirements

- **Node 20 or later.** Pull requests are checked on Node 20; every merge to `main` tests Node 20, 22 and 24. There is no `package.json` and nothing to `npm install`.
- **Lua 5.1 or LuaJIT**, for the github, mcc, sessions and sidebar Lua tests. `test/rex_<name>.test.js` runs `test/rex_<name>_spec.lua` with the first of `lua5.1`, `luajit` or `lua` it finds on the `PATH`.
  - With no Lua on the `PATH`, that test is **skipped, not failed**, so a green local run can hide a broken `rex-<name>.lua`. Check that the run reports 0 skipped.
  - A plain `lua` may be 5.4 or later, which accepts code that 5.1 rejects. Prefer `lua5.1` or `luajit` (`brew install luajit`, `apt install lua5.1`). CI uses `lua5.1`.
- **Rex** on macOS or Linux, with a server that speaks API revision 8 or later (`rex version` shows it). You only need it to try a change by hand; the automated tests don't.

## Layout

| Extension | Pattern | Files |
| --- | --- | --- |
| github | panel | `rex-github.lua`, `panel.js`, `profiles.cjs`, `rex_github_block.lua`, `block-helper.js`, `install.js`, `docs/preview.svg` |
| mcc | panel | `rex-mcc.lua`, `panel.js`, `rex_mcc_block.lua`, `block-helper.js`, `install.js` |
| sessions | block | `rex-sessions.lua`, `rex_sessions_block.lua`, `helper.js`, `reader.js`, `view.js`, `detail.js`, `figures.js`, `text.js`, `width.js`, `install.js` |
| sidebar | watcher | `rex-sidebar.lua`, `watcher.lua`, `lib.lua`, `install.js` |
| themes | theme files | one Ghostty theme file per theme, `convert.js`, `install.js` (imports them with the app's `client.theme.import`; no `init.lua` lines) |

- `rex-<name>.lua` is the file `init.lua` loads with `dofile`. It registers the extension's action.
- `panel.js` is the program a panel extension runs in its pane.
- sessions has no `panel.js`: Rex draws its block with `rex_sessions_block.lua`, and `helper.js` decides what it shows. `reader.js` reads the files, and `view.js`, `detail.js` and `figures.js` hold the layout and make no Rex calls, so plain tests cover them. `width.js` keeps the panel's width, through the Rex calls `helper.js` gives it, so its tests make up a tab.
- `watcher.lua` is the background script a watcher extension runs with `rex do`. `lib.lua` holds its logic that makes no `rex` calls.
- `install.js` adds the extension to `init.lua`, or takes it out with `--remove`.
- `test/` holds the `node --test` tests. Each folder also has a `README.md` and a `CHANGELOG.md`.

See also [Layout](../README.md#layout) in the root README.

## Run the checks

Git hooks run the checks for you. Install [pre-commit](https://pre-commit.com) (`brew install pre-commit` or `pip install pre-commit`), then install both hooks once, from the repo root:

```sh
pre-commit install
pre-commit install --hook-type pre-push
```

- **On commit**, on the staged files: whitespace and end-of-file fixes, YAML and JSON checks, a private key check, Oxlint, `node --check`, and the Lua 5.1 syntax check (`scripts/syntax.sh`).
- **On push**: every extension's tests (`scripts/run-tests.sh`). It fails when no Lua is on the `PATH`, rather than skipping the Lua specs.
- Don't skip them with `--no-verify`. On a pull request, CI runs both hook stages again over the pull request's changes ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)), and fails what the hooks would have failed.

`pre-commit run --all-files` runs the commit checks on every file, and `pre-commit run --all-files --hook-stage pre-push` runs the tests. To run the checks by hand, from the repo root (wrapped in `( ... )` so a failure doesn't close your shell):

Tests, one extension:

```sh
cd mcc && node --test
```

Tests, every extension:

```sh
bash scripts/run-tests.sh
```

Syntax:

```sh
bash scripts/syntax.sh node $(git ls-files '*.js' '*.cjs')
bash scripts/syntax.sh lua $(git ls-files '*.lua')
```

For Lua it uses `luac5.1`, else a `luac` that reports 5.1, else `luajit`, and fails when there is none: a `luac` newer than 5.1 accepts code Rex won't.

Coverage (CI writes a summary for each merge to `main`, from the Node 24 run):

```sh
cd github && node --test --experimental-test-coverage
```

## Try a change in Rex without installing it

- Run an extension's action from your clone: `rex do ./rex-<name>.lua --action <action>`, such as `rex do ./rex-github.lua --action github_panel` in `github/`.
- A change to `panel.js` shows the next time the panel opens. A change to a `.lua` file that `init.lua` loads needs `rex config reload`.
- sidebar's watcher renames the tabs of every session, so try it on a throwaway server, not the one you work in: `rex server run --listen unix://DIR/rex.sock --state-dir DIR/state --config DIR/init.lua`, with `REX_SERVER=unix://DIR/rex.sock` and `REX_SIDEBAR_STATE=DIR/sidebar` set for it and for the `rex` commands you test with.
- sessions opens a block, which only the server's own `init.lua` can declare, so try it on such a throwaway server too, with the `dofile` of your clone's `rex-sessions.lua` in its `init.lua`. Keep its folder's path short: a Unix socket's can have 103 bytes. `rex send-key -b BLOCK KEY` presses a key and `rex capture -b BLOCK` prints what it draws. It reads your real sessions, and `x` twice deletes one for real.
- `node panel.js` runs the github or mcc panel in any terminal, outside a Rex pane.

## Environment variables

| Variable | Used by | What it does |
| --- | --- | --- |
| `REX_CONFIG` | every `install.js` | The `init.lua` to edit. Else `$XDG_CONFIG_HOME/rex/init.lua`, else `~/.config/rex/init.lua`. |
| `XDG_CONFIG_HOME` | every `install.js` | See `REX_CONFIG`. |
| `XDG_STATE_HOME` | github and mcc `panel.js`, sessions `reader.js` | Where they keep their state files. Default `~/.local/state`. |
| `REX_GITHUB_REX`, `REX_MCC_REX`, `REX_SESSIONS_REX`, `REX_SIDEBAR_REX` | `install.js`, `panel.js` for github and mcc, sessions `helper.js`, and `rex-sidebar.lua` | The `rex` binary to call. The tests point it at a stand-in script. |
| `REX_GITHUB_NO_RELOAD`, `REX_MCC_NO_RELOAD`, `REX_SESSIONS_NO_RELOAD`, `REX_SIDEBAR_NO_RELOAD` | `install.js` | When set, skip `rex config reload`. For sidebar, `--remove` then leaves the watcher alone too. |
| `REX_SIDEBAR_STATE` | sidebar | The watcher's state folder. Default `~/.local/state/rex-sidebar`, whatever `XDG_STATE_HOME` says: the server may not see what your shell exports, and both have to find it. |
| `REX_SIDEBAR_NO_START` | `rex-sidebar.lua` | When set, loading the file doesn't start the watcher. `install.js` sets it for `rex config check`, which runs `init.lua`. |
| `REX_THEMES_REX`, `REX_THEMES_DEFAULTS` | `themes/install.js` | The `rex` and macOS `defaults` binaries to call. The tests point them at stand-in scripts. |
| `REX_BLOCK`, `REX_SESSION` | github and mcc `panel.js` | Set by Rex in the panel's pane: the block the panel is in, and (older Rex only) its session. Without `REX_SESSION`, the panel asks Rex for the session holding `REX_BLOCK`. |
| `REX_GITHUB_STARTUP_MS` | github `panel.js` | How long Resolve/Review waits for the agent to start, in ms. Default 3000. |
| `REX_BIN_DIR`, `REX_SERVER` | sessions `helper.js` | The folder of Rex's `rex` command, and the server it runs in. Rex sets `REX_SERVER` for what a plugin starts, but not always `REX_BIN_DIR`: without it the helper looks for `rex` on `PATH`, then in the Rex app's server folder. |
| `MCC_BIN` | mcc and github `panel.js`, sessions `helper.js` | The full path to `mcc`, when it isn't on `PATH` or in the usual install folders. The github panel passes over one that isn't the full path of an executable file. |
| `REX_GITHUB_MCC_SYSTEM_DIRS` | github `panel.js` | Tests only: replaces `/opt/homebrew/bin` and `/usr/local/bin` among the folders the panel looks for `mcc` in, so the tests never find the machine's own mcc. |
| `FAKE_REX_LOG`, `FAKE_REX_REJECT`, `FAKE_REX_LOCK` | `test/install.test.js` | Control the stand-in `rex`: where it logs its calls, whether `rex config check` rejects the extension's lines, and the file or folder that can't be written after that. |

## Test install.js safely

`install.js` edits your real `init.lua` unless told otherwise. While developing, always point it at a temporary file and skip the reload:

```sh
REX_CONFIG=/tmp/init.lua REX_MCC_NO_RELOAD=1 node mcc/install.js
REX_CONFIG=/tmp/init.lua REX_MCC_NO_RELOAD=1 node mcc/install.js --remove
```

Before each edit it saves the old file as `init.lua.bak-rex-<name>` next to it. `--remove` takes out the lines it added, found by what each statement does (for github, mcc and sidebar, with their `rex_github`, `rex_mcc` or `rex_sidebar` options); for sidebar it also stops the watcher and puts the names back.

## Style

Oxlint checks JavaScript on commit, with its correctness rules (`.oxlintrc.json`). There is no formatter. Follow the existing code:

- 2-space indent, double quotes, `"use strict"` at the top of each JS file.
- `local` functions in Lua. A file finds its own folder with `debug.getinfo(1, "S")` (the `here` variable).
- Comments that say why, not what.
- Short, plain README prose.

## Add an extension

1. Create the folder `<name>/` with `rex-<name>.lua`, which registers one `rex.action({ name, title, description, category, keywords, run })`.
2. Copy `install.js` from the closest pattern: github or mcc for a panel, sessions for a block, sidebar for a watcher. Change `REX`'s environment variable (`REX_<NAME>_REX`), `ACTION`, `MODULE`, `CANDIDATES`, `MARKER`, the tree URL in `block()`, the file and action names in `loadsModule`, `isPanel` and `namesPanel` (in github and mcc, with the `rex_github` or `rex_mcc` option name; in sidebar, in `hostsLine`, `isLoad`, `isSidebar`, `namesSidebar`, `statementHosts`, `findHosts`, `withHosts` and the hosts error in `main`, with the `rex_sidebar` option name), and the other `REX_<NAME>_*` variables.
3. Write tests in `<name>/test/`, starting from a copy of the closest `install.test.js`. `scripts/run-tests.sh` runs every folder that has a `test/` folder, so neither it nor `ci.yml` needs a change.
4. Write a `README.md` with Install, Use, Needs, What it runs, Troubleshooting or Limits, and Remove, and a `CHANGELOG.md` that starts with `## Unreleased`.
5. Add a row to both tables in the root [README](../README.md).

## Debugging

- `rex config check` shows whether `init.lua` loads, and `rex keymap | grep <action>` whether the key is bound.
- The running sidebar watcher's pid is in `~/.local/state/rex-sidebar/watcher.pid`, and what it knows of each tab in `tabs.json` beside it. When it can't start at load, `rex-sidebar.lua` writes why to `error` beside them, since `rex.log` has no effect in `init.lua`; the next start that works removes it. With no `error` file and no labels, run `rex do sidebar_labels`: the action raises the error itself, even when the folder can't be written.

## Releasing

Each extension is versioned on its own in its `CHANGELOG.md`. To release one, replace its `## Unreleased` section with a fresh empty `## Unreleased` section followed by `## X.Y.Z (YYYY-MM-DD)` and the released entries, and tag the commit `<extension>-vX.Y.Z`, as the first release was tagged `github-v0.1.0` for the github panel.
