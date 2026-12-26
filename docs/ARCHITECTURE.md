# Architecture

How the extensions hook into Rex. This is for contributors; for what each extension does and how to use it, see its README: [github](../github/README.md), [mcc](../mcc/README.md), [sessions](../sessions/README.md), [sidebar](../sidebar/README.md), [themes](../themes/README.md).

## How Rex loads an extension

Rex has no plugin manager. Its server runs `init.lua`, in Lua 5.1. An extension is enabled by two lines there:

- a `dofile(".../rex-<name>.lua")`, which registers one action with `rex.action`;
- a `rex.bind(key, action)`, which binds a key to it.

The command palette lists the action by its `title`, and `rex do <action>` runs it from a shell.

```mermaid
flowchart LR
  I["install.js"] -->|"appends dofile + rex.bind"| C["init.lua"]
  C -->|"loaded by"| S["Rex server"]
  S -->|"dofile"| L["rex-name.lua: rex.action"]
  L -->|"panel: key toggles"| P["pane labelled rex-name running node panel.js"]
  P -->|"rex api call"| S
  L -->|"watcher: started at load"| W["detached rex do watcher.lua --all"]
  W -->|"rex.on events, rex.call"| S
  S --> U["panes, tab labels"]
```

## The shared install flow

Every `install.js` is the same code with different constants (`ACTION`, `MODULE`, `CANDIDATES`, `MARKER` and the `REX_<NAME>_*` variables). It:

1. Resolves the config path: `REX_CONFIG`, else `$XDG_CONFIG_HOME/rex/init.lua`, else `~/.config/rex/init.lua`.
2. Does nothing if the config already loads the extension (`loadsModule`), so running it twice is safe.
3. Refuses to touch a config that already fails `rex config check`.
4. Lists the keys the config binds, with a `rex do -e` script that stubs out `rex.on`, `rex.every` and `rex.after`, loads `init.lua` and reads `rex.bindings()`. `rex.args` is set inside `rex do`, which is how sidebar knows not to start its watcher then. `rex config check` runs `init.lua` without it, so sidebar's `install.js` sets `REX_SIDEBAR_NO_START` for the checks.
5. Picks the key that was asked for, or the first free one of `CANDIDATES` (`pickKey`).
6. Saves the old file as `init.lua.bak-rex-<name>` and appends three lines: the `MARKER` comment, the `dofile` and the `rex.bind`. Paths and keys are written as Lua strings, and any with control characters are refused. Each write goes to a new file that then takes the old one's place, so one that fails partway leaves the old file whole; a linked `init.lua` stays a link.
7. Runs `rex config check` again and puts the old file back if it fails. If it can't, it says why, and that the edit is still there.
8. Runs `rex config reload`.

`--remove` finds each statement by what it does, and changes nothing when one is mixed with other code; github's takes the `rex_github` options too, mcc's the `rex_mcc` ones, and sidebar's the `rex_sidebar` ones. sidebar's first stops the watcher and puts the tabs' names back, here and on the hosts those options name, and keeps the lines when that fails, or when it can't write `init.lua`; it then takes its `off` file away again and reloads the config, which starts the watcher, unless the labels were off before. When it can't read those hosts, it stops before any of that. With `--force` it removes the lines even when names can't be put back or hosts can't be read. sidebar's `--no-host` does the same for one host: a host whose names can't be put back stays in the hosts line, so the next run tries again.

## Pattern A: panel extensions (github, mcc)

- The action reads the tab with `session.view` and looks for a block labelled `rex-<name>` in the focused pane's tab.
  - If there is one, it closes it with `block.close`.
  - If not, it opens one with `session.new_split`, running `node panel.js`: github on the right, mcc along the bottom at a quarter of its height. github then fits its own width (36 columns, or the width the user last dragged it to) and mcc its own height with `session.resize_pane`. mcc also moves the border back when a drag leaves it too short for its accounts, and refits when its content changes, past the 60% of the split its first fit stops at if needed (the pane above keeps 1%). When the split can't hold every account, it snaps back once per account count and pane set.
  - The action runs on the machine whose `init.lua` bound the key, but the pane runs on the machine of the server holding the session, which can be a remote host. So when `panel.js` is under `$HOME`, the command is `sh -c 'p=$1; shift; exec node "$HOME$p" "$@"'` with the path relative to `$HOME` as an argument, and the pane's machine finds its own copy at the same `$HOME`-relative path. Otherwise it's `node` with the full path. The pane starts in the focused pane's folder (github) or its machine's default folder, never in the extension's folder.
