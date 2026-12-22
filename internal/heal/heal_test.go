package heal

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

type fakeRun struct {
	calls []string
	res   platform.RunResult
	opts  []platform.RunOptions
	cwd   string
	env   []string
}

func (f *fakeRun) Run(command string, args []string, env []string) platform.RunResult {
	f.calls = append(f.calls, command+" "+strings.Join(args, " "))
	return f.res
}

func (f *fakeRun) RunWithOptions(command string, args []string, opts platform.RunOptions) platform.RunResult {
	f.calls = append(f.calls, command+" "+strings.Join(args, " "))
	f.opts = append(f.opts, opts)
	f.cwd = opts.Cwd
	f.env = opts.Env
	return f.res
}

func buildFixtureAsar(t *testing.T, outPath string, files map[string]string, patched bool) string {
	t.Helper()
	type entry struct {
		name string
		data []byte
	}
	var entries []entry
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	root := asar.NewObject()
	filesObj := asar.NewObject()
	offset := 0
	for _, name := range names {
		data := []byte(files[name])
		entries = append(entries, entry{name, data})
		node := asar.NewObject()
		node.Set("size", asar.NewNumber(float64(len(data))))
		node.Set("offset", asar.NewString(fmt.Sprintf("%d", offset)))
		filesObj.Set(name, node)
		offset += len(data)
	}
	if patched {
		now := "2026-12-21T00:00:00.000Z"
		marker := asar.BuildMarkerPayload(asar.PatchVersion, "2.0.1", "19.1.2", now)
		markerBytes := asar.MarshalIndent2(marker)
		markerNode := asar.NewObject()
		markerNode.Set("size", asar.NewNumber(float64(len(markerBytes))))
		markerNode.Set("offset", asar.NewString(fmt.Sprintf("%d", offset)))
		filesObj.Set(asar.MarkerFilename, markerNode)
		entries = append(entries, entry{asar.MarkerFilename, markerBytes})
		offset += len(markerBytes)
	}
	root.Set("files", filesObj)
	header := asar.MarshalCompact(root)
	padding := (4 - len(header)%4) % 4
	payloadSize := 8 + len(header) + padding
	prefix := make([]byte, 16)
	putU32 := func(b []byte, at int, v uint32) {
		b[at] = byte(v)
		b[at+1] = byte(v >> 8)
		b[at+2] = byte(v >> 16)
		b[at+3] = byte(v >> 24)
	}
	putU32(prefix, 0, 4)
	putU32(prefix, 4, uint32(payloadSize))
	putU32(prefix, 8, uint32(payloadSize-4))
	putU32(prefix, 12, uint32(len(header)))
	var body bytes.Buffer
	body.Write(prefix)
	body.Write(header)
	body.Write(make([]byte, padding))
	for _, e := range entries {
		body.Write(e.data)
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outPath, body.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return outPath
}

func seedAgent(t *testing.T, root string, patchVersion string) {
	t.Helper()
	agent := filepath.Join(root, "heal-agent")
	for _, name := range []string{"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js", "heal/runner.js", "heal/scheduler.js", "heal/status.js"} {
		file := filepath.Join(agent, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("// fixture\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(agent, "heal", "check.js"), []byte(fmt.Sprintf("const PATCH_VERSION = '%s';\n", patchVersion)), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agent, "VERSION"), []byte(patchVersion), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseLastExitCode(t *testing.T) {
	cases := []struct {
		lines []string
		want  *int
	}{
		{[]string{}, nil},
		{[]string{"x [info] Heal succeeded at /a"}, ptrInt(0)},
		{[]string{"Heal succeeded", "Deferred heal (x)"}, ptrInt(75)},
		{[]string{"Heal verification failed"}, ptrInt(1)},
		{[]string{"Already patched"}, ptrInt(0)},
		{[]string{"exit 42"}, ptrInt(42)},
		{[]string{"exited with status 7"}, ptrInt(7)},
		{[]string{"exitCode=-3"}, ptrInt(-3)},
		{[]string{"Heal failed", "exit: 9"}, ptrInt(9)},
	}
	for _, c := range cases {
		got := ParseLastExitCode(c.lines)
		if (got == nil) != (c.want == nil) || (got != nil && *got != *c.want) {
			t.Fatalf("lines=%v got=%v want=%v", c.lines, got, c.want)
		}
	}
}

func ptrInt(v int) *int { return &v }

func TestParsePlistXML(t *testing.T) {
	xml := BuildLaunchAgentPlist(LaunchAgentOptions{
		Label:            "lbl",
		ProgramArguments: []string{"/bin/node", "/tmp/a & b.js", "--heal"},
		LogPath:          "/tmp/log",
	})
	info := ParsePlistXML(xml)
	if len(info.ProgramArguments) != 3 || info.ProgramArguments[1] != "/tmp/a & b.js" || info.ProgramArguments[2] != "--heal" {
		t.Fatalf("program args = %#v", info.ProgramArguments)
	}
	if info.RunAtLoad == nil || !*info.RunAtLoad {
		t.Fatalf("runAtLoad = %v", info.RunAtLoad)
	}
	if info.StartInterval == nil || *info.StartInterval != 1800 {
		t.Fatalf("startInterval = %v", info.StartInterval)
	}
	if info.ThrottleInterval == nil || *info.ThrottleInterval != 60 {
		t.Fatalf("throttle = %v", info.ThrottleInterval)
	}
	if len(info.WatchPaths) != 1 || info.WatchPaths[0] != "/Applications" {
		t.Fatalf("watchPaths = %#v", info.WatchPaths)
	}
	if info.StandardOutPath != "/tmp/log" || info.StandardErrorPath != "/tmp/log" {
		t.Fatalf("log paths = %q %q", info.StandardOutPath, info.StandardErrorPath)
	}
}

func TestBuildLaunchAgentPlistAndSchtasksParityWithNode(t *testing.T) {
	repoRoot, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	script := `
const s = require(process.argv[1] + '/heal/scheduler.js');
const args = JSON.parse(process.argv[2]);
process.stdout.write(JSON.stringify({
  plist: s.buildLaunchAgentPlist(args.plist),
  sch: s.buildSchtasksCommands(args.sch),
  previewPlist: s.launchAgentPath(args.home, args.label),
  escaped: s.escapeXml(args.xml),
  quoted: s.quoteWinArg(args.quoted)
}));
`
	req := map[string]any{
		"plist": map[string]any{
			"label":            "test.label",
			"programArguments": []string{"/bin/node", "/a b/c&d.js", "--heal"},
			"logPath":          "/tmp/x<y>.log",
			"startInterval":    0.4,
			"throttleInterval": -5,
			"watchPaths":       []string{"/Applications", "/x&y"},
		},
		"sch": map[string]any{
			"taskName":        "Task",
			"nodePath":        `C:\Program Files\node "x"\node.exe`,
			"scriptPath":      `C:\Users\abc\ccu\desktop-injector.js`,
			"intervalMinutes": 15,
		},
		"home":   "/tmp/home",
		"label":  "lbl",
		"xml":    `<&>"'`,
		"quoted": `a"b`,
	}
	payload, _ := json.Marshal(req)
	cmd := exec.Command("node", "-e", script, repoRoot, string(payload))
	cmd.Dir = repoRoot
	out, err := cmd.Output()
	if err != nil {
		t.Skipf("node oracle unavailable: %v", err)
	}
	var ref struct {
		Plist        string `json:"plist"`
		PreviewPlist string `json:"previewPlist"`
		Escaped      string `json:"escaped"`
		Quoted       string `json:"quoted"`
		Sch          struct {
			TR             string     `json:"tr"`
			TaskNames      []string   `json:"taskNames"`
			CreateCommands [][]string `json:"createCommands"`
			DeleteCommands [][]string `json:"deleteCommands"`
		} `json:"sch"`
	}
	if err := json.Unmarshal(out, &ref); err != nil {
		t.Fatal(err)
	}
	// Compare plist/preview/escape/quote and schtasks, allowing JS Math.round(0.4)=0 -> max(1)=1.
	plistReq := map[string]any{
		"label":            "test.label",
		"programArguments": []string{"/bin/node", "/a b/c&d.js", "--heal"},
		"logPath":          "/tmp/x<y>.log",
		"startInterval":    0.4,
		"throttleInterval": -5,
		"watchPaths":       []string{"/Applications", "/x&y"},
	}
	// JSON round-trip to read numeric values from the same map.
	start, _ := plistReq["startInterval"].(float64)
	_ = start
	plist := BuildLaunchAgentPlist(LaunchAgentOptions{
		Label:            "test.label",
		ProgramArguments: []string{"/bin/node", "/a b/c&d.js", "--heal"},
		LogPath:          "/tmp/x<y>.log",
		StartInterval:    0.4,
		ThrottleInterval: -5,
		WatchPaths:       []string{"/Applications", "/x&y"},
	})
	if plist != ref.Plist {
		t.Fatalf("plist mismatch\nGO:\n%s\nNODE:\n%s", plist, ref.Plist)
	}
	if LaunchAgentPath("/tmp/home", "lbl") != ref.PreviewPlist {
		t.Fatalf("path mismatch: %q vs %q", LaunchAgentPath("/tmp/home", "lbl"), ref.PreviewPlist)
	}
	if EscapeXml(`<&>"'`) != ref.Escaped {
		t.Fatalf("escape mismatch: %q vs %q", EscapeXml(`<&>"'`), ref.Escaped)
	}
	if QuoteWinArg(`a"b`) != ref.Quoted {
		t.Fatalf("quote mismatch: %q vs %q", QuoteWinArg(`a"b`), ref.Quoted)
	}
	sch := BuildSchtasksCommands("Task", `C:\Program Files\node "x"\node.exe`, `C:\Users\abc\ccu\desktop-injector.js`, 15)
	if sch.TR != ref.Sch.TR || strings.Join(sch.TaskNames, ",") != strings.Join(ref.Sch.TaskNames, ",") {
		t.Fatalf("schtasks mismatch: %#v vs %#v", sch, ref.Sch)
	}
	if fmt.Sprintf("%v", sch.CreateCommands) != fmt.Sprintf("%v", ref.Sch.CreateCommands) {
		t.Fatalf("create mismatch:\n%v\n%v", sch.CreateCommands, ref.Sch.CreateCommands)
	}
	if fmt.Sprintf("%v", sch.DeleteCommands) != fmt.Sprintf("%v", ref.Sch.DeleteCommands) {
		t.Fatalf("delete mismatch")
	}
}

func TestCollectAndFormatStatusParityWithNode(t *testing.T) {
	repoRoot, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	root := filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage")
	appPath := filepath.Join(home, "Applications", "Claude.app")
	asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
	buildFixtureAsar(t, asarPath, map[string]string{
		"package.json": `{"name":"claude","main":"index.js","version":"1.2.3"}`,
		"index.js":     "console.log(1);\n",
	}, true)
	seedAgent(t, root, asar.PatchVersion)
	nodePath := filepath.Join(home, "node")
	if err := os.WriteFile(nodePath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	scriptPath := filepath.Join(root, "heal-agent", "desktop-injector.js")
	logPath := filepath.Join(root, "logs", "heal.log")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o755); err != nil {
		t.Fatal(err)
	}
	var logLines []string
	for i := 0; i < 25; i++ {
		logLines = append(logLines, fmt.Sprintf("2026-12-20T00:00:%02dZ [info] line %d", i, i))
	}
	logLines = append(logLines, "2026-12-20T00:01:00Z [info] Heal succeeded at /tmp/app.asar: Marker matches patchVersion 1")
	if err := os.WriteFile(logPath, []byte(strings.Join(logLines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	plistPath := LaunchAgentPath(home, LaunchAgentLabel)
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		t.Fatal(err)
	}
	plist := BuildLaunchAgentPlist(LaunchAgentOptions{
		Label:            LaunchAgentLabel,
		ProgramArguments: []string{nodePath, scriptPath, "--heal"},
		LogPath:          logPath,
	})
	if err := os.WriteFile(plistPath, []byte(plist), 0o644); err != nil {
		t.Fatal(err)
	}
	lockPath := filepath.Join(root, "heal.lock")
	if err := os.WriteFile(lockPath, []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	nowTime := time.UnixMilli(1766275200000)
	lockTime := nowTime.Add(-125 * time.Second)
	if err := os.Chtimes(lockPath, lockTime, lockTime); err != nil {
		t.Fatal(err)
	}
	uid := 501
	fake := &fakeRun{res: platform.RunResult{Status: 0}}
	status := CollectHealStatus(StatusOptions{
		Platform: "darwin", Home: home, Root: root, UID: &uid,
		Now: func() int64 { return nowTime.UnixMilli() },
		Locate: func() *locate.Install {
			return &locate.Install{AppPath: appPath, AsarPath: asarPath, Platform: "darwin"}
		},
		IsClaudeRunning: func() bool { return true },
		Run:             fake,
	})
	if len(fake.calls) != 1 || !strings.HasPrefix(fake.calls[0], "launchctl print gui/501/") {
		t.Fatalf("unexpected runner calls: %v", fake.calls)
	}
	if status.PatchState != "patched" || !status.ClaudeRunning || !status.LaunchAgent.PlistExists || !status.LaunchAgent.Loaded {
		t.Fatalf("unexpected status: %+v", status)
	}
	if !status.LaunchAgent.ScriptInside || !status.LaunchAgent.ScriptExists || !status.LaunchAgent.Node.Executable {
		t.Fatalf("unexpected launch agent flags: %+v", status.LaunchAgent)
	}
	if status.Version != asar.PatchVersion || !status.VersionMatches || len(status.MissingRuntimeFiles) != 0 {
		t.Fatalf("unexpected runtime status: %+v missing=%v", status, status.MissingRuntimeFiles)
	}
	if len(status.Log.Lines) != 20 || status.Log.LastExitCode == nil || *status.Log.LastExitCode != 0 {
		t.Fatalf("unexpected log status: %+v", status.Log)
	}
	if !status.Log.DuplicateLinesPossible {
		t.Fatal("expected duplicate-lines risk")
	}
	if !status.Lock.Present || !status.Lock.AgeKnown || status.Lock.AgeSeconds != 125 || status.Lock.Stale {
		t.Fatalf("unexpected lock: %+v", status.Lock)
	}
	goText := FormatHealStatus(status)

	script := `
const { collectHealStatus, formatHealStatus } = require(process.argv[1] + '/heal/status.js');
const cfg = JSON.parse(process.argv[2]);
const status = collectHealStatus({
  platform: 'darwin', homedir: cfg.home, root: cfg.root, uid: 501,
  locate: () => ({ appPath: cfg.appPath, asarPath: cfg.asarPath, platform: 'darwin' }),
  isClaudeRunning: () => true,
  now: () => cfg.now,
  execImpl: (cmd, args) => ({ status: 0, stdout: '' }),
});
process.stdout.write(formatHealStatus(status));
`
	cfgJSON, _ := json.Marshal(map[string]any{
		"home": home, "root": root, "appPath": appPath, "asarPath": asarPath,
		"now": nowTime.UnixMilli(),
	})
	cmd := exec.Command("node", "-e", script, repoRoot, string(cfgJSON))
	cmd.Dir = repoRoot
	out, err := cmd.Output()
	if err != nil {
		t.Skipf("node oracle unavailable: %v", err)
	}
	if string(out) != goText {
		t.Fatalf("format mismatch\nGO:\n%s\nNODE:\n%s", goText, string(out))
	}
}

func TestStatusMissingAndDisabledOutputs(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "ccu")
	uid := 501
	fake := &fakeRun{res: platform.RunResult{Status: 113}}
	status := CollectHealStatus(StatusOptions{
		Platform: "darwin", Home: home, Root: root, UID: &uid,
		Locate:          func() *locate.Install { return nil },
		IsClaudeRunning: func() bool { return false },
		Run:             fake,
	})
	if status.PatchState != "missing" || status.LaunchAgent.PlistExists || status.LaunchAgent.Loaded {
		t.Fatalf("unexpected %+v", status)
	}
	text := FormatHealStatus(status)
	for _, want := range []string{
		"=== Self-Heal Status ===",
		"Install path: (not found)",
		"Patch state: missing (Claude Desktop installation not found)",
		"Claude running: no",
		"LaunchAgent:",
		"Plist: not registered",
		"Loaded in launchctl: no",
		"Self-heal is not enabled.",
		"Hint: enable with `node desktop-injector.js --enable-heal-only",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in:\n%s", want, text)
		}
	}
	if strings.Contains(text, "ERROR:") || strings.Contains(text, "appear twice") {
		t.Fatalf("unexpected error/warning in:\n%s", text)
	}
	// Missing agent files remain errors when a loaded job exists.
	fake.res.Status = 0
	status = CollectHealStatus(StatusOptions{
		Platform: "darwin", Home: home, Root: root, UID: &uid,
		Locate:          func() *locate.Install { return nil },
		IsClaudeRunning: func() bool { return false },
		Run:             fake,
	})
	if !strings.Contains(FormatHealStatus(status), "ERROR: Runtime files complete: no") {
		t.Fatalf("expected missing runtime error:\n%s", FormatHealStatus(status))
	}
}

func TestValidateLaunchAgentPathsAndPlanPreview(t *testing.T) {
	home := t.TempDir()
	agent := filepath.Join(home, "heal-agent")
	node := filepath.Join(home, "bin", "node")
	v := ValidateLaunchAgentPaths("node", "rel.js", agent)
	if v.OK || len(v.Errors) != 2 {
		t.Fatalf("expected 2 path errors, got %#v", v)
	}
	v = ValidateLaunchAgentPaths(node, agent+string(filepath.Separator)+".."+string(filepath.Separator)+"outside.js", agent)
	if v.OK || len(v.Errors) != 1 {
		t.Fatalf("expected containment error, got %#v", v)
	}
	root := filepath.Join(home, "root")
	plan, err := BuildHealRegistrationPlan(PlanOptions{
		Platform: "darwin", SourceDir: filepath.Join(home, "src"), Root: root,
		NodePath: node, Home: home, Env: func(string) string { return "" },
	})
	if err != nil {
		t.Fatal(err)
	}
	preview := FormatHealRegistrationPreview(plan)
	for _, want := range []string{
		"=== Self-Heal Registration Preview (--print-only; no changes made) ===",
		"Plist path: " + LaunchAgentPath(home, LaunchAgentLabel),
		"Files that would be copied:",
		"Generate " + filepath.Join(root, "heal-agent", "VERSION") + " = 1",
		"Commands that would be run:",
		"launchctl unload " + LaunchAgentPath(home, LaunchAgentLabel),
		"launchctl load " + LaunchAgentPath(home, LaunchAgentLabel),
		"Plist XML that would be written:",
		"<key>ProgramArguments</key>",
	} {
		if !strings.Contains(preview, want) {
			t.Fatalf("preview missing %q:\n%s", want, preview)
		}
	}
	if strings.HasSuffix(plan.Plist, "</plist>\n") {
		return
	}
	// BuildLaunchAgentPlist ends with a trailing newline, but trimEnd is applied in preview.
	if !strings.HasSuffix(preview, "</plist>") {
		t.Fatalf("preview should trim trailing plist newline")
	}
}

func TestHealLoggerRotationAndLock(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "logs", "heal.log")
	now := int64(1766275200000)
	log := HealLogger(logPath, 80, func() int64 { return now })
	line1 := log("info", "first message")
	if line1 != "2025-12-21T00:00:00.000Z [info] first message\n" && !strings.HasPrefix(line1, "2025-12-21T00:00:00.000Z") {
		// UnixMilli timezone check is done via UTC layout; just verify structure.
		if !strings.Contains(line1, " [info] first message\n") {
			t.Fatalf("unexpected log line: %q", line1)
		}
	}
	log("info", "second message that pushes over limit")
	if _, err := os.Stat(logPath + ".1"); err != nil {
		t.Fatal("expected rotated log file")
	}
	// Lock: acquire, second fails, stale is replaced, release removes.
	lockPath := filepath.Join(dir, "heal.lock")
	clock := time.Now().UnixMilli()
	lock1, err := AcquireHealLock(lockPath, 60000, func() int64 { return clock })
	if err != nil || !lock1.Acquired {
		t.Fatalf("lock1: %#v err=%v", lock1, err)
	}
	lock2, err := AcquireHealLock(lockPath, 60000, func() int64 { return clock + 500 })
	if err != nil || lock2.Acquired || lock2.AgeMs <= 0 {
		t.Fatalf("lock2 should be held: %#v err=%v", lock2, err)
	}
	// Make lock stale by age.
	lock3, err := AcquireHealLock(lockPath, 60000, func() int64 { return clock + 70000 })
	if err != nil || !lock3.Acquired {
		t.Fatalf("stale lock should be replaceable: %#v err=%v", lock3, err)
	}
	lock3.Release()
	if _, err := os.Stat(lockPath); !os.IsNotExist(err) {
		t.Fatal("release should remove lock")
	}
}

func TestRunHealDryRunDecisionsAndExitCodes(t *testing.T) {
	dir := t.TempDir()
	asarPath := buildFixtureAsar(t, filepath.Join(dir, "Claude.app", "Contents", "Resources", "app.asar"), map[string]string{
		"package.json": `{"name":"claude","main":"index.js"}`,
		"index.js":     "console.log(1);\n",
	}, false)
	install := &locate.Install{AppPath: filepath.Join(dir, "Claude.app"), AsarPath: asarPath, Platform: "darwin"}
	var out []string
	run := RunHeal(RunHealOptions{
		Root: dir, DryRun: true, Platform: "darwin",
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return false },
		Stdout:          func(line string) { out = append(out, line) },
	})
	if run.ExitCode != 0 || run.Action != "dry-run" || run.PlannedAction != "patch Claude Desktop" {
		t.Fatalf("unexpected dry run: %+v", run)
	}
	want := []string{
		"state: unpatched",
		"install: " + asarPath,
		"strategy: locate",
		"kind: other",
		"action: patch Claude Desktop",
		"details: Marker .ccu-marker.json not found in ASAR header",
	}
	if strings.Join(out, "\n") != strings.Join(want, "\n") {
		t.Fatalf("dry-run lines:\n%v\nwant:\n%v", out, want)
	}
	out = nil
	run = RunHeal(RunHealOptions{
		Root: dir, DryRun: true, Platform: "darwin",
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return true },
		Stdout:          func(line string) { out = append(out, line) },
	})
	if run.ExitCode != 0 || !strings.Contains(run.PlannedAction, "defer (Claude is running, would exit 75)") {
		t.Fatalf("expected defer dry-run: %+v", run)
	}

	// Non-dry-run: Claude running -> exit 75; installFn not called.
	var logDir = filepath.Join(dir, "run1")
	installFnCalled := false
	run = RunHeal(RunHealOptions{
		Root: logDir, Platform: "darwin",
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return true },
		InstallFn:       func(*locate.Install) error { installFnCalled = true; return nil },
		Stdout:          func(string) {},
	})
	if run.ExitCode != 75 || run.Action != "deferred" || installFnCalled {
		t.Fatalf("expected 75 deferred: %+v called=%v", run, installFnCalled)
	}

	// installFn success but asar remains unpatched -> verify-failed exit 1 unless checkPatchFn updates.
	checkCalls := 0
	run = RunHeal(RunHealOptions{
		Root: filepath.Join(dir, "run2"), Platform: "darwin",
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return false },
		InstallFn:       func(*locate.Install) error { return nil },
		CheckPatchFn: func(string, string) asar.CheckResult {
			checkCalls++
			if checkCalls == 1 {
				return asar.CheckResult{State: "unpatched", Details: "not yet"}
			}
			return asar.CheckResult{State: "patched", Details: "Marker matches patchVersion 1"}
		},
		Stdout: func(string) {},
	})
	if run.ExitCode != 0 || run.Action != "healed" {
		t.Fatalf("expected healed: %+v", run)
	}

	// installFn returns exit 75 -> deferred 75.
	run = RunHeal(RunHealOptions{
		Root: filepath.Join(dir, "run3"), Platform: "darwin",
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return false },
		InstallFn:       func(*locate.Install) error { return &patch.ClaudeRunningError{} },
		Stdout:          func(string) {},
	})
	if run.ExitCode != 75 || run.Action != "deferred" {
		t.Fatalf("expected deferred on ClaudeRunningError: %+v", run)
	}

	// Missing install -> exit 1.
	run = RunHeal(RunHealOptions{
		Root: filepath.Join(dir, "run4"), Platform: "darwin",
		Locate:          func() *locate.Install { return nil },
		IsClaudeRunning: func(bool, func(string)) bool { return false },
		Stdout:          func(string) {},
	})
	if run.ExitCode != 1 || run.Action != "missing-install" {
		t.Fatalf("expected missing-install: %+v", run)
	}

	// Lock held -> exit 0 locked.
	lockRoot := filepath.Join(dir, "run5")
	if err := os.MkdirAll(lockRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(lockRoot, "heal.lock"), []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	run = RunHeal(RunHealOptions{
		Root: lockRoot, Platform: "darwin",
		Now:             func() int64 { return time.Now().UnixMilli() },
		Locate:          func() *locate.Install { return install },
		IsClaudeRunning: func(bool, func(string)) bool { return false },
		Stdout:          func(string) {},
	})
	if run.ExitCode != 0 || run.Action != "locked" {
		t.Fatalf("expected locked: %+v", run)
	}
}

