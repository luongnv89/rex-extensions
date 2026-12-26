# Changelog: Claude Code sessions

## Unreleased

## 0.2.0 (2026-12-26)

### Added

- **The panel keeps its width ([#169](https://github.com/luongnv89/rex-extensions/issues/169)).** It opens 36 columns wide, at most half the tab, or as wide as you last dragged it, and goes back to that when Rex evens out the tab's splits.

### Changed

- **The numbers stand out ([#170](https://github.com/luongnv89/rex-extensions/issues/170)).** The sessions, the full transcripts, the live ones, what they cost and the pull requests are drawn two rows high at the top of the panel, all the same size. A session's **Overview** opens the same way, with its duration, cost, turns, prompts and pull requests. In a panel of fewer than 24 rows, or a very narrow one, the list keeps its numbers on its first lines, in bold, and the **Overview** has them only among its other details.
- **The sessions open in a side panel ([#169](https://github.com/luongnv89/rex-extensions/issues/169)).** The **Claude Code Sessions** action opens a panel on the right of the current tab, as rex-github does, instead of a tab of its own. In that tab the key closes it, and each tab has its own panel.
- **Laid out for a panel ([#169](https://github.com/luongnv89/rex-extensions/issues/169)).** Below 60 columns a session takes two rows, and the details stack what stands side by side in a wide block. The filters, keys and tabs wrap instead of being cut, at any width.
- **Resume and Fork open next to your pane ([#169](https://github.com/luongnv89/rex-extensions/issues/169)).** They split the pane you opened the panel from, else another terminal of the tab, and the panel only when there is none.
- **Colors to skim a session's values by.** In the list, the time is blue, the cost yellow and the profile magenta. Before, the time and the cost were dim, and the profile plain.

### Fixed

- **Resume, Fork and Focus find Rex.** They failed with "rex isn't installed" where Rex starts the panel's helper without `REX_BIN_DIR` and the login shell's `PATH` doesn't have `rex`. They now also look in the Rex app's own folder. The panel keeping its width needed this too.
- **The details leave out what isn't known ([#169](https://github.com/luongnv89/rex-extensions/issues/169)).** A session without a duration, cost or changed lines said "false" for them.

## 0.1.0 (2026-12-25)

### Added

- **The sessions of a project, from every mcc profile ([#153](https://github.com/luongnv89/rex-extensions/issues/153)).** Finds the Claude Code sessions started in a project, its subfolders and its git worktrees, in the default profile and every mcc profile, under the names mcc gives them. It marks the ones running now, and lists those whose transcript is gone by the prompts you typed. Sessions that moved to another folder, that profiles share, or that ran in a worktree since removed each count once.
- **What each session did ([#154](https://github.com/luongnv89/rex-extensions/issues/154)).** Reads each session's title, times, duration, cost, tokens and pull requests from its transcript. It reads only the transcripts that changed, and keeps a small summary of each one, so the numbers are still there after Claude Code deletes the transcript.
- **A tab with the project's sessions ([#155](https://github.com/luongnv89/rex-extensions/issues/155)).** The **Claude Code Sessions** action opens a tab for the project the focused pane is in, drawn by Rex itself, which needs Rex Server 1.1. In that tab it closes it, and from another tab it goes back to the one that shows the project. An error shows in the tab, with **r try again**, and a server that can't draw the tab says what it needs.
- **Stats and a table ([#156](https://github.com/luongnv89/rex-extensions/issues/156)).** The number of sessions, how many have their full transcript, how many are live, what they cost by Claude Code's own estimate, and the pull requests they made. Below, a row for each session with when it was last active, its profile, title, duration, cost and a button. One whose transcript is gone says **prompts only**. The sessions are read again every 30 seconds, and with **r**.
- **Sort, filter and search ([#157](https://github.com/luongnv89/rex-extensions/issues/157)).** Sort by any column with **s** and **o** or a click on its name, filter by profile with **p** and by status with **t**, and search titles, prompts, IDs, branches and pull request numbers with **/**. **0** clears it all.
- **Focus, Resume and Fork ([#158](https://github.com/luongnv89/rex-extensions/issues/158)).** The button of a live session goes to its pane. That of an ended one opens it again in a split, under its own profile and in its own folder, and **f** opens a copy of it.
- **Copy ID and Delete ([#159](https://github.com/luongnv89/rex-extensions/issues/159)).** **c** copies a session's full ID. **x**, pressed twice but not as a double click, deletes the session with `mcc transcripts clean`, which keeps those that are running or were active in the last hour.
- **A session in detail ([#160](https://github.com/luongnv89/rex-extensions/issues/160), [#161](https://github.com/luongnv89/rex-extensions/issues/161)).** **enter** or a click on a row opens it in six tabs. **Overview** has its ID, profile, status, models, effort, cost, tokens, lines changed, branches, pull requests, files and sizes. **Trace** is a timeline of prompts, tool calls, errors and turn times, **Prompt** every prompt you typed and the recaps, **Context** the token and cache use of each model with the skills and tools used, **Tasks** its subagents, and **Data** the raw records, page by page.
- **`install.js` ([#162](https://github.com/luongnv89/rex-extensions/issues/162)).** Adds the extension to `init.lua` on `cmd+shift+o`, or the first free key of its list, and `--remove` takes it out again.
