# Changelog: Claude Code sessions

## Unreleased

### Added

- **The sessions of a project, from every mcc profile ([#153](https://github.com/luongnv89/rex-extensions/issues/153)).** Finds the Claude Code sessions started in a project, its subfolders and its git worktrees, in the default profile and every mcc profile, under the names mcc gives them. It marks the ones running now, and lists those whose transcript is gone by the prompts you typed.
- **What each session did ([#154](https://github.com/luongnv89/rex-extensions/issues/154)).** Reads each session's title, times, duration, cost, tokens and pull requests from its transcript. It reads only the transcripts that changed, and keeps a small summary of each one, so the numbers are still there after Claude Code deletes the transcript.
- **A tab with the project's sessions ([#155](https://github.com/luongnv89/rex-extensions/issues/155)).** The **Claude Code Sessions** action opens a tab for the project the focused pane is in, drawn by Rex itself, which needs Rex Server 1.1. In that tab it closes it, and from another tab it goes back to the one that shows the project. An error shows in the tab, with **r try again**, and a server that can't draw the tab says what it needs.
- **Stats and a table ([#156](https://github.com/luongnv89/rex-extensions/issues/156)).** The number of sessions, how many have their full transcript, how many are live, what they cost by Claude Code's own estimate, and the pull requests they made. Below, a row for each session with when it was last active, its profile, title, duration, cost and a button. One whose transcript is gone says **prompts only**. The sessions are read again every 30 seconds, and with **r**.
- **Sort, filter and search ([#157](https://github.com/luongnv89/rex-extensions/issues/157)).** Sort by any column with **s** and **o** or a click on its name, filter by profile with **p** and by status with **t**, and search titles, prompts, IDs, branches and pull request numbers with **/**. **0** clears it all.
- **Focus, Resume and Fork ([#158](https://github.com/luongnv89/rex-extensions/issues/158)).** The button of a live session goes to its pane. That of an ended one opens it again in a split, under its own profile and in its own folder, and **f** opens a copy of it.
- **Copy ID and Delete ([#159](https://github.com/luongnv89/rex-extensions/issues/159)).** **c** copies a session's full ID. **x**, pressed twice, deletes the session with `mcc transcripts clean`, which keeps those that are running or were active in the last hour.
