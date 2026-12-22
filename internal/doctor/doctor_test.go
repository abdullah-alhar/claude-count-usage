package doctor

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/heal"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

type fakeDoctorRunner struct {
	replies map[string]*platform.RunResult
	calls   [][]string
}

func (f *fakeDoctorRunner) Run(command string, args []string, _ []string) platform.RunResult {
	call := append([]string{command}, args...)
	f.calls = append(f.calls, call)
	if f.replies == nil {
		return platform.RunResult{Status: 0}
	}
	res, ok := f.replies[filepath.Base(command)]
	if !ok {
		return platform.RunResult{Status: 0}
	}
	if res == nil {
		return platform.RunResult{Status: -1, Error: errors.New("unavailable")}
	}
	return *res
}

type doctorFixture struct {
	home   string
	app    string
	asar   string
	plist  string
	root   string
	report string
	hash   string
}

func writeDoctorFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func newDoctorFixture(t *testing.T) doctorFixture {
	t.Helper()
	home := t.TempDir()
	app := filepath.Join(home, "Applications", "Claude.app")
	asarPath := filepath.Join(app, "Contents", "Resources", "app.asar")
	plist := filepath.Join(app, "Contents", "Info.plist")
	root := filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage")
	reports := filepath.Join(home, "Library", "Logs", "DiagnosticReports")
	marker := asar.MarshalCompact(asar.BuildMarkerPayload(asar.PatchVersion, "", "", "2026-12-21T00:00:00.000Z"))
	rootNode := asar.NewObject()
	files := asar.NewObject()
	markerNode := asar.NewObject()
	markerNode.Set("size", asar.NewNumber(float64(len(marker))))
	markerNode.Set("offset", asar.NewString("0"))
	files.Set(asar.MarkerFilename, markerNode)
	rootNode.Set("files", files)
	header := asar.MarshalIndent2(rootNode)
	padLen := (4 - len(header)%4) % 4
	payloadSize := 8 + len(header) + padLen
	prefix := make([]byte, 16)
	putU32 := func(at int, v uint32) {
		prefix[at] = byte(v)
		prefix[at+1] = byte(v >> 8)
		prefix[at+2] = byte(v >> 16)
		prefix[at+3] = byte(v >> 24)
	}
	putU32(0, 4)
	putU32(4, uint32(payloadSize))
	putU32(8, uint32(payloadSize-4))
	putU32(12, uint32(len(header)))
	archive := append([]byte{}, prefix...)
	archive = append(archive, header...)
	archive = append(archive, make([]byte, padLen)...)
	archive = append(archive, marker...)
	writeDoctorFile(t, asarPath, archive)
	writeDoctorFile(t, plist, []byte("fixture"))
	sum := sha256.Sum256(header)
	return doctorFixture{
		home: home, app: app, asar: asarPath, plist: plist, root: root,
		report: reports, hash: hex.EncodeToString(sum[:]),
	}
}

func (f doctorFixture) writeCompleteAgent(t *testing.T, nodePath, script string) {
	t.Helper()
	dir := filepath.Join(f.root, "heal-agent")
	for _, name := range []string{"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js", "heal/status.js", "heal/scheduler.js", "heal/runner.js"} {
		writeDoctorFile(t, filepath.Join(dir, name), []byte(""))
	}
	writeDoctorFile(t, filepath.Join(dir, "heal", "check.js"), []byte("const PATCH_VERSION = '"+asar.PatchVersion+"';"))
	writeDoctorFile(t, filepath.Join(dir, "VERSION"), []byte(asar.PatchVersion))
	writeDoctorFile(t, nodePath, []byte(""))
	if err := os.Chmod(nodePath, 0o700); err != nil {
		t.Fatal(err)
	}
	plist := heal.BuildLaunchAgentPlist(heal.LaunchAgentOptions{
		ProgramArguments: []string{nodePath, script, "--heal"},
	})
	writeDoctorFile(t, heal.LaunchAgentPath(f.home, heal.LaunchAgentLabel), []byte(plist))
}

func defaultReplies(fixtureHash string) map[string]any {
	return map[string]any{
		"launchctl":  map[string]any{"status": 0},
		"plutil":     map[string]any{"status": 0, "stdout": "19.1.2\n"},
		"PlistBuddy": map[string]any{"status": 0, "stdout": fixtureHash},
		"codesign":   map[string]any{"status": 0},
		"xattr":      map[string]any{"status": 0, "stdout": ""},
	}
}

