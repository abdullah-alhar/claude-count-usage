package app

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
	"github.com/abdullah-alhar/claude-count-usage/internal/update"
	"github.com/abdullah-alhar/claude-count-usage/payload"
)

type recordingRunner struct {
	calls []string
	fn    func(command string, args []string, env []string) platform.RunResult
}

func (r *recordingRunner) Run(command string, args []string, env []string) platform.RunResult {
	r.calls = append(r.calls, command+" "+strings.Join(args, " "))
	if r.fn != nil {
		return r.fn(command, args, env)
	}
	return platform.RunResult{Status: 0}
}

type streamCall struct {
	command string
	args    []string
	env     []string
}

type streamingRunner struct {
	recordingRunner
	streamCalls []streamCall
	streamFn    func(command string, args []string, env []string, stdout, stderr io.Writer) platform.RunResult
}

func (r *streamingRunner) RunStream(command string, args []string, env []string, stdout, stderr io.Writer) platform.RunResult {
	r.streamCalls = append(r.streamCalls, streamCall{command: command, args: append([]string{}, args...), env: append([]string{}, env...)})
	if r.streamFn != nil {
		return r.streamFn(command, args, env, stdout, stderr)
	}
	return platform.RunResult{Status: 0}
}

type appFixture struct {
	app       *App
	home      string
	sourceDir string
	out       *bytes.Buffer
	errOut    *bytes.Buffer
	env       map[string]string
	runner    *recordingRunner
}

// newFixture creates an App with every OS/network hook replaced by a safe,
// deterministic default. Tests override the hooks they exercise.
func newFixture(t *testing.T, platformName, sourceDir string) *appFixture {
	t.Helper()
	if sourceDir == "" {
		sourceDir = t.TempDir()
	}
	home := t.TempDir()
	out := &bytes.Buffer{}
	errOut := &bytes.Buffer{}
	env := map[string]string{
		"HOME": home,
		"PATH": "/usr/bin:/bin",
	}
	run := &recordingRunner{}
	a := &App{
		Platform:  platformName,
		Arch:      "arm64",
		Home:      home,
		SourceDir: sourceDir,
		Out:       out,
		Err:       errOut,
		Runner:    run,
		Getenv: func(name string) string {
			return env[name]
		},
		LookupEnv: func(name string) (string, bool) {
			v, ok := env[name]
			return v, ok
		},
		Setenv: func(name, value string) error {
			env[name] = value
			return nil
		},
		Unsetenv: func(name string) error {
			delete(env, name)
			return nil
		},
		Environ: func() []string {
			keys := make([]string, 0, len(env))
			for key := range env {
				keys = append(keys, key)
			}
			sort.Strings(keys)
			entries := make([]string, 0, len(keys))
			for _, key := range keys {
				entries = append(entries, key+"="+env[key])
			}
			return entries
		},
		Now: func() time.Time {
			return time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC)
		},
		LocateClaudeFn:   func() *locate.Install { return nil },
		ResolveInstallFn: func() *locate.Install { return nil },
		LocateDoctorFn:   func() *locate.Install { return nil },
		GetMacReleaseFn:  func() (string, string, error) { return "", "", fmt.Errorf("unexpected network request") },
		DownloadClaudeFn: func(string, string) (*platform.DownloadClaudeResult, error) {
			return nil, fmt.Errorf("unexpected download")
		},
		InstallDownloadedClaude: func(string) (string, error) { return "", fmt.Errorf("unexpected installer extraction") },
		PatchAsarFn: func(string, string, patch.Options) (*patch.PatchResult, error) {
			return nil, fmt.Errorf("unexpected patchAsar")
		},
		InstallUserRuntimeFn: func(string, patch.UserRuntimeOptions) error { return nil },
		ApplyUpdateFn: func(update.ApplyZipOptions) (*update.ApplyResult, error) {
			return nil, fmt.Errorf("unexpected update apply")
		},
		AskFn:             func(string) bool { return false },
		CloseClaudeFn:     func() {},
		IsClaudeRunningFn: func(bool, func(string)) bool { return false },
		SelfTestFn:        func(string) platform.LaunchSelfTestResult { return platform.LaunchSelfTestResult{OK: true} },
		LaunchClaudeFn:    func() error { return nil },
		LaunchDetachedFn:  func(string, string) error { return nil },
		WorkerRunFn: func([]string, io.Writer, io.Writer) (int, error) {
			return 0, fmt.Errorf("unexpected worker invocation")
		},
	}
	return &appFixture{app: a, home: home, sourceDir: sourceDir, out: out, errOut: errOut, env: env, runner: run}
}

