# Go installer preparation

The Node installer remains the release implementation. Start replacing it only after Abdullah confirms recovery from a real macOS Claude update and about a week of stable Node operation.

## Run the comparison

From the repository root with Go and Node already installed, run the test file directly. No Go module, network access or third-party packages are required.

```sh
HOME="$(mktemp -d)" TMPDIR="$(mktemp -d)" GOTOOLCHAIN=local GOPROXY=off go test -v tests/go-parity/asar_test.go
```

Expect 11 passing subtests. Go sends synthetic bytes to a Node helper through stdin. Node creates an ASAR in a temporary directory, calls the bounded reader, and for accepted fixtures calls the existing installer header and hash functions. The helper removes its temporary directory. It accepts no application path.

For valid inputs compare the exact raw JSON bytes, the data offset and the SHA-256 over those raw bytes. Preserve UTF-8, key order, whitespace and all four padding lengths. Never compute the integrity hash over parsed and reserialized JSON. For invalid inputs, both readers must reject each fixture. This finite set does not prove equivalent handling of all malformed inputs.

## Port sequence

| Order | Package | Evidence needed before switching |
| --- | --- | --- |
| 1 | `internal/asar` and `internal/integrity` | Replace the test adapter, retain the Node reference and expand fixtures to file offsets, nested entries, unpacked entries, markers and full repacked bytes. Freeze timestamps and other nondeterministic inputs. |
| 2 | `internal/locate` | Compare application selection against Node for system and user installations, missing files and multiple versions. |
| 3 | `internal/patch` | Compare staged ASAR, bootstrap, marker, Info.plist integrity and embedded digest bytes on temporary copies. |
| 4 | `internal/platform` | Verify native signature, bundle swap, backup and rollback behavior independently of nondeterministic signing metadata. |
| 5 | `internal/heal` | Preserve locks, isolated agent storage, disabled-by-default scheduling and exits 0, 75 and 1. Never download, close or open Claude during heal. |
| 6 | `internal/doctor` | Compare read-only outputs, unavailable probes and redaction against the merged Node doctor. |
| 7 | `internal/update` | Match signature checks, staging, rollback and agent isolation. |

Use `cmd/ccu/main.go` for install, heal, uninstall, doctor and update. Keep the payload JavaScript. Generate the validated release payload into a Go package under `payload/` for `go:embed`. Compare embedded files with the release manifest before packaging. Evaluate fsnotify and howett.net/plist only when the relevant port begins.

Build darwin/arm64 and darwin/amd64 first. Windows amd64 and arm64 require real test machines. Keep Node until byte comparisons and a real macOS heal using Go pass. Only Abdullah runs live installation, recovery and release checks.
