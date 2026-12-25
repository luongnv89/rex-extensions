# Changelog: Claude Code sessions

## Unreleased

### Added

- **The sessions of a project, from every mcc profile ([#153](https://github.com/luongnv89/rex-extensions/issues/153)).** Finds the Claude Code sessions started in a project, its subfolders and its git worktrees, in the default profile and every mcc profile, under the names mcc gives them. It marks the ones running now, and lists those whose transcript is gone by the prompts you typed.
- **What each session did ([#154](https://github.com/luongnv89/rex-extensions/issues/154)).** Reads each session's title, times, duration, cost, tokens and pull requests from its transcript. It reads only the transcripts that changed, and keeps a small summary of each one, so the numbers are still there after Claude Code deletes the transcript.
