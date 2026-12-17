# Changelog: sidebar

## Unreleased

### Added

- Sidebar labels: each tab's line in the left sidebar reads `<machine> · <folder> · <title>`, so a title that's cut off still leaves the machine and project in view. Labels follow the tab's folder, machine and title, work over ssh, and keep the names you give tabs. Session names are left alone. (#101)
- The `sidebar_labels` action (**Sidebar Labels**, `cmd+shift+l`) turns the labels off, which puts every tab's name back, or on again.
- `install.js` adds the extension to `init.lua`; `--remove` stops it, puts the names back and takes it out.
