# Heading Helper

Edit a note's structure directly in Obsidian. Click an H1–H6 badge beside a heading to change its level, or promote a whole section and bring its children along. One undo restores the original levels.

![Promoting Setup with Installation and Configuration nested beneath it](docs/section.gif)

## Getting started

[Install Heading Helper](https://community.obsidian.md/plugins/heading-helper) from **Settings → Community plugins → Browse** and enable it. Open a Markdown note in editing mode. Click a heading badge or open the command palette and search for **Heading Helper**.

## Reorganize a note

Place the cursor in a section and choose **Promote section** or **Demote section**. The section ends just before the next heading of equal or higher rank. The example below promotes Setup by one level. Troubleshooting stays at H2.

| Before | After |
| --- | --- |
| ![Setup at H2](docs/before.png) | ![Setup at H1](docs/after.png) |

- Move a section up or down, duplicate it or extract it into a new note.
- Insert a sibling or child heading, copy a heading link or fold headings at a chosen level.
- Run **Preview and repair heading hierarchy** to review skipped levels before applying changes.

## Keyboard shortcuts

Open **Settings → Hotkeys**, search for **Heading Helper** and assign shortcuts. These are suggested bindings. Choose available combinations on your device.

| Command | macOS | Windows and Linux |
| --- | --- | --- |
| Cycle heading level | ⌘ ⇧ H | Ctrl Shift H |
| Promote section | ⌘ ⌥ ← | Ctrl Alt ← |
| Demote section | ⌘ ⌥ → | Ctrl Alt → |

Select several lines to change multiple heading levels together. Use **Set as heading 1** through **Set as heading 6** for an exact level, or **Set as paragraph** to remove the heading marker.

## Settings

- **Cycling** — Choose the levels you use. Try `H1,H2,H3,List,Text` for an outline that includes bullets and paragraphs.
- **Navigation** — Turn on breadcrumbs to jump to a parent section.
- **Appearance** — Choose badge style, size, opacity and per-level colors. Hide badges until hover on desktop or exclude selected folders and files.
- **Hierarchy** — Configure warnings for skipped levels and choose whether to allow overrides.

## Manual installation

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/sidkhuntia/obsdian-headings-helper/releases/latest). Place all three in `.obsidian/plugins/heading-helper/` inside your vault, reload Obsidian and enable Heading Helper.

[Report an issue](https://github.com/sidkhuntia/obsdian-headings-helper/issues) · [MIT license](LICENSE)
