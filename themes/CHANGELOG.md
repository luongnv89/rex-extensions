# Changelog: themes

## Unreleased

## 0.1.0 (2026-12-16)

### Added

- Eight Rex themes converted from the pi-extensions themes: `aura`, `neon-green`, `neon-green-light`, `omarchy`, `opencode`, `synthwave-84`, `zed-dark` and `zed-light`, each a Ghostty theme file that Rex imports as a custom theme.
- `convert.js`: turns a pi theme into a Ghostty theme file, picking the 16 terminal colors by hue from the theme's own colors, so no two of the six colors match.
- `install.js`: installs one, several (`NAME...`) or all (`--all`) of the themes through Rex's Import Theme File action, keeps the themes you had selected on macOS, or switches to one with `--use NAME`. `-C CLIENT` picks the Rex app.