func materializePayload(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := payload.WriteTo(dir); err != nil {
		t.Fatalf("payload.WriteTo: %v", err)
	}
	return dir
}

func buildAsarBytes(t *testing.T, patched bool) []byte {
	t.Helper()
	mainSource := "console.log('fixture');\n"
	if patched {
		mainSource = asar.MarkerComment + "\n" + mainSource
	}
	files := map[string]string{
		"index.js":     mainSource,
		"package.json": `{"name":"claude","version":"1.0.0"}`,
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	root := asar.NewObject()
	filesObj := asar.NewObject()
	offset := 0
	type entry struct {
		name string
		data []byte
	}
	var entries []entry
	for _, name := range names {
		data := []byte(files[name])
		node := asar.NewObject()
		node.Set("size", asar.NewNumber(float64(len(data))))
		node.Set("offset", asar.NewString(fmt.Sprintf("%d", offset)))
		filesObj.Set(name, node)
		entries = append(entries, entry{name: name, data: data})
		offset += len(data)
	}
	if patched {
		marker := asar.BuildMarkerPayload(asar.PatchVersion, "2.0.1", "19.1.2", "2026-12-21T00:00:00.000Z")
		markerBytes := asar.MarshalIndent2(marker)
		node := asar.NewObject()
		node.Set("size", asar.NewNumber(float64(len(markerBytes))))
		node.Set("offset", asar.NewString(fmt.Sprintf("%d", offset)))
		filesObj.Set(asar.MarkerFilename, node)
		entries = append(entries, entry{name: asar.MarkerFilename, data: markerBytes})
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
	return body.Bytes()
}

func writeTestFile(t *testing.T, path string, data []byte, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, mode); err != nil {
		t.Fatal(err)
	}
}

func writeFixtureAsar(t *testing.T, path string, patched bool) []byte {
	t.Helper()
	data := buildAsarBytes(t, patched)
	writeTestFile(t, path, data, 0o644)
	return data
}

func testInstall(platformName, appPath, asarPath string, patched bool) *locate.Install {
	return &locate.Install{AppPath: appPath, AsarPath: asarPath, Platform: platformName, Protected: false, Portable: false}
}

func TestRunDispatchUsageAndAliases(t *testing.T) {
	t.Run("usage", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run(nil); code != 1 {
			t.Fatalf("expected exit 1, got %d", code)
		}
		if !strings.Contains(f.out.String(), "Usage:") {
			t.Fatalf("expected usage output, got %q", f.out.String())
		}
		f.out.Reset()
		if code := f.app.Run([]string{"bogus"}); code != 1 {
			t.Fatalf("expected unknown command exit 1, got %d", code)
		}
		if !strings.Contains(f.out.String(), "ccu delete") {
			t.Fatalf("expected usage output for unknown command, got %q", f.out.String())
		}
	})

	t.Run("print-only precedence", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"install", "--print-only"}); code != 0 {
			t.Fatalf("expected exit 0, got %d", code)
		}
		if !strings.Contains(f.out.String(), "--print-only makes no changes") {
			t.Fatalf("unexpected output %q", f.out.String())
		}
	})

	t.Run("doctor precedence and platform messages", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"doctor", "install"}); code != 0 {
			t.Fatalf("expected doctor exit 0, got %d", code)
		}
		if !strings.Contains(f.out.String(), "currently supports macOS only.") {
			t.Fatalf("unexpected linux doctor output %q", f.out.String())
		}
		w := newFixture(t, "win32", "")
		if code := w.app.Run([]string{"doctor"}); code != 0 {
			t.Fatalf("expected win32 doctor exit 0, got %d", code)
		}
		if !strings.Contains(w.out.String(), "Warning: Windows support is untested on real hardware.") {
			t.Fatalf("expected win32 warning in %q", w.out.String())
		}
	})

	t.Run("heal status alias", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		if code := f.app.Run([]string{"--heal-status"}); code != 0 {
			t.Fatalf("expected exit 0, got %d", code)
		}
		flagOutput := f.out.String()
		if !strings.Contains(flagOutput, "=== Self-Heal Status ===") || !strings.Contains(flagOutput, "Self-heal is not enabled.") {
			t.Fatalf("unexpected heal status output %q", flagOutput)
		}
		f.out.Reset()
		if code := f.app.Run([]string{"status"}); code != 0 {
			t.Fatalf("expected status alias exit 0, got %d", code)
		}
		if f.out.String() != flagOutput {
			t.Fatalf("status alias output differs:\n%s\nvs\n%s", f.out.String(), flagOutput)
		}
	})

	t.Run("manage heal refusal aliases", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"enable-heal", "--print-only"}); code != 1 {
			t.Fatalf("expected linux enable refusal exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "requires macOS LaunchAgents") {
			t.Fatalf("unexpected refusal %q", f.errOut.String())
		}
		w := newFixture(t, "win32", "")
		if code := w.app.Run([]string{"disable-heal", "--print-only"}); code != 1 {
			t.Fatalf("expected unacknowledged win32 refusal exit 1, got %d", code)
		}
		if !strings.Contains(w.errOut.String(), "Windows support is untested; pass --i-know-this-is-untested to continue.") {
			t.Fatalf("unexpected win32 refusal %q", w.errOut.String())
		}
		w.out.Reset()
		w.errOut.Reset()
		if code := w.app.Run([]string{"--disable-heal", "--print-only", "--i-know-this-is-untested"}); code != 0 {
			t.Fatalf("expected acknowledged win32 disable preview exit 0, got %d (err=%s)", code, w.errOut.String())
		}
		if !strings.Contains(w.out.String(), "Would unregister ClaudeCountUsage-Heal scheduled tasks") {
			t.Fatalf("unexpected disable preview %q", w.out.String())
		}
	})
}

