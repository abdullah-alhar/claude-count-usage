package locate

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

type fakeFS struct {
	files map[string]bool
	dirs  map[string][]DirEntry
}

func newFakeFS() *fakeFS {
	return &fakeFS{files: map[string]bool{}, dirs: map[string][]DirEntry{}}
}

func (f *fakeFS) Exists(path string) bool { return f.files[path] }
func (f *fakeFS) IsDir(path string) bool  { return f.files[path] }
func (f *fakeFS) ReadDir(path string) ([]DirEntry, error) {
	entries, ok := f.dirs[path]
	if !ok {
		return nil, os.ErrNotExist
	}
	return entries, nil
}

func TestCompareSemverParityWithNode(t *testing.T) {
	pairs := [][2]string{
		{"1.10.0", "1.9.10"}, {"1.9.10", "1.9.0"}, {"1.0", "1.0.0"}, {"1.0.0", "1.0"},
		{"1.0.0-beta", "1.0.0"}, {"1.0.0-alpha", "1.0.0-beta"}, {"bad", "1.0.0"},
		{"bad", "worse"}, {"1.2.3-a", "1.2.3-a"}, {"2", "10"},
	}
	ref := filepath.Join("..", "..", "heal", "check.js")
	script := `const {compareSemver}=require(process.argv[1]);let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);console.log(JSON.stringify(p.map(x=>compareSemver(x[0],x[1]))))});`
	data, _ := json.Marshal(pairs)
	cmd := exec.Command("node", "-e", script, ref)
	home := t.TempDir()
	cmd.Env = append(os.Environ(), "HOME="+home, "TMPDIR="+home)
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v %s", err, out)
	}
	var want []int
	if err := json.Unmarshal(out, &want); err != nil {
		t.Fatal(err)
	}
	for i, pair := range pairs {
		got := CompareSemver(pair[0], pair[1])
		if got != want[i] {
			t.Fatalf("CompareSemver(%q,%q)=%d want %d", pair[0], pair[1], got, want[i])
		}
	}
}

func TestResolveInstallWindowsSquirrelPreference(t *testing.T) {
	root := `C:\Users\u\AppData\Local\Programs\Claude`
	portableRoot := `C:\Users\u\AppData\Local\ClaudeDesktopInjector\Claude`
	fs := newFakeFS()
	for _, p := range []string{
		portableRoot + `\resources\app.asar`,
		root + `\app-1.9.0\resources\app.asar`,
		root + `\app-1.10.0\resources\app.asar`,
		root + `\app-1.9.10\resources\app.asar`,
	} {
		fs.files[p] = true
	}
	fs.files[portableRoot] = true
	fs.files[portableRoot+`\resources\app.asar`] = false
	fs.files[portableRoot+`\resources`] = false
	fs.files[`C:\Users\u\AppData\Local\ClaudeDesktopInjector\Claude\resources\app.asar`] = true
	fs.files[root] = true
	fs.files[root+`\app-1.9.0`] = true
	fs.files[root+`\app-1.10.0`] = true
	fs.files[root+`\app-1.9.10`] = true
	fs.files[root+`\app-2.0.0`] = true
	fs.dirs[root] = []DirEntry{
		{Name: "app-1.9.0", IsDir: true},
		{Name: "app-1.10.0", IsDir: true},
		{Name: "app-1.9.10", IsDir: true},
		{Name: "app-2.0.0", IsDir: true},
	}
	fs.dirs[portableRoot] = nil
	d := Deps{
		Platform: "win32",
		Home:     `C:\Users\u`,
		Env:      func(string) string { return "" },
		FS:       fs,
		SearchRoots: []SearchRoot{
			{Dir: portableRoot, Portable: true},
			{Dir: root},
		},
	}
	// Portable root has a direct resources/app.asar, so drop its directory listing
	// and make a dedicated root without that file to test Squirrel preference.
	portableNoAsar := `D:\portable\Claude`
	d.SearchRoots = []SearchRoot{{Dir: portableNoAsar, Portable: true}, {Dir: root}}
	got := ResolveInstall(d)
	if got == nil {
		t.Fatal("expected resolution")
	}
	if got.AsarPath != root+`\app-1.10.0\resources\app.asar` || got.Version != "1.10.0" || got.Portable {
		t.Fatalf("unexpected install %+v", got)
	}
	if got.AppPath != root || got.VersionDir != root+`\app-1.10.0` || got.Platform != "win32" {
		t.Fatalf("unexpected install fields %+v", got)
	}
}

