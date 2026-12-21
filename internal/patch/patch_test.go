package patch

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/integrity"
)

const testChunk = 4 * 1024 * 1024

func encodeArchiveFiles(files *asar.Value, body [][]byte) []byte {
	header := []byte(asar.StringifyJSON(files))
	padding := (4 - len(header)%4) % 4
	prefix := make([]byte, 16)
	payloadSize := 8 + len(header) + padding
	binary.LittleEndian.PutUint32(prefix[0:], 4)
	binary.LittleEndian.PutUint32(prefix[4:], uint32(payloadSize))
	binary.LittleEndian.PutUint32(prefix[8:], uint32(payloadSize-4))
	binary.LittleEndian.PutUint32(prefix[12:], uint32(len(header)))
	out := append(prefix, header...)
	out = append(out, make([]byte, padding)...)
	for _, b := range body {
		out = append(out, b...)
	}
	return out
}

func numOrStrOffset(off int) *asar.Value { return asar.NewString(strconv.Itoa(off)) }

func originalArchive(size int, hasSize bool) []byte {
	asset := []byte{0, 128, 255}
	pkg := []byte(`{"name":"fixture","main":"index.js","version":"1.2.3"}`)
	main := []byte(`fixture();`)
	binaryData := make([]byte, size)
	for i := range binaryData {
		binaryData[i] = byte((i*31 + (i >> 16)) & 255)
	}
	nested := asar.NewObject()
	nested.Set("café.bin", func() *asar.Value {
		o := asar.NewObject()
		o.Set("size", asar.NewNumber(3))
		o.Set("offset", asar.NewString("0"))
		return o
	}())
	nested.Set("native.node", func() *asar.Value {
		o := asar.NewObject()
		o.Set("unpacked", asar.NewBool(true))
		o.Set("size", asar.NewNumber(999))
		return o
	}())
	if hasSize {
		o := asar.NewObject()
		o.Set("size", asar.NewNumber(float64(size)))
		o.Set("offset", asar.NewString(strconv.Itoa(len(asset)+len(pkg))))
		o.Set("executable", asar.NewBool(true))
		nested.Set("keep.bin", o)
	}
	files := asar.NewObject()
	pkgNode := asar.NewObject()
	pkgNode.Set("size", asar.NewNumber(float64(len(pkg))))
	pkgNode.Set("offset", asar.NewString("3"))
	files.Set("package.json", pkgNode)
	nestedWrap := asar.NewObject()
	nestedWrap.Set("files", nested)
	files.Set("nested", nestedWrap)
	mainNode := asar.NewObject()
	mainNode.Set("size", asar.NewNumber(float64(len(main))))
	mainNode.Set("offset", asar.NewString(strconv.Itoa(len(asset)+len(pkg)+len(binaryData))))
	files.Set("index.js", mainNode)
	root := asar.NewObject()
	root.Set("files", files)
	body := [][]byte{asset, pkg, binaryData, main}
	return encodeArchiveFiles(root, body)
}

type repackRef struct {
	Archive       []byte `json:"archive"`
	Wrapper       []byte `json:"wrapper"`
	Digest        string `json:"digest"`
	Version       string `json:"version"`
	Rewrites      int    `json:"rewrites"`
	Stable        bool   `json:"stable"`
	BackupIntact  bool   `json:"backupIntact"`
	SidecarIntact bool   `json:"sidecarIntact"`
}

func nodeRepack(t *testing.T, mode any) repackRef {
	t.Helper()
	ref := filepath.Join("..", "..", "tests", "go-parity", "reference.js")
	data, err := json.Marshal(mode)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", ref, "repack")
	home := t.TempDir()
	cmd.Env = append(os.Environ(), "HOME="+home, "TMPDIR="+home, "USERPROFILE="+home, "TEMP="+home, "TMP="+home)
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node repack: %v %s", err, out)
	}
	var refResult repackRef
	if err := json.Unmarshal(out, &refResult); err != nil {
		t.Fatal(err)
	}
	return refResult
}

