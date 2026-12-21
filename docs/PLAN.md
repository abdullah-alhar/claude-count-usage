# Roadmap Plan

Status reflects the merged code and reports in `docs/reports/`.

| Order | Branch | Goal | Status |
| --- | --- | --- | --- |
| 1 | `fix/mac-crash-on-open` | Claude Desktop shows "quit unexpectedly" after install on macOS. Needs diagnostics first (crash report, integrity hash vs real asar header SHA-256, codesign verify). | not reproduced |
| 2 | `fix/win-x64-asar-integrity` | On one real Windows 11 x64 machine the install ends in an Electron asar integrity FATAL; another x64 machine installs but shows no counter. | skipped (no Windows machine) |
| 3 | `fix/usage-values-empty` | Sidebar shows "— / Send a message" while Claude's own footer shows real usage. | done — merged; each meter keeps the newest usable reading per organization, cached values are dimmed with their time, and paid gaps use retry backoff (`docs/reports/fix-usage-values-empty.md`) |
| 4 | `feat/self-heal-detect` | Claude Desktop auto-updates replace the patched app, and on macOS the update is applied on quit, so the bars vanish after restart. Add a marker file inside the asar plus a heal command that re-applies the patch, run by a LaunchAgent (macOS) or Scheduled Task (Windows), always resolving the NEWEST `app-*` folder on Windows. | done on macOS — merged marker, heal command, opt-in scheduler, fail-closed running checks, simulation and path/runtime guards; `--with-heal` remains default off (`docs/reports/feat-self-heal-detect.md`, `docs/reports/feat-self-heal-detect-2.md`, `docs/reports/feat-self-heal-detect-3.md`, `docs/reports/feat-heal-simulate.md`, `docs/reports/fix-heal-app-path-guard.md`, `docs/reports/fix-heal-runtime-guard-subdirs.md`). Windows Scheduled Task and live Windows checks: skipped (no Windows machine) |
| 5 | `feat/heal-status`, `chore/heal-status-wording` | Read-only heal diagnostics, side-effect-free registration preview, and clear wording for a never-enabled install. | done — merged (`docs/reports/feat-heal-status.md`, `docs/reports/chore-heal-status-wording.md`) |
| 6 | `feat/heal-enable-only` | Scheduler-only macOS enable and disable commands with read-only previews. | done — merged (`docs/reports/feat-heal-enable-only.md`) |
| 7 | `fix/heal-agent-dir` | Keep the heal agent in a stable sibling directory that survives payload and runtime updates. | done — merged (`docs/reports/fix-heal-agent-dir.md`, `docs/reports/fix-heal-self-copy-tests.md`) |
| 8 | `feat/doctor` | Read-only macOS diagnostics report for patch state, hashes, signature, quarantine, agent state, crash filename and heal log lines. | done on macOS — merged; doctor reports Windows as unsupported (`docs/reports/feat-doctor.md`) |
| 9 | `fix/ui-header-overlap` | Keep the header placement inside the header band without covering Claude controls; add obstacle scan, header observer and 3-second safety net. | done — merged (`docs/reports/fix-ui-header-overlap.md`, `docs/reports/fix-ui-header-overlap-2.md`) |
| 10 | `fix/length-stats-anchor` | Restore the top-bar length stats (`Length`, `Cost`, `Cached for`) by resolving the chat title anchor with fallback selectors and diagnostics. | done — merged (`docs/reports/fix-length-stats-anchor.md`, `docs/reports/fix-length-stats-anchor-2.md`) |
| 11 | `feat/ui-severity-colors` | Restore normal/warning/critical severity colors at fixed 70% and 90% thresholds. | done — merged (`docs/reports/feat-ui-severity-colors.md`) |
| 12 | `feat/unify-thresholds` | Unify bar/percentage severity colors, status alerts and settings text on 70% and 90%. | done — merged (`docs/reports/feat-unify-thresholds.md`) |
| 13 | `chore/test-isolation` | Isolate installer tests in a temporary HOME and update workflow rule 7. | done — merged (`docs/reports/chore-test-isolation.md`) |
| 14 | `chore/go-prep`, `chore/go-asar-integrity-tests` | Test-only Go/Node ASAR comparison harness for the planned Go port. | done — merged; 38 passing comparison cases in `tests/go-parity/` (`docs/reports/chore-go-prep.md`, `docs/reports/chore-go-asar-integrity-tests.md`). This is a test harness, not the production Go rewrite |
| 15 | `fix/ui-idempotent-mount` | The UI gets removed when React re-renders. Mount idempotently with a `MutationObserver` (debounced with `requestAnimationFrame`) plus a slow interval safety net, and use fallback selectors. | partial — header observer, 3-second safety net and fallback title selectors are merged in the ui-header and title-anchor reports; no report records the full original scope complete |
| 16 | `feat/ui-unify` | Fix the UI problems listed in `docs/UI-AUDIT.md`. | open — merged UI work is recorded in the rows above; no report records all `docs/UI-AUDIT.md` items complete |
| 17 | *(later, not now)* | Go rewrite of the installer/healer (`asar`, `integrity`, `patch`, `platform`, `heal`, `update`, `doctor`), validated byte-for-byte against the Node output. | todo — wait for the open evidence below; Node remains the production installer |

## Open evidence

- **Real macOS update recovery:** Reports state recovery after an actual Claude update remains unverified. After the next real update, check whether the bars return, and record `--heal-status`, `doctor`, heal logs and `codesign --verify --deep --strict /Applications/Claude.app` output for review (`docs/reports/fix-heal-self-copy-tests.md`, `docs/reports/feat-doctor.md`, `docs/reports/chore-heal-status-wording.md`).
- **One week of Node stability:** Replacing the Node installer with Go waits for real macOS update recovery and about a week of stable Node operation (`docs/GO-PREP.md`, `docs/reports/chore-go-prep.md`, `docs/reports/fix-heal-self-copy-tests.md`).

## Known inconsistency

The PEAK badge code window (weekdays 12:00-18:00 UTC, Sunday excluded) disagrees with a source comment (13:00-19:00 GMT); no change made yet.
