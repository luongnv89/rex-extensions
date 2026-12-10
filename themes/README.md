# themes

Eight color themes for Rex, converted from the [pi-extensions](https://github.com/luongnv89/pi-extensions) themes for the pi coding agent. Each one is a Ghostty theme file, which Rex imports as a custom theme. `install.js` installs one, several or all of them.

| Theme | Appearance |
| --- | --- |
| `aura` | dark |
| `neon-green` | dark |
| `neon-green-light` | light |
| `omarchy` | dark |
| `opencode` | dark |
| `synthwave-84` | dark |
| `zed-dark` | dark |
| `zed-light` | light |

## Install

```sh
node themes/install.js                   # list the themes
node themes/install.js aura zed-light    # install these
node themes/install.js --all             # install every theme
node themes/install.js --use aura --all  # install every theme and switch to aura
```

Then pick a theme in Rex's Settings > Theme, or with **Change Theme…** in the command palette. A dark theme becomes your dark-mode theme and a light theme your light-mode theme.

`install.js` runs Rex's **Import Theme File** action (`rex do client.theme.import path=…`) once for each theme. That action also switches to the theme it imports, so on macOS `install.js` reads your dark and light themes first and puts them back afterwards. With `--use NAME` it makes that theme your theme for its appearance instead (a light theme becomes your light-mode theme, so you see it when Rex is in light mode) and leaves the other appearance's theme as it was. On other systems it can't read which theme you had, so Rex ends on the last theme installed for each appearance.

| Option | What it does |
| --- | --- |
| `NAME...` | Install these themes. |
| `--all`, `-a` | Install every theme. |
| `--use NAME`, `-u NAME` | Make this your dark or light theme afterwards, as it is a dark or light theme. It is installed too. |
| `-C CLIENT`, `--client CLIENT` | Install into this Rex app, by its label from `rex client ls`. Without it, `rex` picks the app, as `REX_CLIENT` says when it's set. |
| `--list`, `-l` | List the themes. |

The Rex app reads the theme file itself, so it must run on the machine that has this folder.

**Update:** run `install.js` again. Rex replaces a custom theme of the same name, so you never get two.

**Remove:** delete the theme in Rex's Settings > Theme. Rex has no command for it.

## How the themes are made

A pi theme colors an agent's interface, not a terminal: it names colors such as `text`, `error`, `success` and `syntaxKeyword`, and has no 16-color palette. `convert.js` builds one:

- **Background, text, cursor:** the theme's page background (its `export.pageBg`, else its `bg` var), `text` and `accent`.
- **Selection:** the theme's `selection` var, else `selectedBg`. pi uses `selectedBg` for a list row, often too close to the page to show selected text, so a faint one is moved toward the accent until it stands out. Selected text is the theme's text, or a brighter one where that doesn't read on it.
- **Red, green, yellow, blue, magenta, cyan:** for each, the theme's own color nearest that hue, among colors saturated enough and readable on the background. A color the theme names for the slot, such as `error` for red or a `blue` var, wins a near tie. No color fills two slots. A slot no color comes near gets one made at its hue, with the saturation and lightness of the theme's other colors.
- **Black, white and the bright colors:** mixed from the text and background, and each color a step brighter on a dark theme, or darker on a light one.
- **Dark or light:** from whether the background is darker than the text.

To convert pi themes again, or new ones:

```sh
node themes/convert.js ../pi-extensions/themes/*.json            # write each into themes/
node themes/convert.js --stdout ../pi-extensions/themes/aura.json  # print one
node themes/convert.js --out DIR theme.json ...                   # write them to DIR
```

## Test

```sh
cd themes && node --test
```

The tests use a fake `rex` and a fake `defaults`, set with `REX_THEMES_REX` and `REX_THEMES_DEFAULTS`, so they never touch your Rex app.
