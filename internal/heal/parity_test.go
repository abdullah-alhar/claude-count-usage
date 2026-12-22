package heal

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

func repoRootForTest(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func runNodeJSON(t *testing.T, repoRoot, script string, payload any) []byte {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", "-e", script, repoRoot, string(raw))
	cmd.Dir = repoRoot
	out, err := cmd.Output()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			t.Fatalf("node oracle failed: %v\n%s", err, string(exitErr.Stderr))
		}
		t.Skipf("node oracle unavailable: %v", err)
	}
	return out
}

func copyFixtureFile(t *testing.T, src, dst string) {
	t.Helper()
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestRunHealParityWithNode(t *testing.T) {
	repoRoot := repoRootForTest(t)
	fixtures := t.TempDir()
	unpatchedSrc := buildFixtureAsar(t, filepath.Join(fixtures, "unpatched.asar"), map[string]string{
		"package.json": `{"name":"claude","main":"index.js"}`,
		"index.js":     "console.log(1);\n",
	}, false)
	patchedSrc := buildFixtureAsar(t, filepath.Join(fixtures, "patched.asar"), map[string]string{
		"package.json": `{"name":"claude","main":"index.js"}`,
		"index.js":     "console.log(1);\n",
	}, true)
	now := int64(1766275200000)
	script := `
const fs = require('fs');
const { runHeal } = require(process.argv[1] + '/heal/runner.js');
const cfg = JSON.parse(process.argv[2]);
(async () => {
  const lines = [];
  const install = { appPath: cfg.root, asarPath: cfg.asarPath, platform: 'darwin' };
  const result = await runHeal({
    root: cfg.root,
    dryRun: cfg.dryRun,
    platform: 'darwin',
    locate: () => (cfg.present ? install : null),
    isClaudeRunning: () => cfg.running,
    installFn: async () => {
      if (cfg.installMode === 'copy') fs.copyFileSync(cfg.patchedPath, cfg.asarPath);
      else if (cfg.installMode === 'defer') { const e = new Error('Claude is running'); e.exitCode = 75; throw e; }
      else if (cfg.installMode === 'noop') return;
      else throw new Error('installFn not provided');
    },
    now: () => cfg.now,
    stdout: (line) => lines.push(line),
  });
  let log = '';
  try { log = fs.readFileSync(cfg.root + '/logs/heal.log', 'utf8'); } catch {}
  process.stdout.write(JSON.stringify({
    exitCode: result.exitCode, action: result.action, state: result.state, lines, log,
  }));
})().catch((err) => { console.error(err); process.exit(1); });
`
	cases := []struct {
		name        string
		dryRun      bool
		patched     bool
		present     bool
		running     bool
		installMode string
	}{
		{name: "dry-run-patched", dryRun: true, patched: true, present: true},
		{name: "dry-run-unpatched", dryRun: true, present: true},
		{name: "dry-run-running", dryRun: true, present: true, running: true},
		{name: "dry-run-missing-install", dryRun: true},
		{name: "noop-patched", patched: true, present: true},
		{name: "deferred-running", present: true, running: true},
		{name: "healed-copy", present: true, installMode: "copy"},
		{name: "verify-failed", present: true, installMode: "noop"},
		{name: "deferred-install-error", present: true, installMode: "defer"},
		{name: "missing-install", present: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			nodeDir := t.TempDir()
			goDir := t.TempDir()
			prepare := func(dir string) (asarPath, patchedPath string) {
				asarPath = filepath.Join(dir, "app.asar")
				patchedPath = filepath.Join(dir, "patched.asar")
				if tc.patched {
					copyFixtureFile(t, patchedSrc, asarPath)
				} else {
					copyFixtureFile(t, unpatchedSrc, asarPath)
				}
				copyFixtureFile(t, patchedSrc, patchedPath)
				return asarPath, patchedPath
			}
			nodeAsar, nodePatched := prepare(nodeDir)
			goAsar, goPatched := prepare(goDir)
			nodePayload := map[string]any{
				"root": nodeDir, "asarPath": nodeAsar, "patchedPath": nodePatched,
				"dryRun": tc.dryRun, "present": tc.present, "running": tc.running,
				"installMode": tc.installMode, "now": now,
			}
			out := runNodeJSON(t, repoRoot, script, nodePayload)
			var ref struct {
				ExitCode int      `json:"exitCode"`
				Action   string   `json:"action"`
				State    string   `json:"state"`
				Lines    []string `json:"lines"`
				Log      string   `json:"log"`
			}
			if err := json.Unmarshal(out, &ref); err != nil {
				t.Fatal(err)
			}
			var goLines []string
			install := &locate.Install{AppPath: goDir, AsarPath: goAsar, Platform: "darwin"}
			result := RunHeal(RunHealOptions{
				Root: goDir, DryRun: tc.dryRun, Platform: "darwin",
				Locate: func() *locate.Install {
					if tc.present {
						return install
					}
					return nil
				},
				IsClaudeRunning: func(bool, func(string)) bool { return tc.running },
				InstallFn: func(*locate.Install) error {
					switch tc.installMode {
					case "copy":
						return copyFixtureFileErr(goPatched, goAsar)
					case "defer":
						return &patch.ClaudeRunningError{Message: "Claude is running"}
					case "noop":
						return nil
					default:
						return fmt.Errorf("installFn not provided")
					}
				},
				Now:    func() int64 { return now },
				Stdout: func(line string) { goLines = append(goLines, line) },
			})
			if result.ExitCode != ref.ExitCode || result.Action != ref.Action || result.State != ref.State {
				t.Fatalf("result mismatch: go=%+v node=%+v", result, ref)
			}
			normalizeLines := func(lines []string, dir string) []string {
				out := make([]string, len(lines))
				for i, line := range lines {
					out[i] = strings.ReplaceAll(line, dir, "<ROOT>")
				}
				return out
			}
			goNorm := normalizeLines(goLines, goDir)
			refNorm := normalizeLines(ref.Lines, nodeDir)
			if strings.Join(goNorm, "\n") != strings.Join(refNorm, "\n") {
				t.Fatalf("stdout mismatch\nGO:\n%v\nNODE:\n%v", goNorm, refNorm)
			}
			var goLog string
			if data, err := os.ReadFile(filepath.Join(goDir, "logs", "heal.log")); err == nil {
				goLog = strings.ReplaceAll(string(data), goDir, "<ROOT>")
			}
			nodeLog := strings.ReplaceAll(ref.Log, nodeDir, "<ROOT>")
			if goLog != nodeLog {
				t.Fatalf("log mismatch\nGO:\n%s\nNODE:\n%s", goLog, nodeLog)
			}
		})
	}
}

