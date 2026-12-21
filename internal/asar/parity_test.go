package asar

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func testArchive(header string, body []byte) []byte {
	offset := (16 + len(header) + 3) &^ 3
	raw := make([]byte, offset)
	for i, v := range []int{4, offset - 8, offset - 12, len(header)} {
		binary.LittleEndian.PutUint32(raw[4*i:], uint32(v))
	}
	copy(raw[16:], header)
	return append(raw, body...)
}

func nodeReference(t *testing.T, mode string, inputs, result any) {
	t.Helper()
	ref := filepath.Join("..", "..", "tests", "go-parity", "reference.js")
	data, err := json.Marshal(inputs)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", ref, mode)
	home := t.TempDir()
	cmd.Env = append(os.Environ(), "HOME="+home, "TMPDIR="+home, "USERPROFILE="+home, "TEMP="+home, "TMP="+home)
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Node reference failed: %v %s", err, out)
	}
	if err := json.Unmarshal(out, result); err != nil {
		t.Fatalf("bad reference output %s: %v", out, err)
	}
}

type nodeObservation struct {
	Accepted   bool
	Header     string
	DataOffset int
	Digest     string
}

func TestHeaderParityWithNode(t *testing.T) {
	var cases []struct {
		name  string
		raw   []byte
		valid bool
	}
	for pad := 0; pad < 4; pad++ {
		header := `{"files":{"nested":{"files":{"café.js":{"offset":"0","size":3}}}}}` + strings.Repeat(" ", pad)
		cases = append(cases, struct {
			name  string
			raw   []byte
			valid bool
		}{fmt.Sprintf("alignment-%d", pad), testArchive(header, []byte{0, 128, 255}), true})
	}
	huge := testArchive(`{"files":{}}`, nil)
	binary.LittleEndian.PutUint32(huge[12:], 0xffffffff)
	cases = append(cases,
		struct {
			name  string
			raw   []byte
			valid bool
		}{"empty-index", testArchive(`{"files":{}}`, nil), true},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"unpacked", testArchive(`{"files":{"native.node":{"unpacked":true,"size":16}}}`, nil), true},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"short-prefix", []byte{4, 0, 0}, false},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"oversized-length", huge, false},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"invalid-json", testArchive("{", nil), false},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"missing-index", testArchive("{}", nil), false},
		struct {
			name  string
			raw   []byte
			valid bool
		}{"truncated-header", testArchive(`{"files":{}}`, nil)[:18], false},
	)
	inputs := make([][]byte, len(cases))
	for i, c := range cases {
		inputs[i] = c.raw
	}
	var refs []nodeObservation
	nodeReference(t, "headers", inputs, &refs)
	if len(refs) != len(cases) {
		t.Fatalf("expected %d reference rows, got %d", len(cases), len(refs))
	}
	dir := t.TempDir()
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			file := filepath.Join(dir, fmt.Sprintf("case-%d.asar", i))
			if err := os.WriteFile(file, c.raw, 0o600); err != nil {
				t.Fatal(err)
			}
			info, err := ReadHeaderMinimal(file)
			accepted := err == nil
			if accepted != c.valid || refs[i].Accepted != c.valid {
				t.Fatalf("accepted Go=%v Node=%v expected=%v err=%v", accepted, refs[i].Accepted, c.valid, err)
			}
			if !accepted {
				return
			}
			digest, err := HeaderHash(file)
			if err != nil {
				t.Fatal(err)
			}
			wantHeader, err := base64.StdEncoding.DecodeString(refs[i].Header)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(info.HeaderBuf, wantHeader) {
				t.Fatalf("header bytes differ")
			}
			if info.DataOffset != int64(refs[i].DataOffset) {
				t.Fatalf("dataOffset Go=%d Node=%d", info.DataOffset, refs[i].DataOffset)
			}
			if digest != refs[i].Digest {
				t.Fatalf("digest Go=%s Node=%s", digest, refs[i].Digest)
			}
			wantDigest := sha256.Sum256(info.HeaderBuf)
			if digest != hex.EncodeToString(wantDigest[:]) {
				t.Fatal("digest is not over raw header bytes")
			}
		})
	}
}