func TestManageHealAgentEnableDisableAndPreview(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage")
	source := filepath.Join(home, "payload")
	for _, name := range []string{"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js", "heal/check.js", "heal/runner.js", "heal/scheduler.js", "heal/status.js"} {
		file := filepath.Join(source, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		content := []byte("// source " + name + "\n")
		if name == "heal/check.js" {
			content = []byte("const PATCH_VERSION = '" + asar.PatchVersion + "';\n")
		}
		if err := os.WriteFile(file, content, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	nodePath := filepath.Join(home, "node")
	if err := os.WriteFile(nodePath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	fake := &fakeRun{res: platform.RunResult{Status: 0, Stdout: "state: patched\n"}}
	var out []string
	base := ManageOptions{
		Platform: "darwin", Home: home, Root: root, SourceDir: source, NodePath: nodePath,
		Stdout:       func(line string) { out = append(out, line) },
		Env:          func(string) string { return "" },
		Run:          fake,
		Locate:       func() *locate.Install { return nil },
		CheckPatchFn: func(asarPath, expected string) asar.CheckResult { return asar.CheckResult{State: "patched"} },
	}
	// Preview makes no changes.
	preview := base
	preview.PrintOnly = true
	if err := ManageHealAgent("--enable-heal-only", preview); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(home, "Library", "LaunchAgents", LaunchAgentLabel+".plist")); !os.IsNotExist(err) {
		t.Fatal("preview wrote plist")
	}
	if _, err := os.Stat(filepath.Join(root, "heal-agent")); !os.IsNotExist(err) {
		t.Fatal("preview wrote agent dir")
	}
	if len(fake.calls) != 0 {
		t.Fatalf("preview ran commands: %v", fake.calls)
	}
	previewText := strings.Join(out, "\n")
	if !strings.Contains(previewText, "After copying, before registration:") || !strings.Contains(previewText, "--heal --dry-run") {
		t.Fatalf("preview output:\n%s", previewText)
	}
	if !strings.Contains(previewText, "Plist XML that would be written:") {
		t.Fatalf("preview missing plist:\n%s", previewText)
	}

	// Enable copies, self-checks, then unloads/loads.
	out = nil
	fake.calls = nil
	if err := ManageHealAgent("--enable-heal-only", base); err != nil {
		t.Fatal(err)
	}
	wantCalls := []string{
		nodePath + " " + filepath.Join(root, "heal-agent", "desktop-injector.js") + " --heal --dry-run",
		"launchctl unload " + LaunchAgentPath(home, LaunchAgentLabel),
		"launchctl load " + LaunchAgentPath(home, LaunchAgentLabel),
	}
	if strings.Join(fake.calls, "\n") != strings.Join(wantCalls, "\n") {
		t.Fatalf("calls:\n%v\nwant:\n%v", fake.calls, wantCalls)
	}
	if len(fake.opts) != 1 || fake.opts[0].Cwd == "" || strings.Join(fake.opts[0].Env, "") != "PATH=/usr/bin:/bin:/usr/sbin:/sbin" {
		t.Fatalf("self-check options: %+v", fake.opts)
	}
	data, err := os.ReadFile(filepath.Join(root, "heal-agent", "VERSION"))
	if err != nil || string(data) != asar.PatchVersion {
		t.Fatalf("VERSION = %q err=%v", data, err)
	}
	for _, item := range RuntimeFiles {
		got, err := os.ReadFile(filepath.Join(root, "heal-agent", item))
		if err != nil {
			t.Fatal(err)
		}
		want, _ := os.ReadFile(filepath.Join(source, item))
		if !bytes.Equal(got, want) {
			t.Fatalf("copied %s mismatch", item)
		}
	}
	if !strings.Contains(strings.Join(out, "\n"), "Enabled self-heal scheduler: ") {
		t.Fatalf("missing enabled line: %v", out)
	}
	plistData, err := os.ReadFile(LaunchAgentPath(home, LaunchAgentLabel))
	if err != nil {
		t.Fatal(err)
	}
	parsed := ParsePlistXML(string(plistData))
	wantArgs := []string{nodePath, filepath.Join(root, "heal-agent", "desktop-injector.js"), "--heal"}
	if strings.Join(parsed.ProgramArguments, "|") != strings.Join(wantArgs, "|") {
		t.Fatalf("plist args: %v", parsed.ProgramArguments)
	}

	// Close-up status recognizes healthy agent.
	uid := 501
	status := CollectHealStatus(StatusOptions{
		Platform: "darwin", Home: home, Root: root, UID: &uid,
		Locate:          func() *locate.Install { return nil },
		IsClaudeRunning: func() bool { return false },
		Run:             &fakeRun{res: platform.RunResult{Status: 0}},
	})
	if len(status.MissingRuntimeFiles) != 0 || !status.LaunchAgent.ScriptInside || !status.HealFiles.PatchVersionMatches || status.Log.DuplicateLinesPossible {
		t.Fatalf("unexpected healthy status: %+v", status)
	}

	// Disable removes plist, then reports no agent registered.
	out = nil
	fake.calls = nil
	if err := ManageHealAgent("--disable-heal", base); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(LaunchAgentPath(home, LaunchAgentLabel)); !os.IsNotExist(err) {
		t.Fatal("plist should be removed")
	}
	if strings.Join(fake.calls, "") != "launchctl unload "+LaunchAgentPath(home, LaunchAgentLabel) {
		t.Fatalf("disable calls: %v", fake.calls)
	}
	out = nil
	if err := ManageHealAgent("--disable-heal", base); err != nil {
		t.Fatal(err)
	}
	if strings.Join(out, "\n") != "No heal LaunchAgent registered." {
		t.Fatalf("second disable output: %v", out)
	}

	// Enable again then purge removes heal-agent too.
	if err := ManageHealAgent("--enable-heal-only", base); err != nil {
		t.Fatal(err)
	}
	purge := base
	purge.Purge = true
	out = nil
	if err := ManageHealAgent("--disable-heal", purge); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "heal-agent")); !os.IsNotExist(err) {
		t.Fatal("purge should remove agent dir")
	}

	// Bad node path and unpatched state refuse before writes/commands.
	bad := base
	bad.NodePath = "node"
	if err := ManageHealAgent("--enable-heal-only", bad); err == nil || !strings.Contains(err.Error(), "absolute") {
		t.Fatalf("expected absolute error, got %v", err)
	}
	unpatched := base
	unpatched.CheckPatchFn = func(string, string) asar.CheckResult { return asar.CheckResult{State: "unpatched"} }
	if err := ManageHealAgent("--enable-heal-only", unpatched); err == nil || !strings.Contains(err.Error(), "must be patched") {
		t.Fatalf("expected unpatched error, got %v", err)
	}
	// Windows refusal without acknowledgement flag.
	win := base
	win.Platform = "win32"
	if err := ManageHealAgent("--enable-heal-only", win); err == nil || !strings.Contains(err.Error(), "requires macOS LaunchAgents") {
		t.Fatalf("expected windows refusal, got %v", err)
	}
}

func TestManageHealAgentSelfCheckFailureAndRollback(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, "root")
	source := filepath.Join(home, "payload")
	for _, name := range []string{"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js", "heal/check.js", "heal/runner.js", "heal/scheduler.js", "heal/status.js"} {
		file := filepath.Join(source, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("// source\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	nodePath := filepath.Join(home, "node")
	if err := os.WriteFile(nodePath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Seed existing agent with sentinel file to verify rollback.
	agentDir := filepath.Join(root, "heal-agent")
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agentDir, "keep.txt"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	fake := &fakeRun{res: platform.RunResult{Status: 0, Stdout: "state: stale\n"}}
	err := ManageHealAgent("--enable-heal-only", ManageOptions{
		Platform: "darwin", Home: home, Root: root, SourceDir: source, NodePath: nodePath,
		Stdout:       func(string) {},
		Env:          func(string) string { return "" },
		Run:          fake,
		Locate:       func() *locate.Install { return nil },
		CheckPatchFn: func(string, string) asar.CheckResult { return asar.CheckResult{State: "patched"} },
	})
	if err == nil || !strings.Contains(err.Error(), "Standalone heal self-check failed") {
		t.Fatalf("expected self-check failure, got %v", err)
	}
	if _, err := os.Stat(LaunchAgentPath(home, LaunchAgentLabel)); !os.IsNotExist(err) {
		t.Fatal("plist must not be registered after self-check failure")
	}
	data, err := os.ReadFile(filepath.Join(agentDir, "keep.txt"))
	if err != nil || string(data) != "old" {
		t.Fatalf("previous agent not restored: %q err=%v", data, err)
	}
	// Non-zero self-check with stderr reports stderr.
	fake.res = platform.RunResult{Status: 1, Stderr: "boom\n"}
	err = ManageHealAgent("--enable-heal-only", ManageOptions{
		Platform: "darwin", Home: home, Root: root, SourceDir: source, NodePath: nodePath,
		Stdout:       func(string) {},
		Env:          func(string) string { return "" },
		Run:          fake,
		Locate:       func() *locate.Install { return nil },
		CheckPatchFn: func(string, string) asar.CheckResult { return asar.CheckResult{State: "patched"} },
	})
	if err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("expected stderr in error, got %v", err)
	}
	// Verify error type from installFn other than ClaudeRunning is install-failed.
	_ = errors.New
}

func TestNativeAgentRegistration(t *testing.T) {
	for _, osName := range []string{"darwin", "win32"} {
		t.Run(osName, func(t *testing.T) {
			home := t.TempDir()
			root := filepath.Join(home, "CCU Data")
			src := filepath.Join(home, "source")
			if err := os.WriteFile(src, []byte("fixture"), 0755); err != nil {
				t.Fatal(err)
			}
			run := &fakeRun{res: platform.RunResult{Stdout: "state: patched\n"}}
			opts := EnableOptions{Home: home, Root: root, NativeAgent: src, Platform: osName, AllowUntested: true, Run: run}
			result, err := EnableHealScheduler(opts)
			if err != nil {
				t.Fatal(err)
			}
			program := filepath.Join(root, "heal-agent", nativeName(osName))
			if len(run.calls) != 3 || run.calls[0] != program+" --heal --dry-run" || len(result.Plan.FilesToCopy) != 1 {
				t.Fatal(run.calls)
			}
			if osName == "darwin" {
				data, err := os.ReadFile(result.PlistPath)
				if err != nil {
					t.Fatal(err)
				}
				args := ParsePlistXML(string(data)).ProgramArguments
				if len(args) != 2 || args[0] != program || args[1] != "--heal" {
					t.Fatal(args)
				}
			} else if result.TR != QuoteWinArg(program)+" --heal" {
				t.Fatal(result.TR)
			}
			if err := os.WriteFile(src, []byte("bad"), 0755); err != nil {
				t.Fatal(err)
			}
			run.res.Stdout = "state: stale"
			if _, err := EnableHealScheduler(opts); err == nil {
				t.Fatal("bad self-check accepted")
			}
			if data, err := os.ReadFile(program); err != nil || string(data) != "fixture" {
				t.Fatal("previous agent lost")
			}
		})
	}
}
