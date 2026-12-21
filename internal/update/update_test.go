package update

import (
	"bytes"
	"compress/flate"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"hash/crc32"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
)

func testRepoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func runNodeJSON(t *testing.T, repo, script string, cfg any) []byte {
	t.Helper()
	rawCfg, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	cmd := exec.Command("node", "-e", script, repo, string(rawCfg))
	cmd.Env = append(os.Environ(),
		"HOME="+tmp, "USERPROFILE="+tmp,
		"TMPDIR="+tmp, "TMP="+tmp, "TEMP="+tmp,
		"NODE_NO_WARNINGS=1",
	)
	out, err := cmd.Output()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			t.Fatalf("node oracle failed: %v\n%s", err, exitErr.Stderr)
		}
		t.Skipf("node oracle unavailable: %v", err)
	}
	return out
}

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func writeTestString(t *testing.T, path, data string) {
	t.Helper()
	writeTestFile(t, path, []byte(data))
}

type treeSnapshot struct {
	Files map[string]string `json:"files"`
	Dirs  []string          `json:"dirs"`
}

func snapshotTree(t *testing.T, root string) treeSnapshot {
	t.Helper()
	out := treeSnapshot{Files: map[string]string{}, Dirs: []string{}}
	if _, err := os.Stat(root); os.IsNotExist(err) {
		return out
	}
	err := filepath.WalkDir(root, func(p string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == root {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if entry.IsDir() {
			out.Dirs = append(out.Dirs, rel)
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		out.Files[rel] = base64.StdEncoding.EncodeToString(data)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(out.Dirs)
	return out
}

const nodeSnapshotHelper = `
function snapshot(root) {
  const files = {};
  const dirs = [];
  if (!fs.existsSync(root)) return { files, dirs };
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(childRel);
        walk(full, childRel);
      } else if (entry.isFile()) {
        files[childRel] = fs.readFileSync(full).toString('base64');
      }
    }
  }
  walk(root, '');
  dirs.sort();
  return { files, dirs };
}
`

type zipSpec struct {
	Name                  string
	Data                  []byte
	Deflate               bool
	Flags                 uint16
	Method                *uint16
	CentralSize           *uint32
	CentralCompressedSize *uint32
	LocalSig              *uint32
}

func u16Ptr(v uint16) *uint16 { return &v }
func u32Ptr(v uint32) *uint32 { return &v }

func buildZip(t *testing.T, specs []zipSpec) []byte {
	t.Helper()
	var locals, centrals bytes.Buffer
	offset := uint32(0)
	for _, spec := range specs {
		name := []byte(spec.Name)
		raw := spec.Data
		method := uint16(0)
		if spec.Deflate {
			method = 8
		}
		if spec.Method != nil {
			method = *spec.Method
		}
		compressed := raw
		if method == 8 {
			var buf bytes.Buffer
			w, err := flate.NewWriter(&buf, flate.DefaultCompression)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := w.Write(raw); err != nil {
				t.Fatal(err)
			}
			if err := w.Close(); err != nil {
				t.Fatal(err)
			}
			compressed = buf.Bytes()
		}
		crc := crc32.ChecksumIEEE(raw)
		local := make([]byte, 30)
		put := func(at int, v uint32) { binary.LittleEndian.PutUint32(local[at:], v) }
		put16 := func(at int, v uint16) { binary.LittleEndian.PutUint16(local[at:], v) }
		put(0, localSig)
		if spec.LocalSig != nil {
			put(0, *spec.LocalSig)
		}
		put16(4, 20)
		put16(6, spec.Flags)
		put16(8, method)
		put16(10, 0)
		put16(12, 0)
		put(14, crc)
		put(18, uint32(len(compressed)))
		put(22, uint32(len(raw)))
		put16(26, uint16(len(name)))
		put16(28, 0)
		locals.Write(local)
		locals.Write(name)
		locals.Write(compressed)

		central := make([]byte, 46)
		cp := func(at int, v uint32) { binary.LittleEndian.PutUint32(central[at:], v) }
		cp16 := func(at int, v uint16) { binary.LittleEndian.PutUint16(central[at:], v) }
		cp(0, centralSig)
		cp16(4, 20)
		cp16(6, 20)
		cp16(8, spec.Flags)
		cp16(10, method)
		cp16(12, 0)
		cp16(14, 0)
		cp(16, crc)
		compSize := uint32(len(compressed))
		if spec.CentralCompressedSize != nil {
			compSize = *spec.CentralCompressedSize
		}
		size := uint32(len(raw))
		if spec.CentralSize != nil {
			size = *spec.CentralSize
		}
		cp(20, compSize)
		cp(24, size)
		cp16(28, uint16(len(name)))
		cp16(30, 0)
		cp16(32, 0)
		cp16(34, 0)
		cp16(36, 0)
		cp(38, 0)
		cp(42, offset)
		centrals.Write(central)
		centrals.Write(name)
		offset += uint32(len(local)) + uint32(len(name)) + uint32(len(compressed))
	}
	var out bytes.Buffer
	out.Write(locals.Bytes())
	out.Write(centrals.Bytes())
	eocd := make([]byte, 22)
	binary.LittleEndian.PutUint32(eocd[0:], eocdSig)
	binary.LittleEndian.PutUint16(eocd[8:], uint16(len(specs)))
	binary.LittleEndian.PutUint16(eocd[10:], uint16(len(specs)))
	binary.LittleEndian.PutUint32(eocd[12:], uint32(centrals.Len()))
	binary.LittleEndian.PutUint32(eocd[16:], offset)
	binary.LittleEndian.PutUint16(eocd[20:], 0)
	out.Write(eocd)
	return out.Bytes()
}

func validZipEntries() []zipSpec {
	return []zipSpec{
		{Name: "extension/manifest.json", Data: []byte(`{"version":"1.7.0"}`)},
		{Name: "runtime/wrapper-runtime.js", Data: []byte("module.exports = 1;"), Deflate: true},
		{Name: "nested/dir/file.txt", Data: []byte("hello")},
		{Name: "empty-dir/", Data: nil},
	}
}

func TestReadZipEntriesParity(t *testing.T) {
	repo := testRepoRoot(t)
	valid := buildZip(t, validZipEntries())
	encrypted := buildZip(t, []zipSpec{{Name: "secret.txt", Data: []byte("x"), Flags: 1}})
	zip64 := append([]byte{}, valid...)
	binary.LittleEndian.PutUint32(zip64[len(zip64)-22+16:], 0xffffffff)
	corrupt := append([]byte{}, valid...)
	// Point the central directory offset at an invalid signature.
	binary.LittleEndian.PutUint32(corrupt[len(corrupt)-22+16:], 1)

	cases := []struct {
		name string
		data []byte
	}{
		{"valid", valid},
		{"not-zip", []byte("not a zip")},
		{"encrypted", encrypted},
		{"zip64", zip64},
		{"corrupt-central", corrupt},
	}
	script := `
const fs = require('fs');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
let out;
try {
  out = { ok: true, entries: updater.readZipEntries(Buffer.from(cfg.b64, 'base64')) };
} catch (error) {
  out = { ok: false, message: error.message };
}
process.stdout.write(JSON.stringify(out));
`
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			raw := runNodeJSON(t, repo, script, map[string]string{
				"b64": base64.StdEncoding.EncodeToString(c.data),
			})
			var ref struct {
				OK      bool       `json:"ok"`
				Message string     `json:"message"`
				Entries []ZipEntry `json:"entries"`
			}
			if err := json.Unmarshal(raw, &ref); err != nil {
				t.Fatal(err)
			}
			entries, err := ReadZipEntries(c.data)
			if ref.OK {
				if err != nil {
					t.Fatalf("read entries: %v", err)
				}
				if !reflect.DeepEqual(entries, ref.Entries) {
					t.Fatalf("entries mismatch\nGO=%+v\nNODE=%+v", entries, ref.Entries)
				}
			} else {
				if err == nil || err.Error() != ref.Message {
					t.Fatalf("error mismatch: GO=%v NODE=%q", err, ref.Message)
				}
			}
		})
	}
}

func TestExtractZipBufferParity(t *testing.T) {
	repo := testRepoRoot(t)
	script := `
const fs = require('fs');
const path = require('path');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
` + nodeSnapshotHelper + `
let out;
try {
  const count = updater.extractZipBuffer(Buffer.from(cfg.b64, 'base64'), cfg.dest);
  out = { ok: true, count, snapshot: snapshot(cfg.dest) };
} catch (error) {
  out = { ok: false, message: error.message };
}
process.stdout.write(JSON.stringify(out));
`
	valid := buildZip(t, validZipEntries())
	corruptLocal := buildZip(t, []zipSpec{{Name: "file.txt", Data: []byte("x"), LocalSig: u32Ptr(0xdeadbeef)}})
	truncated := buildZip(t, []zipSpec{{Name: "file.txt", Data: []byte("hello"), Deflate: true, CentralCompressedSize: u32Ptr(100000)}})
	cases := []struct {
		name       string
		data       []byte
		errorExact bool
	}{
		{"valid", valid, true},
		{"unsafe-dotdot", buildZip(t, []zipSpec{{Name: "../escape.txt", Data: []byte("x")}}), true},
		{"unsafe-absolute", buildZip(t, []zipSpec{{Name: "/abs.txt", Data: []byte("x")}}), true},
		{"unsafe-drive", buildZip(t, []zipSpec{{Name: "C:/win.txt", Data: []byte("x")}}), true},
		{"unsafe-backslash", buildZip(t, []zipSpec{{Name: `a\..\..\x.txt`, Data: []byte("x")}}), true},
		{"unsupported-method", buildZip(t, []zipSpec{{Name: "x.txt", Data: []byte("x"), Method: u16Ptr(99)}}), true},
		{"size-mismatch", buildZip(t, []zipSpec{{Name: "x.txt", Data: []byte("hello"), Deflate: true, CentralSize: u32Ptr(4)}}), true},
		{"corrupt-local", corruptLocal, true},
		{"truncated", truncated, true},
		{"corrupt-deflate", buildZip(t, []zipSpec{{Name: "x.txt", Data: []byte("x"), Method: u16Ptr(8)}}), false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			nodeDest := filepath.Join(t.TempDir(), "node-out")
			raw := runNodeJSON(t, repo, script, map[string]string{
				"b64":  base64.StdEncoding.EncodeToString(c.data),
				"dest": nodeDest,
			})
			var ref struct {
				OK       bool         `json:"ok"`
				Message  string       `json:"message"`
				Count    int          `json:"count"`
				Snapshot treeSnapshot `json:"snapshot"`
			}
			if err := json.Unmarshal(raw, &ref); err != nil {
				t.Fatal(err)
			}
			goDest := filepath.Join(t.TempDir(), "go-out")
			count, err := ExtractZipBuffer(c.data, goDest)
			if ref.OK {
				if err != nil {
					t.Fatalf("extract: %v", err)
				}
				if count != ref.Count {
					t.Fatalf("count = %d, want %d", count, ref.Count)
				}
				if got := snapshotTree(t, goDest); !reflect.DeepEqual(got, ref.Snapshot) {
					t.Fatalf("extracted tree mismatch\nGO=%+v\nNODE=%+v", got, ref.Snapshot)
				}
			} else {
				if err == nil {
					t.Fatalf("expected error %q", ref.Message)
				}
				if c.errorExact && err.Error() != ref.Message {
					t.Fatalf("error mismatch: GO=%q NODE=%q", err, ref.Message)
				}
			}
		})
	}
}