- The label is the only state: nothing is kept on disk to find the panel again.
- `panel.js` reads `REX_BLOCK` and talks to Rex with `rex api call -s <session>`. It takes the session from `REX_SESSION` when Rex sets it (older Rex did), else asks Rex once for the session holding its pane (`rex api call -s $REX_BLOCK session.view`). github polls every 2 seconds to follow the focused pane and its folder, asks every 4 whether an app on iOS or Android is attached to the session, for its touch layout, and for a repo on github.com reads GitHub's status from githubstatus.com once the last answer is a minute old; mcc reloads usage every 30 seconds, samples the machine's CPU, memory, disk space, network and disk I/O every 5, and reads Claude Code's status from status.claude.com once the last answer is a minute old.
- It shells out to `git` and `gh` or `glab` (github; it also requests `https://www.githubstatus.com/api/v2/status.json` with Node's `fetch`) or `mcc`, `vm_stat`, `netstat` and `ioreg` (mcc; it also requests `https://status.claude.com/api/v2/components.json` with Node's `fetch`), and keeps small state files under `$XDG_STATE_HOME` (default `~/.local/state`).
- github's Resolve and Review run `rex split` to start the chosen profile's agent in a pane to the right of yours (or of the pane the panel follows), and read and write `~/.config/rex-github/profiles.json`.

### The mcc panel as a block (experimental)

With `rex_mcc = { block = true }` in `init.lua` and Rex Server 1.1, `rex-mcc.lua` declares `mcc/rex_mcc_block.lua` with `rex.plugin`, and opens the flavor `com.luongnv.mcc.usage` when the session's server lists it (`block_creator.list`), else the terminal panel. The layout stays in `panel.js`, which sends the block its lines as styled pieces instead of printing them:

`rex_mcc_block.lua` ⇄ `block-helper.js` (JSON lines) ⇄ one `panel.js --block` per open block

What shaped it, as of 1.1.0-preview.2:

- A command ends with the callback that started it, and a block's callbacks run one at a time, so a block that waits for a command ignores keys. Plugin-level callbacks (`rex.after` outside a block) have a queue of their own, so one of them starts the helper and waits for it. That queue also runs one callback at a time, hence one helper for every block.
- A command a plugin starts is stopped after 30 seconds unless it sets `timeout = math.huge`.
- Rex finds a plugin's module only through `package.path`, and its name can't hold a dash.
- The Mac app's server has a short `PATH`, without `node` or even `rex`. The helper gets `rex.exec.login_path()`, and the block calls Rex's API itself.
- In a block, `rex.session.*` and `rex.block(id)` work on the block's session; `rex.call` with a `session_id` fails, since its connection isn't attached. None of them works inside `pcall`, and a block can't call its own methods.
- A block can open in a tab of its own: `session.new_window` takes a `layout` that holds it, and the layout's `options` reach the block as `self.options`.
- `self:input{ title, text }` asks for a line of text on the block's bottom row and returns it, or `nil` on Escape. The block's other callbacks wait until then.
- `self:copy(text)` sends `clipboard_written`, as a terminal's own copy does, and the app puts the text on the clipboard.
- Clicks and the wheel both reach `on.mouse`: `{ kind = "press", button, x, y }`, counted from 1, and `{ kind = "wheel", dy }`.
- A command a plugin starts has `REX_SERVER` in its environment, but not always `REX_BIN_DIR` (1.1.0-preview.2 leaves it out), so it has to find `rex` itself, as `findRex` in the sessions `helper.js` does. That `rex` then works on the server that holds the block, for sessions other than the block's own too.
- To see a block without the app, `rex capture -b BLOCK` prints what it draws and `rex send-key -b BLOCK KEY` presses a key in it. The block starts with its first size, so without an app, call its `resize` method first. While no app shows a block, Rex redraws it at most once a second, except in answer to a key.
- Only the keys named in the type's `keys` reach a block, so every character that can be typed in a text field has to be named. A paste reaches `on.paste` whole, as `{ text }`, but only once the block has a size: before that, it comes as keys.
- `rex.tui.style` takes `fg` as a color name, a number or `#rrggbb`, and `link` for a hyperlink. It ignores a field it doesn't know, with a warning in the server's log.
- Lua has one kind of table, so an empty list in an answer from Rex's API reaches Node as `{}`.