func goReplyMap(raw map[string]any) map[string]*platform.RunResult {
	out := map[string]*platform.RunResult{}
	for name, value := range raw {
		if value == nil {
			out[name] = nil
			continue
		}
		m := value.(map[string]any)
		res := &platform.RunResult{}
		if status, ok := m["status"].(int); ok {
			res.Status = status
		} else if statusF, ok := m["status"].(float64); ok {
			res.Status = int(statusF)
		}
		if stdout, ok := m["stdout"].(string); ok {
			res.Stdout = stdout
		}
		out[name] = res
	}
	return out
}

func repoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func runDoctorNodeOracle(t *testing.T, repo string, payload map[string]any) (string, [][]string) {
	t.Helper()
	script := `
const path = require('path');
const { doctor } = require(process.argv[1] + '/desktop-injector.js');
const cfg = JSON.parse(process.argv[2]);
const calls = [];
function run(cmd, args) {
  calls.push([cmd, ...args]);
  const name = path.basename(cmd);
  const reply = Object.prototype.hasOwnProperty.call(cfg.replies, name) ? cfg.replies[name] : { status: 0 };
  if (reply === null) throw new Error('unavailable');
  return reply;
}
const options = {
  platform: 'darwin', homedir: cfg.home, uid: 501,
  locate: () => (cfg.present ? { appPath: cfg.appPath, asarPath: cfg.asarPath } : null),
  run,
};
if (cfg.customFS) {
  options.fsImpl = { ...require('fs'),
    existsSync: file => file.startsWith(cfg.home + path.sep) && require('fs').existsSync(file) };
  delete options.locate;
}
const text = doctor(options);
process.stdout.write(JSON.stringify({ text, calls }));
`
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", "-e", script, repo, string(raw))
	cmd.Dir = repo
	out, err := cmd.Output()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			t.Fatalf("node oracle failed: %v\n%s", err, string(exitErr.Stderr))
		}
		t.Skipf("node oracle unavailable: %v", err)
	}
	var ref struct {
		Text  string     `json:"text"`
		Calls [][]string `json:"calls"`
	}
	if err := json.Unmarshal(out, &ref); err != nil {
		t.Fatal(err)
	}
	return ref.Text, ref.Calls
}

func goDoctorWith(f doctorFixture, present bool, replies map[string]any, customFS bool) (string, [][]string) {
	uid := 501
	fake := &fakeDoctorRunner{replies: goReplyMap(replies)}
	opts := Options{
		Platform: "darwin",
		Home:     f.home,
		UID:      &uid,
		Run:      fake,
		Locate: func() *locate.Install {
			if !present {
				return nil
			}
			return &locate.Install{AppPath: f.app, AsarPath: f.asar, Platform: "darwin"}
		},
	}
	if customFS {
		opts.FS = restrictedFS{home: f.home}
		opts.Locate = nil
	}
	text := Doctor(opts)
	return text, fake.calls
}

type restrictedFS struct {
	home string
}

func (r restrictedFS) Exists(path string) bool {
	if !strings.HasPrefix(path, r.home+string(filepath.Separator)) {
		return false
	}
	return locate.OSFS{}.Exists(path)
}
func (r restrictedFS) IsDir(path string) bool { return r.Exists(path) && locate.OSFS{}.IsDir(path) }
func (r restrictedFS) ReadDir(path string) ([]locate.DirEntry, error) {
	if !r.Exists(path) {
		return nil, os.ErrNotExist
	}
	return locate.OSFS{}.ReadDir(path)
}

func normalizeRepliesForJSON(raw map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range raw {
		if v == nil {
			out[k] = nil
			continue
		}
		m := v.(map[string]any)
		status := 0
		if s, ok := m["status"].(int); ok {
			status = s
		} else if s, ok := m["status"].(float64); ok {
			status = int(s)
		}
		entry := map[string]any{"status": status}
		if stdout, ok := m["stdout"].(string); ok {
			entry["stdout"] = stdout
		}
		out[k] = entry
	}
	return out
}

func assertDoctorParity(t *testing.T, repo string, f doctorFixture, present bool, replies map[string]any, customFS bool) (string, [][]string) {
	t.Helper()
	payload := map[string]any{
		"home": f.home, "appPath": f.app, "asarPath": f.asar, "present": present,
		"replies": normalizeRepliesForJSON(replies), "customFS": customFS,
	}
	nodeText, nodeCalls := runDoctorNodeOracle(t, repo, payload)
	goText, goCalls := goDoctorWith(f, present, replies, customFS)
	if goText != nodeText {
		t.Fatalf("doctor output mismatch\nGO:\n%s\nNODE:\n%s", goText, nodeText)
	}
	toLines := func(calls [][]string) []string {
		out := make([]string, len(calls))
		for i, call := range calls {
			out[i] = strings.Join(call, " ")
		}
		return out
	}
	if strings.Join(toLines(goCalls), "\n") != strings.Join(toLines(nodeCalls), "\n") {
		t.Fatalf("doctor calls mismatch\nGO:\n%v\nNODE:\n%v", toLines(goCalls), toLines(nodeCalls))
	}
	return goText, goCalls
}