func TestStateAndExtensionVersionParity(t *testing.T) {
	repo := testRepoRoot(t)
	stateScript := `
const fs = require('fs');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
const read = updater.readState(cfg.root);
const written = updater.writeState(cfg.root, cfg.patch);
const file = fs.existsSync(updater.statePath(cfg.root)) ? fs.readFileSync(updater.statePath(cfg.root), 'utf8') : null;
process.stdout.write(JSON.stringify({ read, written, file }));
`
	patchJSON := `{"version":"1.7.0","previousVersion":null,"updatedAt":"2026-01-02T03:04:05.678Z","pendingRestart":true}`
	initialStates := []struct {
		name    string
		content *string
		patch   string
	}{
		{"missing", nil, patchJSON},
		{"merge-order", strPtr(`{"version":"1.6.0","pendingRestart":false,"extra":{"a":1}}`), `{"version":"1.7.0","previousVersion":"1.6.0","updatedAt":"2026-01-02T03:04:05.678Z","pendingRestart":true}`},
		{"invalid-json", strPtr(`{`), `{"pendingRestart":false,"runningVersion":"1.7.0"}`},
	}
	for _, tc := range initialStates {
		t.Run(tc.name, func(t *testing.T) {
			nodeRoot := filepath.Join(t.TempDir(), "node-root")
			goRoot := filepath.Join(t.TempDir(), "go-root")
			if tc.content != nil {
				writeTestString(t, filepath.Join(nodeRoot, "state.json"), *tc.content)
				writeTestString(t, filepath.Join(goRoot, "state.json"), *tc.content)
			}
			cfg := map[string]any{
				"root":  nodeRoot,
				"patch": json.RawMessage(tc.patch),
			}
			raw := runNodeJSON(t, repo, stateScript, cfg)
			var ref struct {
				Read    json.RawMessage `json:"read"`
				Written json.RawMessage `json:"written"`
				File    *string         `json:"file"`
			}
			if err := json.Unmarshal(raw, &ref); err != nil {
				t.Fatal(err)
			}
			var goFields []StateField
			parsedPatch, err := asar.ParseJSON([]byte(tc.patch))
			if err != nil {
				t.Fatal(err)
			}
			for _, field := range parsedPatch.Obj {
				goFields = append(goFields, StateField{Key: field.Key, Value: field.Value})
			}
			readBack := ReadState(goRoot)
			written := WriteState(goRoot, goFields...)
			compareJSON(t, "read", asar.StringifyJSON(readBack), string(ref.Read))
			compareJSON(t, "written", asar.StringifyJSON(written), string(ref.Written))
			data, err := os.ReadFile(filepath.Join(goRoot, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if ref.File == nil || string(data) != *ref.File {
				t.Fatalf("state file mismatch\nGO=%q\nNODE=%v", string(data), ref.File)
			}
			if _, err := os.Stat(filepath.Join(goRoot, "state.json.tmp")); !os.IsNotExist(err) {
				t.Fatalf("state.json.tmp left behind")
			}
		})
	}
	versionScript := `
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify({ version: updater.readExtensionVersion(cfg.dir) }));
`
	dir := filepath.Join(t.TempDir(), "ext")
	writeTestString(t, filepath.Join(dir, "manifest.json"), `{"version":"1.2.3","name":"fixture"}`)
	raw := runNodeJSON(t, repo, versionScript, map[string]string{"dir": dir})
	var ref struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	got, err := ReadExtensionVersion(dir)
	if err != nil || got != ref.Version {
		t.Fatalf("version mismatch: GO=%q,%v NODE=%q", got, err, ref.Version)
	}
}

func compareJSON(t *testing.T, label, goJSON, nodeJSON string) {
	t.Helper()
	var goValue, nodeValue any
	if err := json.Unmarshal([]byte(goJSON), &goValue); err != nil {
		t.Fatalf("%s Go JSON: %v", label, err)
	}
	if err := json.Unmarshal([]byte(nodeJSON), &nodeValue); err != nil {
		t.Fatalf("%s Node JSON: %v", label, err)
	}
	// Compare textual key order too by comparing compact canonical? State ordering matters.
	if goJSON != nodeJSON {
		t.Fatalf("%s mismatch\nGO=%s\nNODE=%s", label, goJSON, nodeJSON)
	}
	if !reflect.DeepEqual(goValue, nodeValue) {
		t.Fatalf("%s JSON mismatch", label)
	}
}

func strPtr(value string) *string { return &value }

func TestExtensionIDForPathParity(t *testing.T) {
	repo := testRepoRoot(t)
	script := `
const crypto = require('crypto');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
const winId = dir => {
  const normalized = /^[a-z]:/.test(dir) ? dir[0].toUpperCase() + dir.slice(1) : dir;
  return crypto.createHash('sha256').update(normalized, 'utf16le').digest('hex')
    .slice(0, 32).replace(/./g, hex => String.fromCharCode(97 + parseInt(hex, 16)));
};
process.stdout.write(JSON.stringify({
  posix: cfg.posix.map(dir => updater.extensionIdForPath(dir)),
  win32: cfg.win32.map(winId)
}));
`
	posixDirs := []string{
		"/tmp/ccu-extension",
		"/tmp/ccu-extension.old",
		"/tmp/space path/extension",
	}
	winDirs := []string{
		`C:\data\profile\extension`,
		`c:\data\profile\extension`,
		`D:\Update\Runtime`,
	}
	raw := runNodeJSON(t, repo, script, map[string]any{"posix": posixDirs, "win32": winDirs})
	var ref struct {
		Posix []string `json:"posix"`
		Win32 []string `json:"win32"`
	}
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	for i, dir := range posixDirs {
		if got := ExtensionIDForPath(dir); got != ref.Posix[i] {
			t.Fatalf("posix id %q: GO=%q NODE=%q", dir, got, ref.Posix[i])
		}
	}
	for i, dir := range winDirs {
		if got := ExtensionIDForPathPlatform("win32", dir); got != ref.Win32[i] {
			t.Fatalf("win32 id %q: GO=%q NODE=%q", dir, got, ref.Win32[i])
		}
	}
	if len(ExtensionIDForPath("/tmp/x")) != 32 {
		t.Fatal("unexpected extension id length")
	}
}

func TestMigrateExtensionSettingsParity(t *testing.T) {
	repo := testRepoRoot(t)
	script := `
const fs = require('fs');
const path = require('path');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
` + nodeSnapshotHelper + `
updater.migrateExtensionSettings(cfg.storage, cfg.source, cfg.dest);
process.stdout.write(JSON.stringify(snapshot(cfg.storage)));
`
	base := t.TempDir()
	storage := filepath.Join(base, "storage")
	sourceDir := filepath.Join(base, "source-extension")
	destDir := filepath.Join(base, "dest-extension")
	for _, name := range []string{"Local Extension Settings", "Sync Extension Settings"} {
		parent := filepath.Join(storage, name)
		sourceSettings := filepath.Join(parent, ExtensionIDForPath(sourceDir))
		writeTestString(t, filepath.Join(sourceSettings, "leveldb", "000001.ldb"), "fixture-db")
		writeTestString(t, filepath.Join(sourceSettings, "leveldb", "LOCK"), "excluded")
		writeTestString(t, filepath.Join(sourceSettings, "sub", "CURRENT"), "MANIFEST-000001\n")
	}
	// Also leave an unrelated settings directory that must remain untouched.
	writeTestString(t, filepath.Join(storage, "Local Extension Settings", "unrelated", "keep.txt"), "keep")

	raw := runNodeJSON(t, repo, script, map[string]string{
		"storage": storage,
		"source":  sourceDir,
		"dest":    destDir,
	})
	var ref treeSnapshot
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	// Remove only the migrated destination dirs before running Go.
	for _, name := range []string{"Local Extension Settings", "Sync Extension Settings"} {
		parent := filepath.Join(storage, name)
		if err := os.RemoveAll(filepath.Join(parent, ExtensionIDForPath(destDir))); err != nil {
			t.Fatal(err)
		}
	}
	if err := MigrateExtensionSettings(storage, sourceDir, destDir); err != nil {
		t.Fatal(err)
	}
	if got := snapshotTree(t, storage); !reflect.DeepEqual(got, ref) {
		t.Fatalf("migration mismatch\nGO=%+v\nNODE=%+v", got, ref)
	}
	for _, name := range []string{"Local Extension Settings", "Sync Extension Settings"} {
		parent := filepath.Join(storage, name)
		destSettings := filepath.Join(parent, ExtensionIDForPath(destDir))
		if pathExists(filepath.Join(destSettings, "leveldb", "LOCK")) {
			t.Fatalf("LOCK was copied into %s", destSettings)
		}
		if _, err := os.Stat(filepath.Join(destSettings, "leveldb", "000001.ldb")); err != nil {
			t.Fatalf("missing migrated file: %v", err)
		}
	}

	// Existing destination: both implementations are a no-op.
	before := snapshotTree(t, storage)
	if err := MigrateExtensionSettings(storage, sourceDir, destDir); err != nil {
		t.Fatal(err)
	}
	if after := snapshotTree(t, storage); !reflect.DeepEqual(after, before) {
		t.Fatalf("existing destination was modified")
	}
}

func makeValidPackage(t *testing.T, base, version string) string {
	t.Helper()
	pkg := filepath.Join(base, "pkg-"+version)
	ext := filepath.Join(pkg, "extension")
	runtime := filepath.Join(pkg, "runtime")
	writeTestString(t, filepath.Join(ext, "manifest.json"), `{"name":"fixture","version":"`+version+`"}`)
	writeTestString(t, filepath.Join(ext, "background.js"), "// background")
	writeTestString(t, filepath.Join(ext, "bg-components", "update-check.js"), "// update check")
	writeTestString(t, filepath.Join(ext, "content-components", "settings_card.js"), "// settings")
	writeTestString(t, filepath.Join(ext, "extra.js"), "// new extension file")
	writeTestString(t, filepath.Join(runtime, "wrapper-runtime.js"), "// wrapper runtime")
	writeTestString(t, filepath.Join(runtime, "ccu-update.js"), "module.exports = {};")
	writeTestString(t, filepath.Join(pkg, "version.json"), `{"version":"`+version+`"}`)
	return pkg
}

func TestValidatePackageDirParity(t *testing.T) {
	repo := testRepoRoot(t)
	script := `
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
let out;
try {
  out = { ok: true, pkg: updater.validatePackageDir(cfg.dir, cfg.expected) };
} catch (error) {
  out = { ok: false, message: error.message };
}
process.stdout.write(JSON.stringify(out));
`
	validPkg := makeValidPackage(t, t.TempDir(), "1.7.0")
	badVersion := makeValidPackage(t, t.TempDir(), "1.7.0")
	writeTestString(t, filepath.Join(badVersion, "version.json"), `{"version":"1.7"}`)
	mismatchPkg := makeValidPackage(t, t.TempDir(), "1.7.0")
	writeTestString(t, filepath.Join(mismatchPkg, "extension", "manifest.json"), `{"version":"1.6.0"}`)
	missingRequired := makeValidPackage(t, t.TempDir(), "1.7.0")
	writeTestString(t, filepath.Join(missingRequired, "extension", "background.js"), "file")
	if err := os.Remove(filepath.Join(missingRequired, "extension", "background.js")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(missingRequired, "extension", "background.js"), 0o755); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name     string
		dir      string
		expected string
		exact    bool
	}{
		{"valid", validPkg, "", true},
		{"valid-expected", validPkg, "1.7.0", true},
		{"version-mismatch", validPkg, "1.8.0", true},
		{"bad-version-format", badVersion, "", true},
		{"manifest-mismatch", mismatchPkg, "", true},
		{"missing-required-dir", missingRequired, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := runNodeJSON(t, repo, script, map[string]string{"dir": tc.dir, "expected": tc.expected})
			var ref struct {
				OK      bool   `json:"ok"`
				Message string `json:"message"`
				Pkg     struct {
					Version      string `json:"version"`
					ExtensionDir string `json:"extensionDir"`
					RuntimeDir   string `json:"runtimeDir"`
				} `json:"pkg"`
			}
			if err := json.Unmarshal(raw, &ref); err != nil {
				t.Fatal(err)
			}
			got, err := ValidatePackageDir(tc.dir, tc.expected)
			if ref.OK {
				if err != nil {
					t.Fatalf("validate: %v", err)
				}
				if got.Version != ref.Pkg.Version || got.ExtensionDir != ref.Pkg.ExtensionDir || got.RuntimeDir != ref.Pkg.RuntimeDir {
					t.Fatalf("package mismatch GO=%+v NODE=%+v", got, ref.Pkg)
				}
			} else {
				if err == nil {
					t.Fatalf("expected error %q", ref.Message)
				}
				if tc.exact && err.Error() != ref.Message {
					t.Fatalf("error mismatch GO=%q NODE=%q", err, ref.Message)
				}
			}
		})
	}
	// Missing runtime file: both reject, with platform-specific error wording.
	missingRuntime := makeValidPackage(t, t.TempDir(), "1.7.0")
	if err := os.Remove(filepath.Join(missingRuntime, "runtime", "wrapper-runtime.js")); err != nil {
		t.Fatal(err)
	}
	raw := runNodeJSON(t, repo, script, map[string]string{"dir": missingRuntime, "expected": ""})
	var ref struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	if ref.OK {
		t.Fatal("node unexpectedly accepted missing runtime")
	}
	if _, err := ValidatePackageDir(missingRuntime, ""); err == nil {
		t.Fatal("go accepted missing runtime")
	}
}