func copyFixtureFileErr(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0o644)
}

func TestLoggerAndLockParityWithNode(t *testing.T) {
	repoRoot := repoRootForTest(t)
	script := `
const fs = require('fs');
const path = require('path');
const r = require(process.argv[1] + '/heal/runner.js');
const cfg = JSON.parse(process.argv[2]);
const log = r.createHealLogger({ logPath: cfg.logPath, maxBytes: 100, now: () => cfg.now });
const lines = [
  log('info', 'first line'),
  log('warn', 'second line that causes rotation'),
];
let current = '';
let rotated = '';
try { current = fs.readFileSync(cfg.logPath, 'utf8'); } catch {}
try { rotated = fs.readFileSync(cfg.logPath + '.1', 'utf8'); } catch {}
const lock = r.acquireHealLock({ lockPath: cfg.lockPath, staleMs: 60000, now: () => cfg.now });
const lockData = JSON.parse(fs.readFileSync(cfg.lockPath, 'utf8'));
lock.release();
const notifyCalls = [];
const notifyOk = r.notify('T"1', 'M\\2\nx', {
  platform: 'darwin',
  run: (cmd, args) => { notifyCalls.push([cmd, ...args]); return { status: 0 }; },
});
const notifyOther = r.notify('t', 'm', { platform: 'linux', run: () => { throw new Error('should not run'); } });
process.stdout.write(JSON.stringify({
  lines, current, rotated, lockAcquired: lock.acquired,
  lockKeys: Object.keys(lockData), lockCreatedAt: lockData.createdAt,
  lockReleased: !fs.existsSync(cfg.lockPath),
  notifyOk, notifyOther, notifyCalls,
  derivedApp: r.deriveAppPathFromAsar(cfg.macArchive),
  derivedWin: r.deriveAppPathFromAsar(cfg.winArchive),
  kindOther: r.classifyInstallKind(null),
  kindPortable: r.classifyInstallKind({ portable: true }),
  kindMsix: r.classifyInstallKind({ protected: true }),
  kindSquirrel: r.classifyInstallKind({ platform: 'win32', version: '1.2.3', asarPath: 'C:\\Users\\x\\AppData\\Local\\Claude\\app-1.2.3\\resources\\app.asar' }),
}));
`
	nodeDir := t.TempDir()
	macArchive := filepath.Join(nodeDir, "Claude.app", "Contents", "Resources", "app.asar")
	winArchive := filepath.Join(nodeDir, "app-1.2", "resources", "app.asar")
	now := int64(1766275200123)
	payload := map[string]any{
		"logPath":    filepath.Join(nodeDir, "logs", "heal.log"),
		"lockPath":   filepath.Join(nodeDir, "heal.lock"),
		"now":        now,
		"macArchive": macArchive,
		"winArchive": winArchive,
	}
	out := runNodeJSON(t, repoRoot, script, payload)
	var ref struct {
		Lines         []string   `json:"lines"`
		Current       string     `json:"current"`
		Rotated       string     `json:"rotated"`
		LockAcquired  bool       `json:"lockAcquired"`
		LockKeys      []string   `json:"lockKeys"`
		LockCreatedAt string     `json:"lockCreatedAt"`
		LockReleased  bool       `json:"lockReleased"`
		NotifyOk      bool       `json:"notifyOk"`
		NotifyOther   bool       `json:"notifyOther"`
		NotifyCalls   [][]string `json:"notifyCalls"`
		DerivedApp    string     `json:"derivedApp"`
		DerivedWin    string     `json:"derivedWin"`
		KindOther     string     `json:"kindOther"`
		KindPortable  string     `json:"kindPortable"`
		KindMsix      string     `json:"kindMsix"`
		KindSquirrel  string     `json:"kindSquirrel"`
	}
	if err := json.Unmarshal(out, &ref); err != nil {
		t.Fatal(err)
	}
	goDir := t.TempDir()
	goLogPath := filepath.Join(goDir, "logs", "heal.log")
	log := HealLogger(goLogPath, 100, func() int64 { return now })
	lines := []string{
		log("info", "first line"),
		log("warn", "second line that causes rotation"),
	}
	current, _ := os.ReadFile(goLogPath)
	rotated, _ := os.ReadFile(goLogPath + ".1")
	if strings.Join(lines, "|") != strings.Join(ref.Lines, "|") {
		t.Fatalf("log lines mismatch:\n%v\n%v", lines, ref.Lines)
	}
	if string(current) != ref.Current || string(rotated) != ref.Rotated {
		t.Fatalf("log bytes mismatch\ngo current=%q rotated=%q\nnode current=%q rotated=%q", current, rotated, ref.Current, ref.Rotated)
	}
	lockPath := filepath.Join(goDir, "heal.lock")
	lock, err := AcquireHealLock(lockPath, 60000, func() int64 { return now })
	if err != nil || !lock.Acquired {
		t.Fatalf("lock: %#v err=%v", lock, err)
	}
	lockData, err := os.ReadFile(lockPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		PID       int    `json:"pid"`
		CreatedAt string `json:"createdAt"`
	}
	if err := json.Unmarshal(lockData, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.CreatedAt != ref.LockCreatedAt {
		t.Fatalf("lock createdAt: %q vs %q", parsed.CreatedAt, ref.LockCreatedAt)
	}
	lock.Release()
	if _, err := os.Stat(lockPath); !os.IsNotExist(err) {
		t.Fatal("lock not released")
	}
	notifyFake := &fakeRun{res: platform.RunResult{Status: 0}}
	if !Notify(`T"1`, "M\\2\nx", "darwin", notifyFake) || ref.NotifyOk != true {
		t.Fatal("notify darwin should succeed")
	}
	if Notify("t", "m", "linux", notifyFake) || ref.NotifyOther != false {
		t.Fatal("notify linux should be false")
	}
	wantNotify := make([]string, 0, len(ref.NotifyCalls))
	for _, c := range ref.NotifyCalls {
		wantNotify = append(wantNotify, c[0]+" "+strings.Join(c[1:], " "))
	}
	if strings.Join(notifyFake.calls, "\n") != strings.Join(wantNotify, "\n") {
		t.Fatalf("notify calls mismatch\nGO:\n%v\nNODE:\n%v", notifyFake.calls, wantNotify)
	}
	if DeriveAppPathFromAsar(macArchive) != ref.DerivedApp {
		t.Fatalf("derived app mismatch")
	}
	if DeriveAppPathFromAsar(winArchive) != ref.DerivedWin {
		t.Fatalf("derived win mismatch")
	}
	if ClassifyInstallKind(nil) != ref.KindOther ||
		ClassifyInstallKind(&locate.Install{Portable: true}) != ref.KindPortable ||
		ClassifyInstallKind(&locate.Install{Protected: true}) != ref.KindMsix ||
		ClassifyInstallKind(&locate.Install{Platform: "win32", Version: "1.2.3", AsarPath: `C:\Users\x\AppData\Local\Claude\app-1.2.3\resources\app.asar`}) != ref.KindSquirrel {
		t.Fatalf("install kind mismatch")
	}
}

func TestStatusDegradedParityWithNode(t *testing.T) {
	repoRoot := repoRootForTest(t)
	home := t.TempDir()
	root := filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage")
	appPath := filepath.Join(home, "Applications", "Claude.app")
	asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
	buildFixtureAsar(t, asarPath, map[string]string{
		"package.json": `{"name":"claude","main":"index.js","version":"1.2.3"}`,
		"index.js":     "console.log(1);\n",
	}, true)
	seedAgent(t, root, "0")
	if err := os.Remove(filepath.Join(root, "heal-agent", "wrapper-runtime.js")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "heal-agent", "heal", "status.js")); err != nil {
		t.Fatal(err)
	}
	// check.js in seed still has PATCH_VERSION=0; make it match current but mismatch expected.
	if err := os.WriteFile(filepath.Join(root, "heal-agent", "heal", "check.js"), []byte("const PATCH_VERSION = '1';\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	missingNode := filepath.Join(home, "missing-node")
	outsideScript := filepath.Join(home, "outside.js")
	if err := os.WriteFile(outsideScript, []byte("// outside\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(root, "logs", "heal.log")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o755); err != nil {
		t.Fatal(err)
	}
	lines := []string{}
	for i := 0; i < 24; i++ {
		lines = append(lines, fmt.Sprintf("2026-12-20T00:00:%02dZ [info] line %d", i, i))
	}
	lines = append(lines, "2026-12-20T01:00:00Z [info] Deferred heal (stale) at /x: Claude is running")
	if err := os.WriteFile(logPath, []byte(strings.Join(lines, "\n")+"\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	plistPath := LaunchAgentPath(home, LaunchAgentLabel)
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		t.Fatal(err)
	}
	plist := BuildLaunchAgentPlist(LaunchAgentOptions{
		Label:            LaunchAgentLabel,
		ProgramArguments: []string{missingNode, outsideScript, "--heal"},
		LogPath:          logPath,
		StartInterval:    900,
		ThrottleInterval: 30,
		WatchPaths:       []string{"/Applications", "/tmp"},
	})
	if err := os.WriteFile(plistPath, []byte(plist), 0o644); err != nil {
		t.Fatal(err)
	}
	lockPath := filepath.Join(root, "heal.lock")
	if err := os.WriteFile(lockPath, []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	nowTime := time.Now().Truncate(time.Second)
	lockMtime := nowTime.Add(-2 * time.Hour)
	if err := os.Chtimes(lockPath, lockMtime, lockMtime); err != nil {
		t.Fatal(err)
	}
	script := `
const { collectHealStatus, formatHealStatus } = require(process.argv[1] + '/heal/status.js');
const cfg = JSON.parse(process.argv[2]);
const status = collectHealStatus({
  platform: cfg.platform, homedir: cfg.home, root: cfg.root, uid: 501,
  expectedPatchVersion: '2',
  locate: () => ({ appPath: cfg.appPath, asarPath: cfg.asarPath, platform: 'darwin' }),
  isClaudeRunning: () => true,
  now: () => cfg.now,
  execImpl: () => ({ status: 1, stdout: '' }),
});
process.stdout.write(formatHealStatus(status));
`
	for _, platformName := range []string{"darwin", "linux"} {
		t.Run(platformName, func(t *testing.T) {
			out := runNodeJSON(t, repoRoot, script, map[string]any{
				"platform": platformName, "home": home, "root": root,
				"appPath": appPath, "asarPath": asarPath, "now": nowTime.UnixMilli(),
			})
			uid := 501
			opts := StatusOptions{
				Platform: platformName, Home: home, Root: root, UID: &uid,
				ExpectedPatchVersion: "2",
				Now:                  func() int64 { return nowTime.UnixMilli() },
				Locate: func() *locate.Install {
					return &locate.Install{AppPath: appPath, AsarPath: asarPath, Platform: "darwin"}
				},
				IsClaudeRunning: func() bool { return true },
				Run:             &fakeRun{res: platform.RunResult{Status: 1}},
			}
			goText := FormatHealStatus(CollectHealStatus(opts))
			if goText != string(out) {
				t.Fatalf("status mismatch\nGO:\n%s\nNODE:\n%s", goText, string(out))
			}
		})
	}
	t.Run("win32-warning", func(t *testing.T) {
		out := runNodeJSON(t, repoRoot, script, map[string]any{
			"platform": "win32", "home": home, "root": root,
			"appPath": appPath, "asarPath": asarPath, "now": nowTime.UnixMilli(),
		})
		status := CollectHealStatus(StatusOptions{
			Platform: "win32", Home: home, Root: root,
			ExpectedPatchVersion: "2",
			Now:                  func() int64 { return nowTime.UnixMilli() },
			Locate: func() *locate.Install {
				return &locate.Install{AppPath: appPath, AsarPath: asarPath, Platform: "win32"}
			},
			IsClaudeRunning: func() bool { return true },
			Run:             &fakeRun{res: platform.RunResult{Status: 1}},
		})
		goText := FormatHealStatus(status)
		want := string(out) + "\nWarning: Windows support is untested on real hardware."
		if goText != want {
			t.Fatalf("win32 status mismatch\nGO:\n%s\nWANT:\n%s", goText, want)
		}
	})
}

func TestPreviewParityWithNode(t *testing.T) {
	repoRoot := repoRootForTest(t)
	script := `
const r = require(process.argv[1] + '/heal/status.js');
const e = require(process.argv[1] + '/desktop-injector.js');
const cfg = JSON.parse(process.argv[2]);
const plan = r.buildHealRegistrationPlan({
  platform: cfg.platform, sourceDir: cfg.sourceDir, root: cfg.root,
  nodePath: cfg.nodePath, homedir: cfg.home,
});
const lines = [];
const result = e.enableHealScheduler(cfg.sourceDir, {
  platform: cfg.platform, root: cfg.root, nodePath: cfg.nodePath,
  homedir: cfg.home, printOnly: true, selfCheck: true,
  stdout: (line) => lines.push(line),
});
process.stdout.write(JSON.stringify({
  plan: {
    platform: plan.platform, nodePath: plan.nodePath, scriptPath: plan.scriptPath,
    logPath: plan.logPath, plistPath: plan.plistPath || '', plist: plan.plist || '',
    commands: plan.commands, taskNames: plan.taskNames || [], filesToCopy: plan.filesToCopy,
  },
  preview: r.formatHealRegistrationPreview(plan),
  lines,
  registered: result.registered,
  printOnly: result.printOnly,
}));
`
	for _, platformName := range []string{"darwin", "win32"} {
		t.Run(platformName, func(t *testing.T) {
			home := t.TempDir()
			root := filepath.Join(home, "root")
			sourceDir := filepath.Join(home, "src")
			nodePath := filepath.Join(home, "bin", "node")
			out := runNodeJSON(t, repoRoot, script, map[string]any{
				"platform": platformName, "sourceDir": sourceDir, "root": root,
				"nodePath": nodePath, "home": home,
			})
			var ref struct {
				Plan struct {
					Platform    string     `json:"platform"`
					NodePath    string     `json:"nodePath"`
					ScriptPath  string     `json:"scriptPath"`
					LogPath     string     `json:"logPath"`
					PlistPath   string     `json:"plistPath"`
					Plist       string     `json:"plist"`
					Commands    [][]string `json:"commands"`
					TaskNames   []string   `json:"taskNames"`
					FilesToCopy []FileCopy `json:"filesToCopy"`
				} `json:"plan"`
				Preview    string   `json:"preview"`
				Lines      []string `json:"lines"`
				Registered bool     `json:"registered"`
				PrintOnly  bool     `json:"printOnly"`
			}
			if err := json.Unmarshal(out, &ref); err != nil {
				t.Fatal(err)
			}
			plan, err := BuildHealRegistrationPlan(PlanOptions{
				Platform: platformName, SourceDir: sourceDir, Root: root,
				NodePath: nodePath, Home: home,
			})
			if err != nil {
				t.Fatal(err)
			}
			preview := FormatHealRegistrationPreview(plan)
			if preview != ref.Preview {
				t.Fatalf("preview mismatch\nGO:\n%s\nNODE:\n%s", preview, ref.Preview)
			}
			if plan.Platform != ref.Plan.Platform || plan.NodePath != ref.Plan.NodePath ||
				plan.ScriptPath != ref.Plan.ScriptPath || plan.LogPath != ref.Plan.LogPath ||
				plan.PlistPath != ref.Plan.PlistPath || plan.Plist != ref.Plan.Plist ||
				strings.Join(plan.TaskNames, "|") != strings.Join(ref.Plan.TaskNames, "|") {
				t.Fatalf("plan mismatch\ngo=%+v\nnode=%+v", plan, ref.Plan)
			}
			goCommands := make([]string, 0, len(plan.Commands))
			for _, cmd := range plan.Commands {
				goCommands = append(goCommands, strings.Join(cmd, " "))
			}
			nodeCommands := make([]string, 0, len(ref.Plan.Commands))
			for _, cmd := range ref.Plan.Commands {
				nodeCommands = append(nodeCommands, strings.Join(cmd, " "))
			}
			if strings.Join(goCommands, "\n") != strings.Join(nodeCommands, "\n") {
				t.Fatalf("commands mismatch\nGO:\n%v\nNODE:\n%v", goCommands, nodeCommands)
			}
			if len(plan.FilesToCopy) != len(ref.Plan.FilesToCopy) {
				t.Fatalf("files count mismatch")
			}
			for i, item := range plan.FilesToCopy {
				if item != ref.Plan.FilesToCopy[i] {
					t.Fatalf("file copy %d mismatch: %+v vs %+v", i, item, ref.Plan.FilesToCopy[i])
				}
			}
			var goLines []string
			res, err := EnableHealScheduler(EnableOptions{
				Platform: platformName, Home: home, Root: root, SourceDir: sourceDir,
				NodePath: nodePath, PrintOnly: true, SelfCheck: true,
				Env:    func(string) string { return "" },
				Stdout: func(line string) { goLines = append(goLines, line) },
			})
			if err != nil {
				t.Fatal(err)
			}
			if res.Registered != ref.Registered || res.PrintOnly != ref.PrintOnly {
				t.Fatalf("result mismatch: %+v vs %+v", res, ref)
			}
			if strings.Join(goLines, "\n") != strings.Join(ref.Lines, "\n") {
				t.Fatalf("preview stdout mismatch\nGO:\n%v\nNODE:\n%v", goLines, ref.Lines)
			}
		})
	}
}

func TestSchedulerRegisterUnregisterParityWithNode(t *testing.T) {
	repoRoot := repoRootForTest(t)
	script := `
const fs = require('fs');
const s = require(process.argv[1] + '/heal/scheduler.js');
const cfg = JSON.parse(process.argv[2]);
const calls = [];
const run = (cmd, args) => { calls.push([cmd, ...args]); return Buffer.alloc(0); };
const reg = s.registerHealScheduler({
  platform: 'darwin', nodePath: cfg.node, scriptPath: cfg.script, logPath: cfg.log,
  homedir: cfg.home, execFileSyncImpl: run,
});
const plist = fs.readFileSync(reg.plistPath, 'utf8');
const unreg = s.unregisterHealScheduler({ platform: 'darwin', homedir: cfg.home, execFileSyncImpl: run });
process.stdout.write(JSON.stringify({
  reg, unreg, plist, calls, plistAfterUnreg: fs.existsSync(cfg.home + '/Library/LaunchAgents/com.claude-count-usage.heal.plist'),
}));
`
	home := t.TempDir()
	nodePath := filepath.Join(home, "bin", "node")
	scriptPath := filepath.Join(home, "root", "heal-agent", "desktop-injector.js")
	logPath := filepath.Join(home, "root", "logs", "heal-launchd.log")
	payload := map[string]any{"home": home, "node": nodePath, "script": scriptPath, "log": logPath}
	out := runNodeJSON(t, repoRoot, script, payload)
	var ref struct {
		Reg struct {
			Platform   string `json:"platform"`
			Registered bool   `json:"registered"`
			PlistPath  string `json:"plistPath"`
		} `json:"reg"`
		Unreg struct {
			Platform  string `json:"platform"`
			Removed   bool   `json:"removed"`
			PlistPath string `json:"plistPath"`
		} `json:"unreg"`
		Plist           string     `json:"plist"`
		Calls           [][]string `json:"calls"`
		PlistAfterUnreg bool       `json:"plistAfterUnreg"`
	}
	if err := json.Unmarshal(out, &ref); err != nil {
		t.Fatal(err)
	}
	fake := &fakeRun{res: platform.RunResult{Status: 0}}
	reg, err := RegisterHealScheduler(RegisterOptions{
		Platform: "darwin", NodePath: nodePath, ScriptPath: scriptPath, LogPath: logPath,
		Homedir: home, Run: fake,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reg.Registered || reg.Platform != ref.Reg.Platform || reg.PlistPath != ref.Reg.PlistPath {
		t.Fatalf("register mismatch: %+v vs %+v", reg, ref.Reg)
	}
	plistData, err := os.ReadFile(reg.PlistPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(plistData) != ref.Plist {
		t.Fatalf("plist mismatch\nGO:\n%s\nNODE:\n%s", plistData, ref.Plist)
	}
	unreg := UnregisterHealScheduler(UnregisterOptions{Platform: "darwin", Homedir: home, Run: fake})
	if !unreg.Removed || unreg.Platform != ref.Unreg.Platform || unreg.PlistPath != ref.Unreg.PlistPath {
		t.Fatalf("unregister mismatch: %+v vs %+v", unreg, ref.Unreg)
	}
	if pathExists(reg.PlistPath) != ref.PlistAfterUnreg {
		t.Fatalf("plist existence after unregister mismatch")
	}
	wantCalls := make([]string, 0, len(ref.Calls))
	for _, c := range ref.Calls {
		wantCalls = append(wantCalls, strings.Join(c, " "))
	}
	if strings.Join(fake.calls, "\n") != strings.Join(wantCalls, "\n") {
		t.Fatalf("calls mismatch\nGO:\n%v\nNODE:\n%v", fake.calls, wantCalls)
	}
}