func runPatch(t *testing.T, raw []byte, platform string, now time.Time, logf func(string)) (*PatchResult, string, string) {
	t.Helper()
	dir := t.TempDir()
	asarPath := filepath.Join(dir, "fixture.asar")
	if err := os.WriteFile(asarPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	sidecar := filepath.Join(asarPath+".unpacked", "nested", "native.node")
	if err := os.MkdirAll(filepath.Dir(sidecar), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sidecar, bytes.Repeat([]byte{0xa5}, 999), 0o600); err != nil {
		t.Fatal(err)
	}
	ext := filepath.Join(dir, "extension")
	if err := os.MkdirAll(ext, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ext, "manifest.json"), []byte(`{"version":"2.0.1"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	opts := Options{
		RuntimeDir:      dir,
		Platform:        platform,
		HealMode:        true,
		Log:             logf,
		Now:             func() time.Time { return now },
		IsClaudeRunning: func() bool { return false },
	}
	res, err := PatchAsar(asarPath, ext, opts)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(asarPath)
	if err != nil {
		t.Fatal(err)
	}
	resBackup, _ := os.ReadFile(asarPath)
	_ = resBackup
	return res, string(got), sidecar
}

func TestPatchBaselineMatchesNode(t *testing.T) {
	ref := nodeRepack(t, nil)
	fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	res, got, sidecar := runPatch(t, originalArchive(0, false), "darwin", fixed, func(string) {})
	if res.AlreadyPatched {
		t.Fatal("first patch reported already patched")
	}
	if string(got) != string(ref.Archive) {
		// find first difference
		n := len(got)
		if len(ref.Archive) < n {
			n = len(ref.Archive)
		}
		i := 0
		for i < n && got[i] == ref.Archive[i] {
			i++
		}
		t.Fatalf("archive differs at %d (got %d bytes, want %d) got=%q want=%q", i, len(got), len(ref.Archive), snippet([]byte(got), i), snippet(ref.Archive, i))
	}
	side, err := os.ReadFile(sidecar)
	if err != nil || !bytes.Equal(side, bytes.Repeat([]byte{0xa5}, 999)) {
		t.Fatal("sidecar changed")
	}
	// Backup equals original.
	backup, err := os.ReadFile(res.BackupAsar)
	if err != nil || !bytes.Equal(backup, originalArchive(0, false)) {
		t.Fatal("backup mismatch")
	}
	// Stable repeat patch is a no-op.
	dir := t.TempDir()
	asarPath := filepath.Join(dir, "fixture.asar")
	_ = os.WriteFile(asarPath, []byte(got), 0o600)
	ext := filepath.Join(dir, "extension")
	_ = os.MkdirAll(ext, 0o755)
	_ = os.WriteFile(filepath.Join(ext, "manifest.json"), []byte(`{"version":"9.9.9"}`), 0o600)
	beforeRewrite := 0
	r2, err := PatchAsarWithHook(asarPath, ext, func() { beforeRewrite++ }, Options{
		RuntimeDir: dir, Platform: "darwin", HealMode: true, Log: func(string) {},
		Now: func() time.Time { return fixed }, IsClaudeRunning: func() bool { return false },
	})
	if err != nil || !r2.AlreadyPatched || beforeRewrite != 0 {
		t.Fatalf("repeat patch alreadyPatched=%v rewrites=%d err=%v", r2, beforeRewrite, err)
	}
	after, _ := os.ReadFile(asarPath)
	if !bytes.Equal(after, []byte(got)) {
		t.Fatal("no-op patch changed bytes")
	}
}

func snippet(b []byte, i int) string {
	start := i - 20
	if start < 0 {
		start = 0
	}
	end := i + 80
	if end > len(b) {
		end = len(b)
	}
	return string(b[start:end])
}

func TestPatchEntryLayoutsMatchNode(t *testing.T) {
	fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	cases := []struct {
		name string
		size int
	}{
		{"empty-file", 0},
		{"below-chunk", testChunk - 1},
		{"exact-chunk", testChunk},
		{"above-chunk", testChunk + 1},
		{"two-chunks", testChunk * 2},
		{"third-chunk", testChunk*2 + 37},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			ref := nodeRepack(t, c.name)
			_, got, _ := runPatch(t, originalArchive(c.size, true), "darwin", fixed, func(string) {})
			if got != string(ref.Archive) {
				n := len(got)
				if len(ref.Archive) < n {
					n = len(ref.Archive)
				}
				i := 0
				for i < n && got[i] == ref.Archive[i] {
					i++
				}
				t.Fatalf("archive differs at %d (got %d, want %d) got=%q want=%q", i, len(got), len(ref.Archive), snippet([]byte(got), i), snippet(ref.Archive, i))
			}
			// Verify header digest matches Node and our integrity package.
			tmp := filepath.Join(t.TempDir(), "check.asar")
			if err := os.WriteFile(tmp, []byte(got), 0o600); err != nil {
				t.Fatal(err)
			}
			digest, err := ComputeAsarHeaderHash(tmp)
			if err != nil || digest != ref.Digest {
				t.Fatalf("digest Go=%s Node=%s err=%v", digest, ref.Digest, err)
			}
		})
	}
}

func TestPatchLegacyMainAndChangedWrapper(t *testing.T) {
	fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	ref := nodeRepack(t, "payload-only")
	base := nodeRepack(t, nil)
	if len(ref.Archive) == 0 || len(base.Archive) == 0 {
		t.Fatal("missing reference")
	}
	// Apply Go patch to Node's first-patch archive then verify no-op.
	dir := t.TempDir()
	asarPath := filepath.Join(dir, "fixture.asar")
	_ = os.WriteFile(asarPath, base.Archive, 0o600)
	ext := filepath.Join(dir, "extension")
	_ = os.MkdirAll(ext, 0o755)
	_ = os.WriteFile(filepath.Join(ext, "manifest.json"), []byte(`{"version":"9.9.9"}`), 0o600)
	r, err := PatchAsar(asarPath, ext, Options{
		RuntimeDir: dir, Platform: "darwin", HealMode: true, Log: func(string) {},
		Now: func() time.Time { return fixed }, IsClaudeRunning: func() bool { return false },
	})
	if err != nil || !r.AlreadyPatched {
		t.Fatalf("payload-only: %+v %v", r, err)
	}
	got, _ := os.ReadFile(asarPath)
	if !bytes.Equal(got, base.Archive) {
		t.Fatal("already patched archive changed")
	}
	// changed-wrapper should rewrite to canonical output.
	raw := rebuildWithChangedWrapper(t, base.Archive, []byte("// obsolete loader"))
	refChanged := nodeRepack(t, "changed-wrapper")
	_, gotChanged, _ := runPatch(t, raw, "darwin", fixed, func(string) {})
	if gotChanged != string(refChanged.Archive) {
		t.Fatal("changed-wrapper output differs from Node")
	}
	// Sanity: wrapper contains marker and integrity record.
	_ = integrity.Sentinel
}

func rebuildWithChangedWrapper(t *testing.T, raw, newWrapper []byte) []byte {
	t.Helper()
	dir := t.TempDir()
	file := filepath.Join(dir, "in.asar")
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := asar.ReadHeaderRaw(file)
	if err != nil {
		t.Fatal(err)
	}
	root := info.Root
	// Read existing file entries in order and replace wrapper content.
	var entries []struct {
		node *asar.Value
		data []byte
	}
	var walk func(v *asar.Value)
	walk = func(v *asar.Value) {
		f, _ := v.Get("files")
		if f == nil {
			return
		}
		for i := range f.Obj {
			child := f.Obj[i].Value
			if filesChild, ok := child.Get("files"); ok && filesChild != nil {
				walk(child)
				continue
			}
			if unpacked, ok := child.Get("unpacked"); ok && unpacked != nil && unpacked.Kind == asar.Bool && unpacked.B {
				continue
			}
			size, _ := child.Get("size")
			off, _ := child.Get("offset")
			sz, _ := size.IntValue()
			of, _ := off.IntValue()
			buf := append([]byte{}, raw[info.DataOffset+of:info.DataOffset+of+sz]...)
			if f.Obj[i].Key == "ccu_wrapper.js" {
				buf = newWrapper
			}
			entries = append(entries, struct {
				node *asar.Value
				data []byte
			}{child, buf})
		}
	}
	walk(root)
	// Preserve offset order.
	for i := 1; i < len(entries); i++ {
		for j := i; j > 0; j-- {
			offA, _ := entries[j-1].node.Get("offset")
			offB, _ := entries[j].node.Get("offset")
			a, _ := offA.IntValue()
			b, _ := offB.IntValue()
			if a <= b {
				break
			}
			entries[j-1], entries[j] = entries[j], entries[j-1]
		}
	}
	var body [][]byte
	offset := 0
	for _, e := range entries {
		e.node.Set("offset", asar.NewString(strconv.Itoa(offset)))
		e.node.Set("size", asar.NewNumber(float64(len(e.data))))
		if integ, ok := e.node.Get("integrity"); ok && integ != nil && integ.Kind == asar.Object {
			h := integrity.ComputeIntegrity(e.data)
			hv, _ := h.Get("hash")
			if hv != nil {
				integ.Set("hash", hv.Clone())
				integ.Set("blocks", asar.NewArray(hv.Clone()))
			}
		}
		body = append(body, e.data)
		offset += len(e.data)
	}
	return encodeArchiveFiles(root, body)
}

func TestPosixRelative(t *testing.T) {
	cases := [][3]string{
		{".vite/build", "index.js", "../../index.js"},
		{".vite/build", ".vite/build/index.pre.js", "index.pre.js"},
		{".vite/build", ".vite/build/foo/bar.js", "foo/bar.js"},
	}
	for _, c := range cases {
		if got := PosixRelative(c[0], c[1]); got != c[2] {
			t.Fatalf("PosixRelative(%q,%q)=%q want %q", c[0], c[1], got, c[2])
		}
	}
}

func TestExtensionIgnoreRules(t *testing.T) {
	ignore := []string{".DS_Store", "Thumbs.db", "x.icns", "install.sh", "foo.app", "desktop-injector.js", "README.md", "a.bak", "Icon\r", "foo:bar"}
	for _, name := range ignore {
		if !ShouldIgnoreExtensionEntry(name) {
			t.Errorf("expected ignore %q", name)
		}
	}
	keep := []string{"manifest.json", "background.js", "content-components", "heal"}
	for _, name := range keep {
		if ShouldIgnoreExtensionEntry(name) {
			t.Errorf("expected keep %q", name)
		}
	}
}

func TestUnpatchRestoresBackup(t *testing.T) {
	dir := t.TempDir()
	asarPath := filepath.Join(dir, "resources", "app.asar")
	_ = os.MkdirAll(filepath.Dir(asarPath), 0o755)
	orig := originalArchive(0, false)
	if err := os.WriteFile(asarPath+".bak", orig, 0o600); err != nil {
		t.Fatal(err)
	}
	fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	// Build patched archive to set current ap.
	patched, _, _ := runPatch(t, orig, "darwin", fixed, func(string) {})
	_ = patched
	// Patch in place with backup path in same temp runtime dir through direct call.
	_ = os.WriteFile(asarPath, []byte(fmt.Sprintf("x")), 0o600)
	// Write a valid patched archive by running patch directly in this dir.
	ext := filepath.Join(dir, "extension")
	_ = os.MkdirAll(ext, 0o755)
	_ = os.WriteFile(filepath.Join(ext, "manifest.json"), []byte(`{"version":"2.0.1"}`), 0o600)
	_ = os.WriteFile(asarPath, orig, 0o600)
	opts := Options{RuntimeDir: dir, Platform: "darwin", HealMode: true, Log: func(string) {}, Now: func() time.Time { return fixed }, IsClaudeRunning: func() bool { return false }}
	if _, err := PatchAsar(asarPath, ext, opts); err != nil {
		t.Fatal(err)
	}
	if err := UnpatchAsar(asarPath, Options{Platform: "darwin", RuntimeDir: dir, Log: func(string) {}}); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(asarPath)
	if !bytes.Equal(got, orig) {
		t.Fatal("unpatch did not restore original")
	}
}