const fixedTimeISO = "2026-01-02T03:04:05.678Z"

func fixedTime() time.Time {
	return time.Date(2026, 1, 2, 3, 4, 5, 678000000, time.UTC)
}

func seedInstall(t *testing.T, root string) {
	t.Helper()
	writeTestString(t, filepath.Join(root, "extension", "old.js"), "old")
	writeTestString(t, filepath.Join(root, "runtime", "old-runtime.js"), "old runtime")
	writeTestString(t, filepath.Join(root, "state.json"), `{"version":"1.6.0","pendingRestart":false}`)
}

func TestApplyUpdatePackageParity(t *testing.T) {
	repo := testRepoRoot(t)
	script := `
const fs = require('fs');
const path = require('path');
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(` + "`" + fixedTimeISO + "`" + `);
    else super(...args);
  }
}
global.Date = FixedDate;
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
` + nodeSnapshotHelper + `
const events = [];
let out;
try {
  const result = updater.applyUpdatePackage({
    packageDir: cfg.pkg,
    root: cfg.root,
    onProgress: progress => events.push(progress)
  });
  out = { ok: true, result, events, snapshot: snapshot(cfg.root) };
} catch (error) {
  out = { ok: false, message: error.message, events, snapshot: snapshot(cfg.root) };
}
process.stdout.write(JSON.stringify(out));
`
	pkg := makeValidPackage(t, t.TempDir(), "1.7.0")
	nodeRoot := filepath.Join(t.TempDir(), "node-root")
	goRoot := filepath.Join(t.TempDir(), "go-root")
	seedInstall(t, nodeRoot)
	seedInstall(t, goRoot)
	raw := runNodeJSON(t, repo, script, map[string]string{"pkg": pkg, "root": nodeRoot})
	var ref struct {
		OK       bool         `json:"ok"`
		Message  string       `json:"message"`
		Result   ApplyResult  `json:"result"`
		Events   []Progress   `json:"events"`
		Snapshot treeSnapshot `json:"snapshot"`
	}
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	events := []Progress{}
	result, err := ApplyUpdatePackage(ApplyOptions{
		PackageDir: pkg,
		Root:       goRoot,
		Now:        fixedTime,
		OnProgress: func(p Progress) { events = append(events, p) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Version != ref.Result.Version {
		t.Fatalf("version: GO=%q NODE=%q", result.Version, ref.Result.Version)
	}
	if (result.PreviousVersion == nil) != (ref.Result.PreviousVersion == nil) ||
		(result.PreviousVersion != nil && *result.PreviousVersion != *ref.Result.PreviousVersion) {
		t.Fatalf("previousVersion mismatch GO=%v NODE=%v", result.PreviousVersion, ref.Result.PreviousVersion)
	}
	if !reflect.DeepEqual(events, ref.Events) {
		t.Fatalf("events mismatch GO=%+v NODE=%+v", events, ref.Events)
	}
	if got := snapshotTree(t, goRoot); !reflect.DeepEqual(got, ref.Snapshot) {
		t.Fatalf("tree mismatch\nGO=%+v\nNODE=%+v", got, ref.Snapshot)
	}
	stateData, err := os.ReadFile(filepath.Join(goRoot, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	wantState := `{
  "version": "1.7.0",
  "pendingRestart": true,
  "previousVersion": "1.6.0",
  "updatedAt": "` + fixedTimeISO + `"
}`
	if string(stateData) != wantState {
		t.Fatalf("state bytes mismatch\nGO=%q\nWANT=%q", string(stateData), wantState)
	}
	for _, name := range []string{"extension.old/old.js", "runtime.old/old-runtime.js", "extension/extra.js", "runtime/wrapper-runtime.js"} {
		if _, ok := ref.Snapshot.Files[name]; !ok {
			t.Fatalf("node snapshot missing %s", name)
		}
		if _, ok := snapshotTree(t, goRoot).Files[name]; !ok {
			t.Fatalf("go snapshot missing %s", name)
		}
	}
	if _, err := os.Stat(filepath.Join(goRoot, "extension.new")); !os.IsNotExist(err) {
		t.Fatalf("extension.new left behind")
	}
	if _, err := os.Stat(filepath.Join(goRoot, "runtime.new")); !os.IsNotExist(err) {
		t.Fatalf("runtime.new left behind")
	}

	// Invalid package version leaves the existing install untouched.
	badRootNode := filepath.Join(t.TempDir(), "node-bad")
	badRootGo := filepath.Join(t.TempDir(), "go-bad")
	seedInstall(t, badRootNode)
	seedInstall(t, badRootGo)
	badPkg := makeValidPackage(t, t.TempDir(), "1.7.0")
	writeTestString(t, filepath.Join(badPkg, "extension", "manifest.json"), `{"version":"9.9.9"}`)
	raw = runNodeJSON(t, repo, script, map[string]string{"pkg": badPkg, "root": badRootNode})
	var badRef struct {
		OK       bool         `json:"ok"`
		Message  string       `json:"message"`
		Events   []Progress   `json:"events"`
		Snapshot treeSnapshot `json:"snapshot"`
	}
	if err := json.Unmarshal(raw, &badRef); err != nil {
		t.Fatal(err)
	}
	if _, err := ApplyUpdatePackage(ApplyOptions{PackageDir: badPkg, Root: badRootGo}); err == nil || err.Error() != badRef.Message {
		t.Fatalf("invalid package error mismatch GO=%v NODE=%q", err, badRef.Message)
	}
	if got := snapshotTree(t, badRootGo); !reflect.DeepEqual(got, badRef.Snapshot) {
		t.Fatalf("invalid package mutated root\nGO=%+v\nNODE=%+v", got, badRef.Snapshot)
	}
}

func TestApplyUpdateZipParity(t *testing.T) {
	repo := testRepoRoot(t)
	tmp := t.TempDir()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	pubPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
	// Build a fixture updater with the generated test public key.
	source, err := os.ReadFile(filepath.Join(repo, "ccu-update.js"))
	if err != nil {
		t.Fatal(err)
	}
	keyPattern := regexp.MustCompile(`(?s)-----BEGIN PUBLIC KEY-----.*?-----END PUBLIC KEY-----`)
	fixtureSource := keyPattern.ReplaceAllString(string(source), strings.TrimSpace(pubPEM))
	fixtureUpdater := filepath.Join(tmp, "fixture-updater.cjs")
	writeTestString(t, fixtureUpdater, fixtureSource)

	zipPath := filepath.Join(tmp, "update.zip")
	zipBytes := buildZip(t, []zipSpec{
		{Name: "extension/manifest.json", Data: []byte(`{"version":"1.7.0"}`), Deflate: true},
		{Name: "extension/background.js", Data: []byte("// bg")},
		{Name: "extension/bg-components/update-check.js", Data: []byte("// uc")},
		{Name: "extension/content-components/settings_card.js", Data: []byte("// sc")},
		{Name: "runtime/wrapper-runtime.js", Data: []byte("// wr"), Deflate: true},
		{Name: "runtime/ccu-update.js", Data: []byte("module.exports = {};")},
		{Name: "version.json", Data: []byte(`{"version":"1.7.0"}`)},
	})
	writeTestFile(t, zipPath, zipBytes)
	sum := sha256.Sum256(zipBytes)
	sha := hex.EncodeToString(sum[:])
	sig := ed25519.Sign(priv, zipBytes)
	writeTestFile(t, zipPath+".sig", sig)

	script := `
const fs = require('fs');
const path = require('path');
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(` + "`" + fixedTimeISO + "`" + `);
    else super(...args);
  }
}
global.Date = FixedDate;
const updater = require(process.argv[1]);
const cfg = JSON.parse(process.argv[2]);
` + nodeSnapshotHelper + `
const events = [];
(async () => {
  let out;
  try {
    const result = await updater.applyUpdateZip({
      zipPath: cfg.zipPath,
      sha256: cfg.sha256,
      root: cfg.root,
      version: cfg.version || null,
      onProgress: progress => events.push(progress)
    });
    out = { ok: true, result, events, snapshot: snapshot(cfg.root) };
  } catch (error) {
    out = { ok: false, message: error.message, events, snapshot: snapshot(cfg.root) };
  }
  process.stdout.write(JSON.stringify(out));
})();
`
	// Node scripts usually take the repo as argv[1]; this one receives the fixture
	// module as argv[2], so invoke node directly.
	runZipNode := func(cfg map[string]any) []byte {
		rawCfg, err := json.Marshal(cfg)
		if err != nil {
			t.Fatal(err)
		}
		nodeTmp := t.TempDir()
		cmd := exec.Command("node", "-e", script, fixtureUpdater, string(rawCfg))
		cmd.Env = append(os.Environ(),
			"HOME="+nodeTmp, "USERPROFILE="+nodeTmp,
			"TMPDIR="+nodeTmp, "TMP="+nodeTmp, "TEMP="+nodeTmp,
			"NODE_NO_WARNINGS=1",
		)
		out, err := cmd.Output()
		if err != nil {
			if exitErr, ok := err.(*exec.ExitError); ok {
				t.Fatalf("node zip oracle failed: %v\n%s", err, exitErr.Stderr)
			}
			t.Skipf("node oracle unavailable: %v", err)
		}
		return out
	}

	type zipOutcome struct {
		OK       bool         `json:"ok"`
		Message  string       `json:"message"`
		Result   ApplyResult  `json:"result"`
		Events   []Progress   `json:"events"`
		Snapshot treeSnapshot `json:"snapshot"`
	}
	runNode := func(cfg map[string]any) zipOutcome {
		raw := runZipNode(cfg)
		var out zipOutcome
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	runGo := func(cfg map[string]any) (zipOutcome, error) {
		events := []Progress{}
		opts := ApplyZipOptions{
			ZipPath:    cfg["zipPath"].(string),
			Sha256:     cfg["sha256"].(string),
			Root:       cfg["root"].(string),
			Version:    cfg["version"].(string),
			OnProgress: func(p Progress) { events = append(events, p) },
			Now:        fixedTime,
			PublicKey:  pub,
		}
		result, err := ApplyUpdateZip(opts)
		out := zipOutcome{Events: events}
		if err != nil {
			out.Message = err.Error()
		} else {
			out.OK = true
			out.Result = *result
		}
		out.Snapshot = snapshotTree(t, opts.Root)
		return out, err
	}
	checkCase := func(t *testing.T, cfg map[string]any, exactError bool) zipOutcome {
		t.Helper()
		ref := runNode(cfg)
		got, err := runGo(cfg)
		if ref.OK != (err == nil) {
			t.Fatalf("ok mismatch GO err=%v NODE ok=%v msg=%q", err, ref.OK, ref.Message)
		}
		if !ref.OK {
			if err != nil && exactError && err.Error() != ref.Message {
				t.Fatalf("error mismatch GO=%q NODE=%q", err.Error(), ref.Message)
			}
		} else {
			if got.Result.Version != ref.Result.Version {
				t.Fatalf("version mismatch GO=%q NODE=%q", got.Result.Version, ref.Result.Version)
			}
		}
		if !reflect.DeepEqual(got.Events, ref.Events) {
			t.Fatalf("events mismatch GO=%+v NODE=%+v", got.Events, ref.Events)
		}
		if !reflect.DeepEqual(got.Snapshot, ref.Snapshot) {
			t.Fatalf("tree mismatch\nGO=%+v\nNODE=%+v", got.Snapshot, ref.Snapshot)
		}
		return ref
	}

	// Bad checksum.
	cfg := map[string]any{"zipPath": zipPath, "sha256": strings.Repeat("b", 64), "root": filepath.Join(t.TempDir(), "bad-sum"), "version": ""}
	ref := checkCase(t, cfg, true)
	if ref.OK || ref.Message != "Checksum mismatch" {
		t.Fatalf("expected checksum mismatch, got %+v", ref)
	}
	// Missing SHA-256.
	cfg = map[string]any{"zipPath": zipPath, "sha256": "nope", "root": filepath.Join(t.TempDir(), "bad-sha"), "version": ""}
	ref = checkCase(t, cfg, true)
	if ref.Message != "Expected SHA-256 is required" {
		t.Fatalf("unexpected message %q", ref.Message)
	}
	// Missing signature.
	missingSigZip := filepath.Join(tmp, "missing-sig.zip")
	writeTestFile(t, missingSigZip, zipBytes)
	cfg = map[string]any{"zipPath": missingSigZip, "sha256": sha, "root": filepath.Join(t.TempDir(), "no-sig"), "version": ""}
	ref = checkCase(t, cfg, true)
	if ref.Message != "Release signature is required" {
		t.Fatalf("unexpected message %q", ref.Message)
	}
	// Invalid signature.
	badSigZip := filepath.Join(tmp, "bad-sig.zip")
	writeTestFile(t, badSigZip, zipBytes)
	writeTestFile(t, badSigZip+".sig", make([]byte, 64))
	cfg = map[string]any{"zipPath": badSigZip, "sha256": sha, "root": filepath.Join(t.TempDir(), "bad-sig"), "version": ""}
	ref = checkCase(t, cfg, true)
	if ref.Message != "Invalid release signature" {
		t.Fatalf("unexpected message %q", ref.Message)
	}
	// Version mismatch leaves previous install untouched.
	nodeRoot := filepath.Join(t.TempDir(), "ver-node")
	goRoot := filepath.Join(t.TempDir(), "ver-go")
	seedInstall(t, nodeRoot)
	seedInstall(t, goRoot)
	cfg = map[string]any{"zipPath": zipPath, "sha256": sha, "root": nodeRoot, "version": "1.8.0"}
	nodeCfg := map[string]any{"zipPath": zipPath, "sha256": sha, "root": nodeRoot, "version": "1.8.0"}
	ref = runNode(nodeCfg)
	goOut, goErr := runGo(map[string]any{"zipPath": zipPath, "sha256": sha, "root": goRoot, "version": "1.8.0"})
	if ref.OK || goErr == nil || goErr.Error() != ref.Message {
		t.Fatalf("version mismatch: GO=%v NODE=%+v", goErr, ref)
	}
	if !reflect.DeepEqual(goOut.Events, ref.Events) || !reflect.DeepEqual(goOut.Snapshot, ref.Snapshot) {
		t.Fatalf("version mismatch side effects differ\nGO=%+v\nNODE=%+v", goOut, ref)
	}
	// Successful install with a sha256: prefix and uppercase hex.
	nodeRoot = filepath.Join(t.TempDir(), "ok-node")
	goRoot = filepath.Join(t.TempDir(), "ok-go")
	seedInstall(t, nodeRoot)
	seedInstall(t, goRoot)
	prefixed := "SHA256:" + strings.ToUpper(sha)
	ref = runNode(map[string]any{"zipPath": zipPath, "sha256": prefixed, "root": nodeRoot, "version": "1.7.0"})
	goOut, goErr = runGo(map[string]any{"zipPath": zipPath, "sha256": prefixed, "root": goRoot, "version": "1.7.0"})
	if goErr != nil {
		t.Fatalf("apply zip: %v", goErr)
	}
	if !ref.OK || goOut.Result.Version != ref.Result.Version {
		t.Fatalf("success mismatch GO=%+v NODE=%+v", goOut.Result, ref.Result)
	}
	if !reflect.DeepEqual(goOut.Events, ref.Events) || !reflect.DeepEqual(goOut.Snapshot, ref.Snapshot) {
		t.Fatalf("success side effects differ\nGO=%+v\nNODE=%+v", goOut, ref)
	}
	if len(goOut.Events) != 3 || goOut.Events[0] != (Progress{Phase: "verifying", Percent: 80}) ||
		goOut.Events[1] != (Progress{Phase: "installing", Percent: 90}) ||
		goOut.Events[2] != (Progress{Phase: "installing", Percent: 100}) {
		t.Fatalf("unexpected events: %+v", goOut.Events)
	}
	if goOut.Result.PreviousVersion == nil || *goOut.Result.PreviousVersion != "1.6.0" {
		t.Fatalf("previous version: %+v", goOut.Result.PreviousVersion)
	}
}

func TestClearServiceWorkerCacheParity(t *testing.T) {
	repo := testRepoRoot(t)
	setup := func(home string) {
		claude := filepath.Join(home, ".config", "Claude")
		switch locate.DefaultPlatform() {
		case "darwin":
			claude = filepath.Join(home, "Library", "Application Support", "Claude")
		case "win32":
			claude = filepath.Join(home, "AppData", "Roaming", "Claude")
		}
		writeTestString(t, filepath.Join(claude, "Service Worker", "Cache", "data"), "sw")
		writeTestString(t, filepath.Join(claude, "Partitions", "p1", "Service Worker", "data"), "p1")
		writeTestString(t, filepath.Join(claude, "Partitions", "p2", "Service Worker", "data"), "p2")
		writeTestString(t, filepath.Join(claude, "Partitions", "not-a-dir"), "file")
		writeTestString(t, filepath.Join(claude, "Local Storage", "keep"), "keep")
	}
	script := `
const fs = require('fs');
const path = require('path');
const updater = require(process.argv[1] + '/ccu-update.js');
const cfg = JSON.parse(process.argv[2]);
` + nodeSnapshotHelper + `
const cleared = updater.clearServiceWorkerCache();
process.stdout.write(JSON.stringify({ cleared, snapshot: snapshot(cfg.home) }));
`
	nodeHome := filepath.Join(t.TempDir(), "home")
	setup(nodeHome)
	cfgJSON, err := json.Marshal(map[string]string{"home": nodeHome})
	if err != nil {
		t.Fatal(err)
	}
	nodeTmp := t.TempDir()
	cmd := exec.Command("node", "-e", script, repo, string(cfgJSON))
	cmd.Env = append(os.Environ(),
		"HOME="+nodeHome, "USERPROFILE="+nodeHome, "APPDATA="+filepath.Join(nodeHome, "AppData", "Roaming"),
		"TMPDIR="+nodeTmp, "TMP="+nodeTmp, "TEMP="+nodeTmp,
		"NODE_NO_WARNINGS=1",
	)
	raw, err := cmd.Output()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			t.Fatalf("node oracle failed: %v\n%s", err, exitErr.Stderr)
		}
		t.Skipf("node oracle unavailable: %v", err)
	}
	var ref struct {
		Cleared  []string     `json:"cleared"`
		Snapshot treeSnapshot `json:"snapshot"`
	}
	if err := json.Unmarshal(raw, &ref); err != nil {
		t.Fatal(err)
	}
	goHome := filepath.Join(t.TempDir(), "home")
	setup(goHome)
	cleared := ClearServiceWorkerCache(ClearCacheOptions{Home: goHome, Env: func(string) string { return "" }})
	toRelative := func(home string, paths []string) []string {
		out := make([]string, len(paths))
		for i, p := range paths {
			rel, err := filepath.Rel(home, p)
			if err != nil {
				t.Fatal(err)
			}
			out[i] = filepath.ToSlash(rel)
		}
		sort.Strings(out)
		return out
	}
	if got, want := toRelative(goHome, cleared), toRelative(nodeHome, ref.Cleared); !reflect.DeepEqual(got, want) {
		t.Fatalf("cleared mismatch GO=%v NODE=%v", got, want)
	}
	if got := snapshotTree(t, goHome); !reflect.DeepEqual(got, ref.Snapshot) {
		t.Fatalf("remaining tree mismatch\nGO=%+v\nNODE=%+v", got, ref.Snapshot)
	}
	// Windows and fallback platform roots are addressable through the options.
	winHome := t.TempDir()
	appData := filepath.Join(winHome, "Roaming")
	writeTestString(t, filepath.Join(appData, "Claude", "Service Worker", "x"), "x")
	winCleared := ClearServiceWorkerCache(ClearCacheOptions{
		Platform: "win32",
		Home:     winHome,
		Env: func(key string) string {
			if key == "APPDATA" {
				return appData
			}
			return ""
		},
	})
	if len(winCleared) != 1 || !strings.Contains(filepath.ToSlash(winCleared[0]), "/Roaming/Claude/Service Worker") {
		t.Fatalf("unexpected win32 cleared: %v", winCleared)
	}
	linuxHome := t.TempDir()
	writeTestString(t, filepath.Join(linuxHome, ".config", "Claude", "Service Worker", "x"), "x")
	linuxCleared := ClearServiceWorkerCache(ClearCacheOptions{
		Platform: "linux",
		Home:     linuxHome,
		Env:      func(string) string { return "" },
	})
	if len(linuxCleared) != 1 || !strings.Contains(filepath.ToSlash(linuxCleared[0]), "/.config/Claude/Service Worker") {
		t.Fatalf("unexpected linux cleared: %v", linuxCleared)
	}
}

func TestReplaceDirsAtomicRollback(t *testing.T) {
	root := t.TempDir()
	writeTestString(t, filepath.Join(root, "extension", "old.js"), "old extension")
	writeTestString(t, filepath.Join(root, "runtime", "old.js"), "old runtime")
	writeTestString(t, filepath.Join(root, "extension.new", "new.js"), "new extension")
	// runtime.new intentionally missing, so installing the second tree fails.
	if err := ReplaceDirsAtomic(root, []string{"extension", "runtime"}); err == nil {
		t.Fatal("expected atomic replace failure")
	}
	extData, err := os.ReadFile(filepath.Join(root, "extension", "old.js"))
	if err != nil || string(extData) != "old extension" {
		t.Fatalf("extension was not rolled back: %q %v", extData, err)
	}
	rtData, err := os.ReadFile(filepath.Join(root, "runtime", "old.js"))
	if err != nil || string(rtData) != "old runtime" {
		t.Fatalf("runtime was not restored: %q %v", rtData, err)
	}
	if pathExists(filepath.Join(root, "extension", "new.js")) {
		t.Fatal("partial new extension remained after rollback")
	}
}

func TestNormalizeShaAndSha256File(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fixture.bin")
	writeTestFile(t, path, []byte("hello"))
	got, err := Sha256File(path)
	if err != nil {
		t.Fatal(err)
	}
	want := "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
	if got != want {
		t.Fatalf("sha256 = %q, want %q", got, want)
	}
	for input, expected := range map[string]string{
		"  SHA256:ABCDEF  ": "abcdef",
		"sha256:deadbeef":   "deadbeef",
		"":                  "",
	} {
		if out := NormalizeSha(input); out != expected {
			t.Fatalf("NormalizeSha(%q) = %q, want %q", input, out, expected)
		}
	}
}

func TestRuntimeSyntax(t *testing.T) {
	pkg := makeValidPackage(t, t.TempDir(), "1.0.0")
	for _, name := range RuntimeFiles {
		data, err := os.ReadFile(filepath.Join(testRepoRoot(t), name))
		if err != nil {
			t.Fatal(err)
		}
		writeTestString(t, filepath.Join(pkg, "runtime", name), string(data))
	}
	if _, err := ValidatePackageDir(pkg, ""); err != nil {
		t.Fatal(err)
	}
	for _, name := range RuntimeFiles {
		file := filepath.Join(pkg, "runtime", name)
		writeTestString(t, file, "const broken = ;")
		if _, err := ValidatePackageDir(pkg, ""); err == nil || !strings.Contains(err.Error(), name) {
			t.Fatalf("%s: %v", name, err)
		}
		writeTestString(t, file, "throw Error('must not execute');")
	}
}
