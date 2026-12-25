# Claude Code sessions for Rex

Every Claude Code session of the project you're in, from every [mcc](https://github.com/luongnv89/mcc) profile, in a side panel: what each one did, what it cost, and a button to go back to it.

```
 api                      r Refresh
 🬩 🬓🬓🬓🬓   🬋🬓🬚🬓  🬩     ~$🬓🬓🬚🬃🬚🬃  🬋🬓🬚🬃
 🬷🬏🬂▌🬂▌   🬴🬐🬴▌  🬷🬏      🬂▌🬰▌🬰▌  🬴🬐🬰▌
 sessions full  live  cost      PRs
────────────────────────────────────
 / Search   p Profile: all
 t Status: all   s Sort: time ↓
 TIME↓ PROFILE TITLE DURATION COST
›● Upgrade the database dr… [Focus]
   now            22m       –  work
   Review pull request 148 [Resume]
   Dec 23 22:26  6h08  $31.32  work
   Fix the login redirect  [Resume]
   Dec 23 15:53  2h11  $36.88  home
   /release 0.3        prompts only
   Nov 24 16:40   28m       –  home

                         1–4 of 144
 enter Details   space Focus
 c Copy ID   q Close
```

## Install

```sh
node ~/.config/rex/rex-extensions/sessions/install.js
```