### The github panel as a block (experimental)

`rex_github = { block = true }` does the same for github, with the flavor `com.luongnv.github.panel`, and all of the above holds:

`rex_github_block.lua` ⇄ `block-helper.js` (JSON lines) ⇄ one `panel.js --block` per open block

- `panel.js` reads a key, a paste, a click or a turn of the wheel from the block as the terminal's own bytes for it, through the same `onInput`. So a paste over the lists is dropped, and can't press Merge.
- The action passes the focused pane and its folder as the block's options, as it passes `--target` and `--cwd` to the terminal panel. The panel sends the ones it follows since, which are saved with the block for a restart of the server.
- It still looks at its tab every 2 seconds, through the block.
- `block-helper.js` finds `rex`, which starts the agents, and sets `BROWSER` to `rex-open` as Rex's terminals do.

The full list of what each panel runs is in its README's "What it runs": [github](../github/README.md#what-it-runs), [mcc](../mcc/README.md#what-it-runs).

## Pattern B: watcher extension (sidebar)

`init.lua` is never sent events, so an extension that reacts to them runs a script beside the server.

- When the server loads `rex-sidebar.lua` (`rex.args == nil`), it starts `rex do watcher.lua --all --args '{"state": DIR, "owner": TOKEN}'` with `rex.exec.start{ detach = true }`. `DIR` is `~/.local/state/rex-sidebar`.
  - For each host in `rex_sidebar.hosts`, set in `init.lua`, that watcher starts another with `rex -S HOST do watcher.lua`, here, connected to the host's server, and starts it again within 30 seconds when it ends. It shares the `owner` and `off` files and keeps its own `tabs-HOST.json`.
  - Only one watcher per server may set labels: two would each take the other's labels for names a person gave. Every load writes a new token to `DIR/owner` and starts a watcher with it. A watcher that finds another token there exits, and a new one waits half a second before its first pass, so they never overlap. A config reload therefore also loads updated code.
  - `watcher.pid`, checked with `ps` against the command line, only tells the action whether a watcher runs.
  - An `off` file in the same folder keeps it off across restarts. The action toggles it, and the watcher looks for it every second.
  - When the watcher can't start at load, the reason goes to an `error` file in the same folder, since `rex.log` has no effect in `init.lua`. The next start that works removes it. The action raises the same error itself.
- `watcher.lua` listens to `session_view_changed`, `session_created`, `terminal.title_changed`, `terminal.pwd_changed`, `terminal.process_changed`, `hosts_changed` and `window_closed`. A session is refreshed 0.3 seconds after the first event of a burst, reading only the tabs the burst changed: a `terminal.*` event names its block, so only the tab showing that terminal is read, and a `session_view_changed` reads only the tabs that are new, reopened, renamed or refocused. `session_created`, `hosts_changed` and the first pass read every tab, and a tab not read or labelled in full last time is read at the next refresh of its session. A refresh whose `session.view` fails is tried again, up to three times. Reading a tab means its focused terminal's `title`, `pwd` and `process`, and `list_dir` on its folder and the ones above, up to eight and stopping below the home folder, to find the project, the nearest with `.git`. What `list_dir` finds is remembered for five minutes, and a host where it fails three times in a row isn't asked again for as long. While it fails, or isn't asked, the last answer for a folder stands, so a tab keeps its project until a listing that works says otherwise. The tab's label is set when it would change.
  - It tells a name someone gave a tab from its own label by comparing the label in `session.view` with the last two it set, kept in `tabs.json` and saved before each is set. It never compares with a label event, which can be older than its own latest label.
  - It never changes a session's label, because `rex -s NAME` finds sessions by it.
