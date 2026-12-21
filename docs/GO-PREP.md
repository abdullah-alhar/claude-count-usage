# Go installer preparation

The Node installer remains the release implementation. Start replacing it only after Abdullah confirms recovery from a real macOS Claude update and about a week of stable Node operation.

## Run the comparison

From the repository root with Go 1.21 or later and Node already installed, run all test files together. No Go module, network access or third-party packages are required.

```sh
HOME="$(mktemp -d)" TMPDIR="$(mktemp -d)" GOTOOLCHAIN=local GOPROXY=off go test -count=1 -v tests/go-parity/*_test.go
```

Expect 51 passing subtests across seven groups. The old single-file command runs only the original 11 header cases. Go starts a Node reference process with a temporary home and scratch directory. It accepts no application path.

| Group | Cases | Comparison |
| --- | ---: | --- |
| Header reader | 11 | Exact UTF-8 JSON bytes, padding, data offsets, SHA-256 and malformed headers |
| Patch marker | 12 | Missing, current, stale and legacy markers, malformed data, packed bounds and the 64 KiB limit |
| Synthetic repack | 4 | Entire archive, header digest, nested and unpacked entries, unchanged second Node pass |
| Integrity table | 9 | Empty tables, entry order, JavaScript UTF-16 key sorting and hash overrides |
| Header hash scope | 2 | Body changes leave the header hash unchanged. JSON whitespace changes it. |
| Repack file layouts | 6 | Empty file, below/exact/above 4 MiB and two/third-chunk entries. Full bytes, patterned bytes around 4 MiB boundaries, executable metadata and the following entry |
| Repack upgrade paths | 7 | Payload-only and earlier bootstrap keep the archive unchanged. Legacy main, changed wrapper and stale, invalid or missing marker rewrite once. Stable repeat, intact backup and untouched sidecar |

The repack cases invoke Node's existing patchAsar only on named synthetic archives inside the test directory. Their backups, extension and unpacked sidecar also live there. They inject a process check, use heal mode and freeze the marker timestamp. Go assembles each expected archive independently, including updated offsets and per-file integrity records. The upgrade fixtures start from a known patched archive and vary one input: changed extension payload, earlier bootstrap, legacy main, changed wrapper, or stale, invalid and missing marker. Each case compares full archive bytes, header digest and offsets, rewrite count, stable repeat pass, intact original backup and untouched unpacked sidecar. Go reuses the generated JavaScript bootstrap bytes as input. This checks archive layout and upgrade decisions without claiming an independent implementation of bootstrap generation or general-purpose repacking.

Keep the original header bytes when computing integrity. Never hash reserialized JSON. These fixtures do not establish parity for every malformed archive or a live application.

## Port sequence

| Order | Package | Evidence needed before switching |
| --- | --- | --- |
| 1 | `internal/asar` and `internal/integrity` | Replace the test adapter, retain the Node reference and extend the fixed repack case to arbitrary input layouts, existing wrappers and multi-chunk files. Keep timestamps deterministic. |
| 2 | `internal/locate` | Compare application selection against Node for system and user installations, missing files and multiple versions. |
| 3 | `internal/patch` | Compare staged ASAR, bootstrap, marker, Info.plist integrity and embedded digest bytes on temporary copies. |
| 4 | `internal/platform` | Verify native signature, bundle swap, backup and rollback behavior independently of nondeterministic signing metadata. |
| 5 | `internal/heal` | Preserve locks, isolated agent storage, disabled-by-default scheduling and exits 0, 75 and 1. Never download, close or open Claude during heal. |
| 6 | `internal/doctor` | Compare read-only outputs, unavailable probes and redaction against the merged Node doctor. |
| 7 | `internal/update` | Match signature checks, staging, rollback and agent isolation. |

Use `cmd/ccu/main.go` for install, heal, uninstall, doctor and update. Keep the payload JavaScript. Generate the validated release payload into a Go package under `payload/` for `go:embed`. Compare embedded files with the release manifest before packaging. Evaluate fsnotify and howett.net/plist only when the relevant port begins.

Build darwin/arm64 and darwin/amd64 first. Windows amd64 and arm64 require real test machines. Keep Node until byte comparisons and a real macOS heal using Go pass. Only Abdullah runs live installation, recovery and release checks.