`install.js` adds three lines to `init.lua`, checks the result with `rex config check`, keeps the old file as `init.lua.bak-rex-sessions`, and runs `rex config reload`. See the [main README](../README.md#install) for the details all the extensions share.

```lua
-- rex-sessions: the Claude Code sessions of a project (https://github.com/luongnv89/rex-extensions/tree/main/sessions)
dofile("/Users/you/.config/rex/rex-extensions/sessions/rex-sessions.lua")
rex.bind("cmd+shift+o", "claude_sessions")
```

The key is `cmd+shift+o`, or the first free one of `cmd+alt+o`, `ctrl+shift+o`, `cmd+shift+y` and `ctrl+alt+o`. Pass a key to choose: `node sessions/install.js ctrl+alt+p`.

## Use

Press the key in a pane of your project, pick **Claude Code Sessions** in the command palette, or run `rex do claude_sessions`. The panel opens on the right of the tab, 36 columns wide: about the width of Rex's sidebar. It takes at most half the tab. Press the key again in that tab, from any pane, to close it. Each tab has a panel of its own.

Drag the border on its left to make it wider or narrower: the panel keeps that width from then on, also when a pane opens or closes in the tab and Rex evens out the tab's splits, and when you open it again, after Rex restarts too. Resizing Rex's window doesn't change the width it keeps. When a pane someone else opened or closed left the border where it was, the panel can take half a minute to notice, and it undoes a drag made before that once.

The project is the git repo the pane's folder is in, with its subfolders and all its worktrees. Outside git, it's that folder and what is below it.

### The list

It opens with the project's numbers: its sessions, those with a full transcript, the live ones, their cost and the pull requests they made. From 24 rows on they are drawn large, two rows high and all the same size: side by side, with a cost from $1,000 on as `~$1.6k` when that makes them fit, else in two rows of numbers. A shorter or very narrow panel has them as bold text at the top, and more room for the list. Each session has its title and a button, and below them when it was last active, its duration, cost and profile. The time is blue, the cost yellow and the profile magenta, to find them down the list.

- **Live** sessions have a green `●`. Their button, **Focus**, goes to the pane they run in.
- **Ended** ones have **Resume**, which opens the session under its own profile, in a split to the right of the pane you opened the panel from. When that pane is gone, it's another terminal of the tab, and with none left, the session opens to the left of the panel.
- **prompts only** marks a session whose transcript Claude Code has deleted, which it does after 30 days unless you change `cleanupPeriodDays`. Its prompts are still known, and so are its numbers if the list was open while the transcript was there.
- **can't be read** marks one whose transcript is there, but belongs to another user or has permissions that keep you out.

| Key | What it does |
| --- | --- |
| `↑` `↓` or `k` `j`, `pageup` `pagedown`, `home` `end` | Move |
| `enter` | Open the session's details |
| `space` | The row's button: Focus or Resume |
| `f` | Fork: open a copy of the session in a split, and leave the original as it is |
| `c` | Copy the session's full ID |
| `x`, then `x` again a second later | Delete the session. A double click or a key held down doesn't count as the second press |
| `/` | Search titles, prompts, IDs, branches and pull request numbers (`#148`). `enter` applies it |
| `p`, `t` | Show one profile, or one status; press again for the next |
| `s`, `o` | Sort by the next column, or turn the order around |
| `0` or `esc` | Clear the search and the filters |
| `r` | Read the sessions again. They're also read again every 30 seconds |
| `q` | Close |

Everything also works by click: a column's name sorts by it, and a session opens its details. From 60 columns on, the list is a table with a row for each session. It leaves out the cost first, then the duration and the profile, when there's no room for them.

### The details

`enter` or a click on a session opens it in six tabs. `1` to `6`, `tab` or `←` `→` change tab, and `esc` goes back to the list.

| Tab | Shows |
| --- | --- |
| Overview | Its duration, cost, turns, prompts and pull requests, large as in the list from 24 rows on, then ID, profile, status, times, models, effort, cost, tokens, lines changed, branches, pull requests, files and their sizes |
| Trace | A timeline of prompts, replies, tool calls and how long they took, errors, and the time each turn took |
| Prompt | Every prompt you typed, and Claude Code's recaps |
| Context | Tokens, cache use and cost of each model, the size of the context, and the skills and tools used |
| Tasks | Each subagent's state, type, model, time and description |
| Data | The transcript's raw records, 20 a page: `n` for the next page, `p` for the one before |

### What the numbers mean

- **Cost** is Claude Code's own estimate, which it writes when a session closes. A live session that never closed has none yet. A `+` means that work was done since.
- **Duration** is how long Claude Code was open, as it recorded it, so a session left open overnight has a long one. Overview also shows how much of it Claude worked. Without a recorded duration, it's the time from first to last activity.
- **Tokens** count subagents too, once the session has closed.

### Delete

Delete runs `mcc transcripts clean` on that one session, which removes its transcript, subagents, tool outputs, undo snapshots and task list for good. A session that profiles share (`mcc share`) goes for all of them. mcc keeps a session that is running or was active in the last hour, and the panel then says so. Claude Code's prompt history keeps the prompts, so the session stays in the list, as **prompts only**.

## Needs

- **Rex Server 1.1**, which is in Rex's preview channel. Its Lua block API is experimental, so an update of Rex can break this extension. There is no terminal version.
- Node 20 or later, as `node` on the `PATH` your login shell sets.
- Claude Code. `mcc` is optional: without it you see the default profile, and can't delete.
- `git`, to find a project's worktrees.

It covers Claude Code sessions on the machine Rex's server runs on, not other agents or other machines.

## What it runs

- `node helper.js`, one for all open panels, for as long as one is open.
- Each time it reads the sessions: `git worktree list --porcelain` in the project, and `ps` to check which sessions still run.
- **Focus:** `ps` for the pane the session was started in and, when it doesn't say, `rex api call` to ask each terminal which program it runs. Then `rex focus`, and `rex do session.select` when the pane is in another Rex session.
- **The panel's width:** `rex api call` with `session.view` to read the tab's panes and borders, `block.method` `size` for the columns of the pane beside it, and `session.resize_pane` to set the width. It fits the width when the panel opens and when the panes of its tab change, and looks at the tab after each resize, after Resume and Fork, and every 30 seconds.
- **Resume and Fork:** `rex api call` with `session.view` to find the pane to split. Then `rex split` with `mcc run --profile NAME -- --resume ID`, and `--fork-session` for a fork. Without mcc, it runs `claude --resume ID`.
- **Delete:** `mcc transcripts clean --session ID --account NAME --yes`, after the second press.
- `install.js` runs `rex config check`, `rex config reload` and `rex do`.

It sends nothing over the network. Claude Code does, once you resume a session.

**It reads,** in `~/.claude` and each mcc profile's folder: `projects/` (the transcripts and their subagents), `history.jsonl` (your prompts) and `sessions/` (what runs now). From `~/.mcc/config.toml` it takes each profile's name and folder.

**It writes** a small file for each session of a project you opened, in `~/.local/state/rex-sessions/summaries/`, or below `$XDG_STATE_HOME` when that's set. It holds what the list shows, such as the title, first prompt, cost and pull requests, so that the numbers outlive the transcript. In `projects/` beside it, it keeps the paths of a project's worktrees, so that the sessions of one you removed still count. In `width`, also beside it, it keeps the width in columns you last dragged the panel to: delete it to go back to 36. Only you can read them, and you can delete the folder at any time. Rex keeps the panel's sort, filters and search with the panel.

## Limits

- A session that ran in a worktree outside the project's folder, removed before you first opened the list, isn't found.
- Transcripts Claude Code deleted before you first opened the list left only their prompts.
- Focus can't reach a session that runs outside Rex, such as in the Claude app. When its pane is in another Rex session, the Rex app switches to it only if it allows Remote Control; otherwise the panel names the session to switch to.
- Resume needs the folder the session ran in.

## Troubleshooting

- **`rex-sessions: this session's Rex server doesn't have its block`.** The server is older than 1.1, or its `init.lua` doesn't load the extension. `rex version` shows the version, and `rex server status` lists the plugins that run. After installing, run `rex config reload`.
- **`rex-sessions: its plugin isn't running`.** `rex server status` says why, and `rex server logs` more.
- **`can't run node` in the panel.** `node` isn't on the `PATH` of your login shell. Fix that, then press `r`.
- **`rex-sessions: can't tell which folder this tab is in`.** The tab has no terminal. Focus one in your project first.
- **A profile shows its folder's name.** mcc's `config.toml` doesn't have it. `mcc list` shows the ones it knows.
- **`Not removed: can't tell where the lines of rex-sessions in FILE start and end`.** One of its lines shares a line or a statement with code of yours. Nothing was changed: take the lines out by hand, starting at the line it names.

## Remove

```sh
node ~/.config/rex/rex-extensions/sessions/install.js --remove
rm -rf ~/.local/state/rex-sessions
```

The first line takes the extension out of `init.lua`, and the second deletes the summaries and the width it kept.