func TestResolveInstallWindowsPortableFallback(t *testing.T) {
	portable := `C:\Users\u\AppData\Local\ClaudeDesktopInjector\Claude`
	fs := newFakeFS()
	fs.files[portable] = true
	fs.files[portable+`\resources\app.asar`] = true
	fs.files[portable+`\resources`] = true
	fs.dirs[portable] = nil
	d := Deps{Platform: "win32", Home: `C:\Users\u`, Env: func(string) string { return "" }, FS: fs}
	got := ResolveInstall(d)
	if got == nil || !got.Portable || got.AsarPath != portable+`\resources\app.asar` || got.Version != "" {
		t.Fatalf("unexpected portable install %+v", got)
	}
}

func TestLocateClaudeDarwinAndWindows(t *testing.T) {
	home := t.TempDir()
	asar := filepath.Join(home, "Applications", "Claude.app", "Contents", "Resources", "app.asar")
	if err := os.MkdirAll(filepath.Dir(asar), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(asar, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	got := LocateClaude(Deps{
		Platform:    "darwin",
		Home:        home,
		MacAppPaths: []string{filepath.Join(home, "Applications", "Claude.app")},
		FS:          OSFS{},
	})
	if got == nil || filepath.Clean(got.AsarPath) != asar || got.AppPath != filepath.Join(home, "Applications", "Claude.app") {
		t.Fatalf("unexpected darwin locate %+v", got)
	}

	fs := newFakeFS()
	portable := `C:\Users\u\AppData\Local\ClaudeDesktopInjector\Claude`
	fs.files[portable] = true
	fs.files[portable+`\resources\app.asar`] = true
	fs.files[portable+`\resources`] = true
	fs.dirs[portable] = nil
	wgot := LocateClaude(Deps{
		Platform: "win32",
		Home:     `C:\Users\u`,
		Env:      func(string) string { return "" },
		FS:       fs,
	})
	if wgot == nil || !wgot.Portable || wgot.AsarPath != portable+`\resources\app.asar` {
		t.Fatalf("unexpected windows locate %+v", wgot)
	}
}

func TestRootsAndBackupPaths(t *testing.T) {
	env := func(k string) string {
		if k == "APPDATA" {
			return `C:\Users\u\AppData\Roaming`
		}
		if k == "XDG_CONFIG_HOME" {
			return "/home/u/.cfg"
		}
		return ""
	}
	if got := CcuRoot("darwin", "/home/u", env); got != "/home/u/Library/Application Support/ClaudeCountUsage" {
		t.Fatalf("darwin root %q", got)
	}
	if got := CcuRoot("win32", `C:\Users\u`, env); got != `C:\Users\u\AppData\Roaming\ClaudeCountUsage` {
		t.Fatalf("win root %q", got)
	}
	if got := CcuRoot("linux", "/home/u", env); got != "/home/u/.cfg/ClaudeCountUsage" {
		t.Fatalf("linux root %q", got)
	}
	if got := BackupPath("darwin", "/Applications/Claude.app/Contents/Resources/app.asar", "/rt", "/home/u", env); got != "/rt/backup/app.asar.original" {
		t.Fatalf("darwin backup %q", got)
	}
	if got := BackupPath("win32", `C:\Claude\resources\app.asar`, "", `C:\Users\u`, env); got != `C:\Claude\resources\app.asar.bak` {
		t.Fatalf("win backup %q", got)
	}
}

func TestFindNewestWindowsAsarInDirUnversioned(t *testing.T) {
	dir := `C:\Claude`
	fs := newFakeFS()
	fs.files[dir] = true
	fs.files[dir+`\app\resources\app.asar`] = true
	fs.files[dir+`\resources\app.asar`] = false
	fs.dirs[dir] = nil
	got := FindNewestWindowsAsarInDir(fs, dir, "win32")
	if got == nil || got.AsarPath != dir+`\app\resources\app.asar` || got.Version != "" || got.VersionDir != dir {
		t.Fatalf("unexpected unversioned install %+v", got)
	}
}