- `lib.lua` holds the logic that makes no `rex` calls: finding the machine and folder, and building and reading labels.

## Pattern C: block extension (sessions)

sessions has no terminal version: `rex-sessions.lua` declares `rex_sessions_block.lua` with `rex.plugin`, and its action opens the flavor `com.luongnv.sessions.table` in a side panel with `session.new_split`, at the right edge of the tab as github's. The rules under [The mcc panel as a block](#the-mcc-panel-as-a-block-experimental) hold for it too.

`rex_sessions_block.lua` ⇄ `helper.js` (JSON lines), one process with a `Block` for each open panel, which has a `View` and a `Width`

- **The block** only draws the lines it is sent, styles in them included, and passes on keys, clicks and sizes. It does three things the helper asks for: `copy`, `ask` (Rex's prompt) and `quit`. The view's state is saved with the block, so a restart of the server brings it back.
- **The action** finds the panel by its label, in the focused pane's tab only, and closes it. Else it opens one, with the focused pane's folder and ID as options: `folder` says which project to show, and `opener` which pane Resume and Fork split. When the server can't make the block, it says why.
- **`width.js`** fits the panel's width by github's rules: 36 columns or the width last dragged to, kept in `$XDG_STATE_HOME/rex-sessions/width`. The app can even out a tab's splits when its panes change. So a border that moved with other panes in the tab is fitted back, and one that moved with the same panes was dragged. It doesn't poll every 2 seconds as github does: it looks at the tab 500 ms after the last resize, twice after a Resume or Fork, and every 30 seconds. Panes that changed with the border unmoved count as seen once two looks at least 2 seconds apart find the same ones. The panel's columns come from the block's own `open` and `resize` messages. When a call fails, the split stays as it is.
- **`view.js` and `detail.js`** have two layouts: below 60 columns (`NARROW` in `text.js`) a session takes two rows and the details stack. The rows above and below the list are counted from what is drawn, as the filters, keys and tabs wrap.
- **`figures.js`** draws the numbers that open the list and the Overview tab, two rows high in Unicode's sextants (sixths of a cell) and all at one size. `view.js` has them large from 24 rows on (`TALL`), and in the list only when all else fits below them with the longest note, so that neither a note nor the selection moves the list. Else the list has them as bold text, and the Overview only in its rows below.
- **`reader.js`** lists the transcripts in every profile's `projects/`. Claude Code names a project's folder by turning every character but letters and digits into a dash, so the folder name only narrows the search, and the `cwd` inside the transcript decides: the one the folder is named after, as a session can move. A session is known by its ID and that `projects/` folder, which profiles can share (`mcc share`). A summary of each transcript is kept with the size and time of the file it came from: the same size and time means it isn't read again. Prompt history adds the sessions without a transcript, and `sessions/PID.json`, checked with `ps`, the live ones.
- **Actions** run in `helper.js` through the `rex` and `mcc` commands. The list can be 30 seconds old, so each checks again whether the session is live, and a session is busy until its action is done, in every open panel. Focus takes the pane from `REX_BLOCK` in the process's environment, else from the terminals, one of which runs the process or a parent of it.

## Rex API surface

The server must speak API revision 8 or later.

| Call | Used by | For |
| --- | --- | --- |
| `rex.action` | all | Register the extension's action. |
| `rex.bind`, `rex.bindings` | every `install.js` (inside `rex do`) | List the keys `init.lua` binds, in Rex's normalized form. |
| `rex.args` | `install.js` scripts, sidebar | Script arguments; also how `rex-sidebar.lua` tells a `rex do` run from a server load. |
| `rex.call("session.view")` | github, mcc, sessions, sidebar | Read a session's windows, layers and blocks. |
| `session.list_clients` (via `rex api call`) | github `panel.js` | Whether a phone is attached, for the touch layout. An error leaves the layout as it is. |
| `rex.call("session.new_split")` | github, mcc, sessions | Open the panel. |
| `rex.plugin`, `rex.block_type`, `rex.tui.style`, `rex.call("block_creator.list")` | sessions, and github and mcc when asked for | A block Rex draws (Rex Server 1.1). |
| `rex.call("block.close")` | github, mcc, sessions | Close the panel. |
| `rex.call("block.method", { method = "process" })` | github (Lua and `panel.js`), mcc `panel.js`, sessions | The program running in a pane, and its folder. |
| `rex.call("session.list")` | sidebar | Every session, at start and when it's turned off. |
| `rex.call("session.set_window_label")` | sidebar | Name a tab. |
| `rex.call("server.status")`, `rex.call("hosts.list")` | sidebar | Whether a block runs on another host, and that host's label. |
| `rex.block.call` (terminal `title`, `pwd`, `process`, `list_dir`) | sidebar | What a tab runs, where, and in which project. |
| `rex.on`, `rex.after`, `rex.every`, `rex.stop` | sidebar's watcher | Events, debounce, and the `off` check. |
| `rex.exec`, `rex.exec.start`, `rex.json`, `rex.log` | sidebar | Run `ps`, `mkdir` and `hostname`; start the watcher; keep `tabs.json`; log a failed Rex call from the watcher at the `debug` level. |
| `session.resize_pane` (via `rex api call`) | github and mcc `panel.js`, sessions `width.js` | Fit the panel's width (github, sessions) or height (mcc). |
| `rex api call`, `rex split` (CLI) | github and mcc `panel.js`, sessions `helper.js` | Talk to Rex from the panel; start the agent pane, or resume a session. |
| `target.resolve`, `session.list`, `session.view`, `block.method` `process` (via `rex api call`), `rex focus`, `rex do session.select` (CLI) | sessions `helper.js` | Find the pane of a live session, and go there. |
| `session.view`, `block.method` `size` (via `rex api call`) | sessions `helper.js` and `width.js` | Find the pane Resume and Fork split, and measure the panel's tab. |

## Design principles

- **Self-contained folders.** The duplication between them is deliberate: each extension can be installed, removed and versioned on its own.
- **No dependencies.** Plain Node and Lua 5.1, no npm packages.
- **No hidden state.** Panels are found by their label. sidebar's watcher keeps a pid file, an `owner` token, an `off` file, an `error` file and `tabs.json`, listed in its README.
- **"What it runs" is a contract.** Everything runs as your user with no sandbox, so each README says what it runs and writes. See [SECURITY.md](../SECURITY.md).

## Testing

- Each folder runs its own tests with `node --test`.
- `install.test.js` points `REX_<NAME>_REX` at a stand-in `rex` script, steered by `FAKE_REX_LOG` and `FAKE_REX_REJECT`, and `REX_CONFIG` at a temporary file.
- `github/test/panel.test.js` replaces `child_process.spawn` and `execFile` to fake `git`, `gh`, `glab` and `rex`.
- `mcc/test/block.test.js` runs `block-helper.js` with a stand-in panel, then with the real `panel.js` and a stand-in `mcc`, and `rex_mcc_block_spec.lua` against a stand-in for Rex's block API.
- `github/test/block.test.js` does the same for github, with a stand-in `git` and `gh`, and `rex_github_block_spec.lua`.
- `sessions/test/reader.test.js` reads transcripts in a temporary home folder, `view.test.js` presses keys and clicks in frames with no Rex, `figures.test.js` compares drawn numbers with what they should look like, `width.test.js` drags and splits a tab made up in the test, and `helper.test.js` runs `helper.js` with a stand-in `rex` and `mcc`. `lua.test.js` runs its two Lua specs.
- `github` and `mcc` run `test/rex_<name>_spec.lua` under Lua 5.1 or LuaJIT through `test/rex_<name>.test.js`. `sidebar` runs its three specs, with a stand-in `rex` for the watcher and the loader, through `test/lua.test.js`.

How to run them is in [DEVELOPMENT.md](DEVELOPMENT.md#run-the-checks).
