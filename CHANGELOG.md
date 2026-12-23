# Changelog

## 2.0.2 (not released yet)

- The counter, hover cards and settings now match Claude's own look, in light and dark mode.
- Point at a bar, the Peak badge or a button to see what it means, including your plan, what is left and reset times. The expand arrow is gone.
- Pro and Max accounts are no longer treated as Free for up to a day after an upgrade. Refresh also rechecks the plan.
- Estimated token totals for limits are gone. They were guesses; Claude reports only percentages.
- Claude Desktop installs new versions by itself when you quit Claude. You can turn this off in Settings.
- Settings has a cleaner layout, one "Copy report" button for bug reports, and debug tools under Advanced.
- Settings no longer jumps or flashes.
- The header placement is used whenever there is room.
- A short message replaces empty bars when there is no reading yet.
- Fonts are no longer loaded from Google.
- One Mac installer app for Intel and Apple Silicon. It needs no Node.js or Terminal. Windows has a beta version.
- Preview: the `ccu` command, which does not need Node.js.

## 2.0.1

- Session and weekly usage now appear together in the header, sidebar, or inside the chatbox.
- The compact settings panel lets you switch placements immediately. The chatbox strip adapts to narrower widths.

## 2.0.0

- Usage opens from a sidebar chip by default. Choose Header chip or Above composer in General settings. The popover shows usage rings and local reset times. Panel and meter animations follow the system reduced-motion preference.

- Installers verify the checksum of a versioned release download. Launcher binaries are distributed with releases.
- In-app updates show the version and ask for confirmation. The tracker verifies both the checksum and the publisher’s Ed25519 signature before installing.
- Desktop downloads use approved HTTPS hosts and private cache directories. Cached installers undergo the same publisher checks as fresh downloads.
- Uninstall lists the folders to remove, requires typed confirmation, preserves Claude account data, and offers to reinstall official Claude Desktop.
- Detailed network diagnostics are opt-in. Debug reports redact private data and omit request and response bodies.
- Tracker values are rendered as text. Extension resources and page messages are restricted to Claude.
