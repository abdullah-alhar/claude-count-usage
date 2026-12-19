# Roadmap Plan

Detailed per-branch prompts will come later from the designer/reviewer.

| Order | Branch | Goal | Status |
| --- | --- | --- | --- |
| 1 | `fix/mac-crash-on-open` | Claude Desktop shows "quit unexpectedly" after install on macOS. Needs diagnostics first (crash report, integrity hash vs real asar header SHA-256, codesign verify). | todo |
| 2 | `fix/win-x64-asar-integrity` | On one real Windows 11 x64 machine the install ends in an Electron asar integrity FATAL; another x64 machine installs but shows no counter. | todo |
| 3 | `fix/usage-values-empty` | Sidebar shows "— / Send a message" while Claude's own footer shows real usage. | todo |
| 4 | `feat/self-heal` | Claude Desktop auto-updates replace the patched app, and on macOS the update is applied on quit, so the bars vanish after restart. Add a marker file inside the asar plus a heal command that re-applies the patch, run by a LaunchAgent (macOS) or Scheduled Task (Windows), always resolving the NEWEST `app-*` folder on Windows. | todo |
| 5 | `fix/ui-idempotent-mount` | The UI gets removed when React re-renders. Mount idempotently with a `MutationObserver` (debounced with `requestAnimationFrame`) plus a slow interval safety net, and use fallback selectors. | todo |
| 6 | `feat/ui-unify` | Fix the UI problems listed in `docs/UI-AUDIT.md`. | todo |
| 7 | *(later, not now)* | Go rewrite of the installer/healer (`asar`, `integrity`, `patch`, `platform`, `heal`, `update`, `doctor`), validated byte-for-byte against the Node output. | todo |