func TestHealCLIOverridesAndDryRun(t *testing.T) {
	t.Run("explicit asar dry run", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		asarPath := filepath.Join(f.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, false)
		if code := f.app.Run([]string{"--heal", "--dry-run", "--asar", asarPath}); code != 0 {
			t.Fatalf("expected exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		out := f.out.String()
		for _, want := range []string{"state: unpatched", "action: patch Claude Desktop", "install: " + asarPath} {
			if !strings.Contains(out, want) {
				t.Fatalf("expected %q in output %q", want, out)
			}
		}
		if strings.Contains(out, "defer") {
			t.Fatalf("not running should not defer: %q", out)
		}

		f.out.Reset()
		f.app.IsClaudeRunningFn = func(bool, func(string)) bool { return true }
		if code := f.app.Run([]string{"heal", "--dry-run", "--asar", asarPath}); code != 0 {
			t.Fatalf("expected alias exit 0, got %d", code)
		}
		if !strings.Contains(f.out.String(), "action: defer (Claude is running, would exit 75)") {
			t.Fatalf("expected deferred action, got %q", f.out.String())
		}
	})

	t.Run("app-path overrides and runtime refusal", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		writeFixtureAsar(t, asarPath, true)

		if code := f.app.Run([]string{"--heal", "--dry-run", "--app-path", appPath}); code != 1 {
			t.Fatalf("expected runtime-dir refusal exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "without CCU_RUNTIME_DIR") {
			t.Fatalf("unexpected refusal %q", f.errOut.String())
		}
		f.errOut.Reset()

		f.env["CCU_RUNTIME_DIR"] = filepath.Join(f.home, "Library", "Application Support", "ClaudeCountUsage")
		if code := f.app.Run([]string{"--heal", "--dry-run", "--app-path", appPath}); code != 1 {
			t.Fatalf("expected real-runtime refusal exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "real ClaudeCountUsage") {
			t.Fatalf("unexpected refusal %q", f.errOut.String())
		}
		f.errOut.Reset()

		f.env["CCU_RUNTIME_DIR"] = filepath.Join(f.home, "isolated-runtime")
		f.env["CCU_ASSUME_NOT_RUNNING"] = "1"
		if code := f.app.Run([]string{"--heal", "--dry-run", "--app-path", appPath}); code != 0 {
			t.Fatalf("expected patched dry-run exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		out := f.out.String()
		if !strings.Contains(out, "state: patched") || !strings.Contains(out, "install: "+asarPath) {
			t.Fatalf("unexpected dry-run output %q", out)
		}
	})

	t.Run("real app refusal in isolated home", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		appPath := filepath.Join(f.home, "Applications", "Claude.app")
		writeFixtureAsar(t, filepath.Join(appPath, "Contents", "Resources", "app.asar"), true)
		if code := f.app.Run([]string{"--heal", "--dry-run", "--app-path", appPath}); code != 1 {
			t.Fatalf("expected refusal exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Refusing to run --heal --app-path against real Claude.app") {
			t.Fatalf("unexpected refusal %q", f.errOut.String())
		}
		f.errOut.Reset()
		if code := f.app.Run([]string{"--heal", "--dry-run", "--app-path", appPath, "--i-know-this-is-real"}); code != 0 {
			t.Fatalf("expected allow-real exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		if !strings.Contains(f.out.String(), "state: patched") {
			t.Fatalf("unexpected allow-real output %q", f.out.String())
		}
	})

	t.Run("missing install exits 1", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		if code := f.app.Run([]string{"--heal", "--dry-run"}); code != 1 {
			t.Fatalf("expected missing install exit 1, got %d", code)
		}
	})
}

func TestHealCLINonDryRunWritesLogAndCleansLock(t *testing.T) {
	f := newFixture(t, "darwin", "")
	missingAsar := filepath.Join(f.home, "missing", "app.asar")
	if code := f.app.Run([]string{"--heal", "--asar", missingAsar}); code != 1 {
		t.Fatalf("expected exit 1, got %d", code)
	}
	root := filepath.Join(f.home, "Library", "Application Support", "ClaudeCountUsage")
	logData, err := os.ReadFile(filepath.Join(root, "logs", "heal.log"))
	if err != nil {
		t.Fatalf("expected heal.log: %v", err)
	}
	if !strings.Contains(string(logData), "Cannot heal (missing)") {
		t.Fatalf("unexpected log %q", string(logData))
	}
	if _, err := os.Stat(filepath.Join(root, "heal.lock")); !os.IsNotExist(err) {
		t.Fatalf("heal lock should be released, stat err=%v", err)
	}
}

func TestMacWorkerWrapper(t *testing.T) {
	extDir := t.TempDir()

	t.Run("success and with-heal args", func(t *testing.T) {
		f := newFixture(t, "darwin", extDir)
		var gotArgs []string
		f.app.WorkerRunFn = func(args []string, stdout, stderr io.Writer) (int, error) {
			gotArgs = append([]string{}, args...)
			_, _ = io.WriteString(stdout, "worker out\n")
			_, _ = io.WriteString(stderr, "worker err\n")
			return 0, nil
		}
		if code := f.app.Run([]string{"patch", extDir}); code != 0 {
			t.Fatalf("expected exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		wantArgs := []string{"patch", extDir, "--mac-install-worker"}
		if strings.Join(gotArgs, "\x00") != strings.Join(wantArgs, "\x00") {
			t.Fatalf("worker args = %q, want %q", gotArgs, wantArgs)
		}
		logPath := filepath.Join(f.home, "ccu-install.log")
		if !strings.Contains(f.out.String(), "worker out") || !strings.Contains(f.out.String(), "Claude Count Usage patch succeeded. Log: "+logPath) {
			t.Fatalf("unexpected stdout %q", f.out.String())
		}
		if !strings.Contains(f.errOut.String(), "worker err") {
			t.Fatalf("expected stderr passthrough, got %q", f.errOut.String())
		}
		logData, err := os.ReadFile(logPath)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"worker out", "worker err", "Claude Count Usage patch succeeded. Log: " + logPath} {
			if !strings.Contains(string(logData), want) {
				t.Fatalf("log missing %q: %q", want, string(logData))
			}
		}

		f2 := newFixture(t, "darwin", extDir)
		var gotArgs2 []string
		f2.app.WorkerRunFn = func(args []string, stdout, stderr io.Writer) (int, error) {
			gotArgs2 = append([]string{}, args...)
			return 0, nil
		}
		if code := f2.app.Run([]string{"install", extDir, "--with-heal"}); code != 0 {
			t.Fatalf("expected exit 0, got %d (err=%s)", code, f2.errOut.String())
		}
		wantArgs2 := []string{"install", extDir, "--mac-install-worker", "--with-heal"}
		if strings.Join(gotArgs2, "\x00") != strings.Join(wantArgs2, "\x00") {
			t.Fatalf("worker args = %q, want %q", gotArgs2, wantArgs2)
		}
	})

	t.Run("failure permission hint", func(t *testing.T) {
		f := newFixture(t, "darwin", extDir)
		f.app.WorkerRunFn = func(args []string, stdout, stderr io.Writer) (int, error) {
			_, _ = io.WriteString(stderr, "Error: Operation not permitted\n")
			return 3, nil
		}
		if code := f.app.Run([]string{"patch", extDir}); code != 1 {
			t.Fatalf("expected exit 1, got %d", code)
		}
		logPath := filepath.Join(f.home, "ccu-install.log")
		warn := "macOS blocked a write. In System Settings → Privacy & Security, grant Terminal App Management or Full Disk Access, then run the installer again as the app owner."
		if !strings.Contains(f.errOut.String(), warn) {
			t.Fatalf("expected permission hint in stderr %q", f.errOut.String())
		}
		if !strings.Contains(f.errOut.String(), "Claude Count Usage patch failed. Log: "+logPath) {
			t.Fatalf("expected failure summary in stderr %q", f.errOut.String())
		}
		if f.out.String() != "" {
			t.Fatalf("stdout should be empty on failure, got %q", f.out.String())
		}
		logData, err := os.ReadFile(logPath)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{"Operation not permitted", warn, "Claude Count Usage patch failed. Log: " + logPath} {
			if !strings.Contains(string(logData), want) {
				t.Fatalf("log missing %q: %q", want, string(logData))
			}
		}
	})

	t.Run("failure without permission hint and worker error", func(t *testing.T) {
		f := newFixture(t, "darwin", extDir)
		f.app.WorkerRunFn = func(args []string, stdout, stderr io.Writer) (int, error) {
			_, _ = io.WriteString(stderr, "plain failure\n")
			return 2, nil
		}
		if code := f.app.Run([]string{"unpatch"}); code != 1 {
			t.Fatalf("expected exit 1, got %d", code)
		}
		if strings.Contains(f.errOut.String(), "macOS blocked a write") {
			t.Fatalf("unexpected permission hint: %q", f.errOut.String())
		}
		if !strings.Contains(f.errOut.String(), "plain failure") {
			t.Fatalf("expected worker stderr in %q", f.errOut.String())
		}

		e := newFixture(t, "darwin", extDir)
		e.app.WorkerRunFn = func(args []string, stdout, stderr io.Writer) (int, error) {
			return 0, fmt.Errorf("spawn boom")
		}
		if code := e.app.Run([]string{"patch", extDir}); code != 1 {
			t.Fatalf("expected exit 1, got %d", code)
		}
		if !strings.Contains(e.errOut.String(), "Claude Count Usage patch failed: spawn boom") {
			t.Fatalf("unexpected wrapper error %q", e.errOut.String())
		}
	})

	t.Run("worker flag only on darwin", func(t *testing.T) {
		f := newFixture(t, "linux", extDir)
		f.app.Runner = f.runner
		asarPath := filepath.Join(f.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		f.app.LocateClaudeFn = func() *locate.Install {
			return testInstall("linux", filepath.Dir(filepath.Dir(asarPath)), asarPath, true)
		}
		f.app.PatchAsarFn = func(asarPath, extensionDir string, opts patch.Options) (*patch.PatchResult, error) {
			return &patch.PatchResult{AsarPath: asarPath, AlreadyPatched: true}, nil
		}
		if code := f.app.Run([]string{"patch", extDir, "--mac-install-worker"}); code != 0 {
			t.Fatalf("expected non-darwin worker flag ignored exit 0, got %d (err=%s)", code, f.errOut.String())
		}
	})
}

func TestEnableDisableHealPreviews(t *testing.T) {
	sourceDir := materializePayload(t)

	makeNode := func(t *testing.T, home string) string {
		t.Helper()
		nodePath := filepath.Join(home, "bin", "fake-node")
		writeTestFile(t, nodePath, []byte("#!/bin/sh\nexit 0\n"), 0o755)
		return nodePath
	}

	t.Run("darwin enable preview", func(t *testing.T) {
		f := newFixture(t, "darwin", sourceDir)
		nodePath := makeNode(t, f.home)
		f.env["CCU_NODE_PATH"] = nodePath
		asarPath := filepath.Join(f.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		f.app.ResolveInstallFn = func() *locate.Install {
			return testInstall("darwin", filepath.Dir(filepath.Dir(asarPath)), asarPath, true)
		}
		if code := f.app.Run([]string{"--enable-heal-only", "--print-only"}); code != 0 {
			t.Fatalf("expected exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		out := f.out.String()
		for _, want := range []string{
			"After copying, before registration:",
			"=== Self-Heal Registration Preview (--print-only; no changes made) ===",
			"Platform: darwin",
			"Node path: " + nodePath,
			"Plist path: " + filepath.Join(f.home, "Library", "LaunchAgents", "com.claude-count-usage.heal.plist"),
			"launchctl load " + filepath.Join(f.home, "Library", "LaunchAgents", "com.claude-count-usage.heal.plist"),
		} {
			if !strings.Contains(out, want) {
				t.Fatalf("preview missing %q:\n%s", want, out)
			}
		}
		if _, err := os.Stat(filepath.Join(f.home, "Library", "LaunchAgents", "com.claude-count-usage.heal.plist")); !os.IsNotExist(err) {
			t.Fatalf("print-only must not write plist, stat err=%v", err)
		}
	})

	t.Run("unpatched refusal and bad node", func(t *testing.T) {
		f := newFixture(t, "darwin", sourceDir)
		nodePath := makeNode(t, f.home)
		f.env["CCU_NODE_PATH"] = nodePath
		asarPath := filepath.Join(f.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, false)
		f.app.ResolveInstallFn = func() *locate.Install {
			return testInstall("darwin", filepath.Dir(filepath.Dir(asarPath)), asarPath, false)
		}
		if code := f.app.Run([]string{"enable-heal", "--print-only"}); code != 1 {
			t.Fatalf("expected exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Cannot enable heal: Claude must be patched (state: unpatched).") {
			t.Fatalf("unexpected error %q", f.errOut.String())
		}

		bad := newFixture(t, "darwin", sourceDir)
		bad.env["CCU_NODE_PATH"] = filepath.Join(bad.home, "missing-node")
		badAsarPath := filepath.Join(bad.home, "fixture", "app.asar")
		writeFixtureAsar(t, badAsarPath, true)
		bad.app.ResolveInstallFn = func() *locate.Install {
			return testInstall("darwin", filepath.Dir(filepath.Dir(badAsarPath)), badAsarPath, true)
		}
		if code := bad.app.Run([]string{"enable-heal", "--print-only"}); code != 1 {
			t.Fatalf("expected bad node exit 1, got %d", code)
		}
		if !strings.Contains(bad.errOut.String(), "Node path is not executable:") {
			t.Fatalf("unexpected bad node error %q", bad.errOut.String())
		}
	})

	t.Run("win32 acknowledged preview", func(t *testing.T) {
		f := newFixture(t, "win32", sourceDir)
		nodePath := makeNode(t, f.home)
		f.env["CCU_NODE_PATH"] = nodePath
		asarPath := filepath.Join(f.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		f.app.ResolveInstallFn = func() *locate.Install {
			return testInstall("win32", filepath.Dir(filepath.Dir(asarPath)), asarPath, true)
		}
		if code := f.app.Run([]string{"enable-heal", "--print-only"}); code != 1 {
			t.Fatalf("expected refusal without ack exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "pass --i-know-this-is-untested") {
			t.Fatalf("unexpected refusal %q", f.errOut.String())
		}
		f.errOut.Reset()
		if runtime.GOOS != "windows" {
			// BuildHealRegistrationPlan validates host-absolute paths; a win32
			// plan can only use native Windows paths on a real Windows host.
			t.Skip("win32 acknowledged preview requires a Windows host for absolute path validation")
		}
		if code := f.app.Run([]string{"enable-heal", "--print-only", "--i-know-this-is-untested"}); code != 0 {
			t.Fatalf("expected ack preview exit 0, got %d (err=%s)", code, f.errOut.String())
		}
		out := f.out.String()
		for _, want := range []string{
			"Platform: win32",
			"Task names: ClaudeCountUsage-Heal-Logon, ClaudeCountUsage-Heal-Interval",
			"schtasks /Create /F /TN ClaudeCountUsage-Heal-Logon /SC ONLOGON",
		} {
			if !strings.Contains(out, want) {
				t.Fatalf("win32 preview missing %q:\n%s", want, out)
			}
		}
	})

	t.Run("disable previews", func(t *testing.T) {
		f := newFixture(t, "darwin", sourceDir)
		if code := f.app.Run([]string{"--disable-heal", "--print-only"}); code != 0 {
			t.Fatalf("expected no-plist disable exit 0, got %d", code)
		}
		if !strings.Contains(f.out.String(), "No heal LaunchAgent registered.") {
			t.Fatalf("unexpected no-plist output %q", f.out.String())
		}

		plist := filepath.Join(f.home, "Library", "LaunchAgents", "com.claude-count-usage.heal.plist")
		writeTestFile(t, plist, []byte("<plist/>"), 0o644)
		agentDir := filepath.Join(f.home, "Library", "Application Support", "ClaudeCountUsage", "heal-agent")
		writeTestFile(t, filepath.Join(agentDir, "desktop-injector.js"), []byte("// keep"), 0o644)
		f.out.Reset()
		if code := f.app.Run([]string{"--disable-heal", "--purge", "--print-only"}); code != 0 {
			t.Fatalf("expected preview disable exit 0, got %d", code)
		}
		out := f.out.String()
		for _, want := range []string{
			`Would run launchctl unload "` + plist + `" then delete that plist.`,
			"Would remove " + agentDir,
		} {
			if !strings.Contains(out, want) {
				t.Fatalf("disable preview missing %q:\n%s", want, out)
			}
		}
		if _, err := os.Stat(plist); err != nil {
			t.Fatalf("print-only must leave plist: %v", err)
		}
		if _, err := os.Stat(filepath.Join(agentDir, "desktop-injector.js")); err != nil {
			t.Fatalf("print-only must leave agent dir: %v", err)
		}
	})
}

func TestNativeHostPreviewWithoutNode(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("CCU_NODE_PATH", "")
	a := NewHost(t.TempDir())
	a.Platform = "darwin"
	a.Home = t.TempDir()
	var output bytes.Buffer
	a.Out = &output
	a.Err = &output
	if a.Run([]string{"install", "--with-heal", "--print-only"}) != 0 || !strings.Contains(output.String(), "Native agent:") || strings.Contains(output.String(), "desktop-injector.js") {
		t.Fatal(output.String())
	}
}