func TestDoctorHealthyParityAndReadOnly(t *testing.T) {
	repo := repoRoot(t)
	f := newDoctorFixture(t)
	nodePath := filepath.Join(f.home, "node")
	script := filepath.Join(f.root, "heal-agent", "desktop-injector.js")
	f.writeCompleteAgent(t, nodePath, script)
	replies := defaultReplies(f.hash)
	text, calls := assertDoctorParity(t, repo, f, true, replies, false)
	for _, want := range []string{
		"=== Claude Count Usage doctor (read-only) ===",
		"Claude app: ~" + strings.TrimPrefix(f.app, f.home),
		"Patch state: patched (Marker matches patchVersion " + asar.PatchVersion + ")",
		"Claude version: 19.1.2",
		"Info.plist ASAR SHA-256: " + f.hash,
		"ASAR header SHA-256: " + f.hash,
		"Integrity: match",
		"codesign: pass (exit 0)",
		"Quarantine: absent",
		"LaunchAgent: plist=yes, loaded=yes",
		"Node executable: yes | Script exists: yes | Inside heal-agent: yes",
		"Heal agent: complete",
		"VERSION: " + asar.PatchVersion + " | PATCH_VERSION: " + asar.PatchVersion + " | Expected: " + asar.PatchVersion + " | Match: yes",
		"Latest Claude crash report: none found",
		"Last logged heal exit: unknown",
		"heal.log (last 50 nonempty lines):",
		"(empty or unavailable)",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
	if strings.Contains(text, f.home) {
		t.Fatalf("home path not replaced with ~:\n%s", text)
	}
	wantCalls := []string{
		"/bin/launchctl print gui/501/" + heal.LaunchAgentLabel,
		"/usr/bin/plutil -extract CFBundleShortVersionString raw " + f.plist,
		"/usr/libexec/PlistBuddy -c Print :ElectronAsarIntegrity:Resources/app.asar:hash " + f.plist,
		"/usr/bin/codesign --verify --deep --strict " + f.app,
		"/usr/bin/xattr -r " + f.app,
	}
	var gotCalls []string
	for _, c := range calls {
		gotCalls = append(gotCalls, strings.Join(c, " "))
	}
	if strings.Join(gotCalls, "\n") != strings.Join(wantCalls, "\n") {
		t.Fatalf("calls:\nGO:\n%v\nWANT:\n%v", gotCalls, wantCalls)
	}
}

func TestDoctorDegradedParity(t *testing.T) {
	repo := repoRoot(t)
	f := newDoctorFixture(t)
	replies := defaultReplies(f.hash)
	replies["PlistBuddy"] = map[string]any{"status": 0, "stdout": strings.Repeat("0", 64)}
	replies["codesign"] = map[string]any{"status": 1}
	replies["xattr"] = map[string]any{"status": 0, "stdout": "Claude.app: com.apple.quarantine\n"}
	replies["launchctl"] = map[string]any{"status": 113}
	writeDoctorFile(t, filepath.Join(f.root, "heal-agent", "VERSION"), []byte("old"))
	text, _ := assertDoctorParity(t, repo, f, true, replies, false)
	for _, want := range []string{
		"Integrity: MISMATCH",
		"codesign: FAIL (exit 1)",
		"Quarantine: present",
		"LaunchAgent: plist=no, loaded=no",
		"Heal agent: missing desktop-injector.js, wrapper-runtime.js, ccu-update.js, heal/check.js, heal/runner.js, heal/scheduler.js, heal/status.js",
		"VERSION: old | PATCH_VERSION: missing | Expected: " + asar.PatchVersion + " | Match: no",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
}

func TestDoctorUnavailableProbesAndDamagedArchiveParity(t *testing.T) {
	repo := repoRoot(t)
	f := newDoctorFixture(t)
	writeDoctorFile(t, f.asar, []byte("broken"))
	replies := map[string]any{
		"launchctl": nil, "plutil": nil, "PlistBuddy": nil, "codesign": nil, "xattr": nil,
	}
	text, _ := assertDoctorParity(t, repo, f, true, replies, false)
	for _, want := range []string{
		"Patch state: error",
		"Integrity: unknown",
		"loaded=unknown",
		"codesign: unavailable",
		"Quarantine: unknown",
		"Latest Claude crash report: none found",
		"(empty or unavailable)",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
}

func TestDoctorCrashLogAndRedactionParity(t *testing.T) {
	repo := repoRoot(t)
	f := newDoctorFixture(t)
	for _, item := range []struct {
		name string
		sec  int64
	}{
		{"Claude-older.ips", 10},
		{"Claude_latest.crash", 30},
		{"Other.ips", 40},
	} {
		file := filepath.Join(f.report, item.name)
		writeDoctorFile(t, file, []byte("private crash body"))
		ts := time.Unix(item.sec, 0)
		if err := os.Chtimes(file, ts, ts); err != nil {
			t.Fatal(err)
		}
	}
	var lines []string
	for i := 0; i < 55; i++ {
		lines = append(lines, fmt.Sprintf("record=%d %s Bearer secret https://example.org/token name@example.org Cookie: private Authorization: xyz", i, f.home))
	}
	writeDoctorFile(t, filepath.Join(f.root, "logs", "heal.log"), []byte(strings.Join(lines, "\n")))
	replies := defaultReplies(f.hash)
	text, calls := assertDoctorParity(t, repo, f, false, replies, false)
	for _, want := range []string{
		"Claude app: not found",
		"Latest Claude crash report: Claude_latest.crash",
		"Last logged heal exit: unknown",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
	for _, forbidden := range []string{"private crash body", "older", "Other.ips", "secret", "example.org", "record=4 ", f.home, "private", "xyz"} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("leaked %q in:\n%s", forbidden, text)
		}
	}
	if count := strings.Count(text, "record="); count != 50 {
		t.Fatalf("expected 50 log lines, got %d", count)
	}
	if len(calls) != 1 || strings.Join(calls[0], " ") != "/bin/launchctl print gui/501/"+heal.LaunchAgentLabel {
		t.Fatalf("expected only launchctl probe, got %v", calls)
	}
}

func TestDoctorUnsupportedPlatformsNoProbes(t *testing.T) {
	locateCalled := false
	runCalled := false
	opts := Options{
		Platform: "linux",
		Locate: func() *locate.Install {
			locateCalled = true
			return nil
		},
		Run: runnerFunc(func(string, []string, []string) platform.RunResult {
			runCalled = true
			return platform.RunResult{}
		}),
	}
	if got := Doctor(opts); got != unsupportedMessage {
		t.Fatalf("linux doctor = %q", got)
	}
	opts.Platform = "win32"
	wantWin := unsupportedMessage + "\nWarning: Windows support is untested on real hardware."
	if got := Doctor(opts); got != wantWin {
		t.Fatalf("win32 doctor = %q", got)
	}
	if locateCalled || runCalled {
		t.Fatalf("unsupported doctor ran probes: locate=%v run=%v", locateCalled, runCalled)
	}
	script := `
const { doctor } = require(process.argv[1] + '/desktop-injector.js');
const out = {
  linux: doctor({ platform: 'linux', homedir: '/tmp/h', run: () => { throw new Error('probe'); }, locate: () => { throw new Error('locate'); } }),
  win32: doctor({ platform: 'win32', homedir: '/tmp/h', run: () => { throw new Error('probe'); }, locate: () => { throw new Error('locate'); } }),
};
process.stdout.write(JSON.stringify(out));
`
	cmd := exec.Command("node", "-e", script, repoRoot(t))
	out, err := cmd.Output()
	if err != nil {
		t.Skipf("node oracle unavailable: %v", err)
	}
	var ref map[string]string
	if err := json.Unmarshal(out, &ref); err != nil {
		t.Fatal(err)
	}
	if ref["linux"] != unsupportedMessage {
		t.Fatalf("node linux mismatch: %q", ref["linux"])
	}
	if ref["win32"]+"" != unsupportedMessage {
		t.Fatalf("node win32 mismatch: %q", ref["win32"])
	}
}

type runnerFunc func(string, []string, []string) platform.RunResult

func (f runnerFunc) Run(command string, args []string, env []string) platform.RunResult {
	return f(command, args, env)
}

func TestDoctorMissingAsarDefaultLocateParity(t *testing.T) {
	repo := repoRoot(t)
	f := newDoctorFixture(t)
	if err := os.Remove(f.asar); err != nil {
		t.Fatal(err)
	}
	replies := defaultReplies(f.hash)
	text, _ := assertDoctorParity(t, repo, f, true, replies, true)
	for _, want := range []string{
		"Claude app: ~" + strings.TrimPrefix(f.app, f.home),
		"Patch state: missing",
		"Claude version: 19.1.2",
		"Integrity: unknown",
		"codesign: pass (exit 0)",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
}