func TestReadHeaderRawAndTryLoad(t *testing.T) {
	dir := t.TempDir()
	pkg := []byte(`{"name":"claude","version":"1.0.0","main":"index.js"}`)
	header := fmt.Sprintf(`{"files":{"package.json":{"size":%d,"offset":"0"}}}`, len(pkg))
	file := filepath.Join(dir, "app.asar")
	if err := os.WriteFile(file, testArchive(header, pkg), 0o600); err != nil {
		t.Fatal(err)
	}
	raw, err := ReadHeaderRaw(file)
	if err != nil {
		t.Fatal(err)
	}
	if raw.DataOffset != int64((16+len(header)+3)&^3) {
		// The archive helper pads to the next 4-byte boundary, not 16;
		// verify against the stored payload size instead.
		t.Fatalf("unexpected data offset %d", raw.DataOffset)
	}
	loaded := TryLoad(file)
	if loaded == nil || loaded.Pkg == nil {
		t.Fatal("expected package.json to load")
	}
	name, _ := loaded.Pkg.Get("name")
	if name == nil || name.Str != "claude" {
		t.Fatalf("unexpected package name %#v", name)
	}
	if string(loaded.PkgBuf) != string(pkg) {
		t.Fatal("package bytes changed")
	}
}

func TestMarkerParityWithNode(t *testing.T) {
	marker := func(value string) []byte {
		header := fmt.Sprintf(`{"files":{".ccu-marker.json":{"size":%d,"offset":"3"}}}`, len(value))
		return testArchive(header, []byte("abc"+value))
	}
	cases := []struct {
		name  string
		raw   []byte
		state string
	}{
		{"absent", testArchive(`{"files":{}}`, nil), "unpatched"},
		{"current-at-nonzero-offset", marker(`{"payloadVersion":"old","patchVersion":"fixture-v1"}`), "patched"},
		{"stale", marker(`{"patchVersion":"fixture-v0"}`), "stale"},
		{"legacy", marker(`{"payloadVersion":"fixture-v1"}`), "stale"},
		{"numeric-version", marker(`{"patchVersion":1}`), "stale"},
		{"invalid-json", marker("{"), "error"},
		{"empty", marker(""), "error"},
		{"unpacked", testArchive(`{"files":{".ccu-marker.json":{"size":2,"offset":"0","unpacked":true}}}`, []byte("{}")), "error"},
		{"negative-offset", testArchive(`{"files":{".ccu-marker.json":{"size":2,"offset":"-1"}}}`, []byte("{}")), "error"},
		{"truncated-body", testArchive(`{"files":{".ccu-marker.json":{"size":3,"offset":"0"}}}`, []byte("{}")), "error"},
		{"at-size-limit", marker("{}" + strings.Repeat(" ", 65534)), "stale"},
		{"over-size-limit", marker("{}" + strings.Repeat(" ", 65535)), "error"},
	}
	inputs := make([][]byte, len(cases))
	for i, c := range cases {
		inputs[i] = c.raw
	}
	var refs []string
	nodeReference(t, "markers", inputs, &refs)
	if len(refs) != len(cases) {
		t.Fatalf("expected %d marker rows, got %d", len(cases), len(refs))
	}
	dir := t.TempDir()
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			file := filepath.Join(dir, fmt.Sprintf("marker-%d.asar", i))
			if err := os.WriteFile(file, c.raw, 0o600); err != nil {
				t.Fatal(err)
			}
			// Node reference passes expectedPatchVersion fixture-v1.
			got := CheckPatch(file, "fixture-v1").State
			if got != c.state || refs[i] != c.state {
				t.Fatalf("Go=%s Node=%s expected=%s", got, refs[i], c.state)
			}
		})
	}
}

func TestHeaderJSONPreservesOrderAndEscapes(t *testing.T) {
	input := `{"z":1,"a":"x","nested":{"b":[1,"é",true,null]}}`
	val, err := ParseJSON([]byte(input))
	if err != nil {
		t.Fatal(err)
	}
	if got := StringifyJSON(val); got != input {
		t.Fatalf("compact Go=%s want=%s", got, input)
	}
	pretty := MarshalIndent2(val)
	if !strings.Contains(string(pretty), "\n  \"a\": \"x\"") {
		t.Fatalf("unexpected pretty output %s", pretty)
	}
	// Updating an existing key preserves its position; adding appends.
	val.Set("z", NewNumber(2))
	val.Set("new", NewString("v"))
	want := `{"z":2,"a":"x","nested":{"b":[1,"é",true,null]},"new":"v"}`
	if got := StringifyJSON(val); got != want {
		t.Fatalf("Go=%s want=%s", got, want)
	}
}
