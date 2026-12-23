package app

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
	"github.com/abdullah-alhar/claude-count-usage/internal/update"
)

func TestCheckLocateAndUpdate(t *testing.T) {
	t.Run("check states", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"check"}); code != 1 || !strings.Contains(f.out.String(), "NOT_INSTALLED") {
			t.Fatalf("expected NOT_INSTALLED exit 1, got %d out=%q", code, f.out.String())
		}
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		writeFixtureAsar(t, asarPath, false)
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, asarPath, false) }
		f.out.Reset()
		if code := f.app.Run([]string{"check"}); code != 0 || strings.TrimSpace(f.out.String()) != "UNPATCHED" {
			t.Fatalf("expected UNPATCHED exit 0, got %d out=%q", code, f.out.String())
		}
		writeFixtureAsar(t, asarPath, true)
		f.out.Reset()
		if code := f.app.Run([]string{"check"}); code != 0 || strings.TrimSpace(f.out.String()) != "PATCHED" {
			t.Fatalf("expected PATCHED exit 0, got %d out=%q", code, f.out.String())
		}
	})

	t.Run("locate states", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"locate"}); code != 1 || strings.TrimSpace(f.out.String()) != "NOT_FOUND" {
			t.Fatalf("expected NOT_FOUND exit 1, got %d out=%q", code, f.out.String())
		}
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, "", false) }
		f.out.Reset()
		if code := f.app.Run([]string{"locate"}); code != 0 || strings.TrimSpace(f.out.String()) != "FOUND:"+appPath {
			t.Fatalf("expected FOUND exit 0, got %d out=%q", code, f.out.String())
		}
		f.app.LocateClaudeFn = func() *locate.Install {
			inst := testInstall("win32", appPath, "", false)
			inst.Protected = true
			return inst
		}
		f.out.Reset()
		if code := f.app.Run([]string{"locate"}); code != 2 || strings.TrimSpace(f.out.String()) != "PROTECTED:"+appPath {
			t.Fatalf("expected PROTECTED exit 2, got %d out=%q", code, f.out.String())
		}
	})

	t.Run("update errors and hook options", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"update"}); code != 1 {
			t.Fatalf("expected missing zip exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Usage: ccu update") {
			t.Fatalf("unexpected usage error %q", f.errOut.String())
		}
		zipPath := filepath.Join(f.home, "update.zip")
		writeTestFile(t, zipPath, []byte("fixture"), 0o600)
		f.errOut.Reset()
		f.app.ApplyUpdateFn = nil
		if code := f.app.Run([]string{"update", zipPath}); code != 1 {
			t.Fatalf("expected hash validation exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Expected SHA-256 is required") {
			t.Fatalf("unexpected hash error %q", f.errOut.String())
		}

		hash := strings.Repeat("a", 64)
		var captured update.ApplyZipOptions
		f.app.ApplyUpdateFn = func(opts update.ApplyZipOptions) (*update.ApplyResult, error) {
			captured = opts
			return &update.ApplyResult{Version: "2.0.2"}, nil
		}
		f.out.Reset()
		f.errOut.Reset()
		if code := f.app.Run([]string{"update", zipPath, "--sha256", hash, "--version", "2.0.2"}); code != 0 {
			t.Fatalf("expected update exit 0, got %d err=%s", code, f.errOut.String())
		}
		if !strings.Contains(f.out.String(), "Updated tracker files to 2.0.2. Restart Claude Desktop to use them.") {
			t.Fatalf("unexpected update output %q", f.out.String())
		}
		wantRoot := f.home + "/.config/ClaudeCountUsage"
		if captured.ZipPath != zipPath || captured.Sha256 != hash || captured.Version != "2.0.2" || captured.Root != wantRoot {
			t.Fatalf("unexpected ApplyZipOptions %+v (want root %s)", captured, wantRoot)
		}

		f.app.ApplyUpdateFn = func(opts update.ApplyZipOptions) (*update.ApplyResult, error) {
			return &update.ApplyResult{}, nil
		}
		f.out.Reset()
		if code := f.app.Run([]string{"update", zipPath, "--sha256", hash}); code != 0 {
			t.Fatalf("expected update unknown version exit 0, got %d", code)
		}
		if !strings.Contains(f.out.String(), "Updated tracker files to unknown version.") {
			t.Fatalf("unexpected unknown version output %q", f.out.String())
		}
	})
}

func TestPatchInstallUnpatchNonDarwin(t *testing.T) {
	t.Run("patch launch wiring", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, asarPath, true) }
		closeCalls := 0
		f.app.CloseClaudeFn = func() { closeCalls++ }
		launchCalls := 0
		f.app.LaunchClaudeFn = func() error {
			launchCalls++
			return nil
		}
		patchCalls := 0
		f.app.PatchAsarFn = func(gotAsar, extensionDir string, opts patch.Options) (*patch.PatchResult, error) {
			patchCalls++
			if gotAsar != asarPath {
				t.Fatalf("patch path %s want %s", gotAsar, asarPath)
			}
			return &patch.PatchResult{AsarPath: gotAsar, AlreadyPatched: true}, nil
		}
		var runtimeRoot string
		f.app.InstallUserRuntimeFn = func(extensionDir string, opts patch.UserRuntimeOptions) error {
			runtimeRoot = opts.Root
			return nil
		}
		if code := f.app.Run([]string{"patch", f.sourceDir, "--launch"}); code != 0 {
			t.Fatalf("expected patch exit 0, got %d err=%s", code, f.errOut.String())
		}
		if !strings.Contains(f.out.String(), "Patched successfully.") {
			t.Fatalf("unexpected patch output %q", f.out.String())
		}
		if closeCalls != 1 || patchCalls != 1 || launchCalls != 1 {
			t.Fatalf("close=%d patch=%d launch=%d", closeCalls, patchCalls, launchCalls)
		}
		if runtimeRoot != f.home+"/.config/ClaudeCountUsage" {
			t.Fatalf("unexpected runtime root %q", runtimeRoot)
		}
	})

	t.Run("patch failure paths", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		if code := f.app.Run([]string{"patch", f.sourceDir}); code != 1 {
			t.Fatalf("expected not found exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), `Claude Desktop not found. Use "install" to automatically download and install it.`) {
			t.Fatalf("unexpected not found error %q", f.errOut.String())
		}
		f.errOut.Reset()
		protected := testInstall("win32", filepath.Join(f.home, "protected"), "", false)
		protected.Protected = true
		f.app.LocateClaudeFn = func() *locate.Install { return protected }
		if code := f.app.Run([]string{"patch", f.sourceDir}); code != 1 {
			t.Fatalf("expected protected exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Open the standard installer to set up an editable Claude Desktop installation.") {
			t.Fatalf("unexpected protected error %q", f.errOut.String())
		}

		g := newFixture(t, "linux", "")
		asarPath := filepath.Join(g.home, "fixture", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		g.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", filepath.Dir(asarPath), asarPath, true) }
		g.app.PatchAsarFn = func(string, string, patch.Options) (*patch.PatchResult, error) {
			return nil, errors.New("patch boom")
		}
		if code := g.app.Run([]string{"patch", g.sourceDir}); code != 1 || !strings.Contains(g.errOut.String(), "patch boom") {
			t.Fatalf("expected patch boom exit 1, got %d err=%q", code, g.errOut.String())
		}
	})

	t.Run("install and with-heal gate", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		original := writeFixtureAsar(t, asarPath, false)
		patchedBytes := buildAsarBytes(t, true)
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, asarPath, false) }
		closeCalls := 0
		f.app.CloseClaudeFn = func() { closeCalls++ }
		f.app.PatchAsarFn = func(gotAsar, extensionDir string, opts patch.Options) (*patch.PatchResult, error) {
			if err := os.WriteFile(gotAsar, patchedBytes, 0o644); err != nil {
				return nil, err
			}
			return &patch.PatchResult{AsarPath: gotAsar, AlreadyPatched: false}, nil
		}
		var runtimeRoot string
		f.app.InstallUserRuntimeFn = func(extensionDir string, opts patch.UserRuntimeOptions) error {
			runtimeRoot = opts.Root
			return nil
		}
		if code := f.app.Run([]string{"install", f.sourceDir}); code != 0 {
			t.Fatalf("expected install exit 0, got %d err=%s", code, f.errOut.String())
		}
		out := f.out.String()
		for _, want := range []string{"Found Claude Desktop at: " + appPath, "Patching " + asarPath + " ...", "Claude Count Usage installed successfully into Claude Desktop!"} {
			if !strings.Contains(out, want) {
				t.Fatalf("install output missing %q: %q", want, out)
			}
		}
		if closeCalls != 1 || runtimeRoot != f.home+"/.config/ClaudeCountUsage" {
			t.Fatalf("close=%d root=%q", closeCalls, runtimeRoot)
		}
		got, err := os.ReadFile(asarPath)
		if err != nil || !bytes.Equal(got, patchedBytes) || bytes.Equal(got, original) {
			t.Fatalf("asar was not patched by hook: err=%v", err)
		}

		g := newFixture(t, "linux", "")
		gasar := filepath.Join(g.home, "fixture", "app.asar")
		writeFixtureAsar(t, gasar, false)
		g.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", filepath.Dir(gasar), gasar, false) }
		g.app.PatchAsarFn = func(gotAsar, extensionDir string, opts patch.Options) (*patch.PatchResult, error) {
			if err := os.WriteFile(gotAsar, patchedBytes, 0o644); err != nil {
				return nil, err
			}
			return &patch.PatchResult{AsarPath: gotAsar, AlreadyPatched: false}, nil
		}
		if code := g.app.Run([]string{"install", g.sourceDir, "--with-heal"}); code != 1 {
			t.Fatalf("expected with-heal gate exit 1, got %d", code)
		}
		if !strings.Contains(g.errOut.String(), "Enabling heal scheduler requires macOS LaunchAgents.") {
			t.Fatalf("unexpected scheduler gate error %q", g.errOut.String())
		}
	})

	t.Run("unpatch restores backup and removes root", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		original := buildAsarBytes(t, false)
		writeTestFile(t, asarPath, buildAsarBytes(t, true), 0o644)
		writeTestFile(t, asarPath+".original", original, 0o644)
		root := f.home + "/.config/ClaudeCountUsage"
		writeTestFile(t, filepath.Join(root, "marker"), []byte("x"), 0o644)
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, asarPath, true) }
		closeCalls := 0
		f.app.CloseClaudeFn = func() { closeCalls++ }
		if code := f.app.Run([]string{"unpatch"}); code != 0 {
			t.Fatalf("expected unpatch exit 0, got %d err=%s", code, f.errOut.String())
		}
		if !strings.Contains(f.out.String(), "Unpatched and restored original Claude Desktop.") {
			t.Fatalf("unexpected unpatch output %q", f.out.String())
		}
		got, err := os.ReadFile(asarPath)
		if err != nil || !bytes.Equal(got, original) {
			t.Fatalf("backup was not restored: err=%v", err)
		}
		if _, err := os.Stat(root); !os.IsNotExist(err) {
			t.Fatalf("expected ccu root removed, stat err=%v", err)
		}
		if closeCalls != 1 {
			t.Fatalf("expected close once, got %d", closeCalls)
		}

		f.out.Reset()
		f.app.LocateClaudeFn = func() *locate.Install { return nil }
		if code := f.app.Run([]string{"unpatch"}); code != 1 || !strings.Contains(f.errOut.String(), "Claude Desktop not found.") {
			t.Fatalf("expected missing unpatch error, code=%d err=%q", code, f.errOut.String())
		}
	})
}

func TestDeleteAndRestore(t *testing.T) {
	t.Run("delete cancel and remove", func(t *testing.T) {
		f := newFixture(t, "linux", "")
		protected := testInstall("win32", filepath.Join(f.home, "protected"), "", false)
		protected.Protected = true
		f.app.LocateClaudeFn = func() *locate.Install { return protected }
		if code := f.app.Run([]string{"delete"}); code != 1 {
			t.Fatalf("expected protected delete exit 1, got %d", code)
		}
		if !strings.Contains(f.errOut.String(), "Managed Claude Desktop installation. Use Windows Settings to manage the app.") {
			t.Fatalf("unexpected protected delete error %q", f.errOut.String())
		}

		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		writeFixtureAsar(t, asarPath, true)
		root := f.home + "/.config/ClaudeCountUsage"
		writeTestFile(t, filepath.Join(root, "state.json"), []byte("{}"), 0o644)
		f.errOut.Reset()
		f.out.Reset()
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("linux", appPath, asarPath, true) }
		closeCalls := 0
		f.app.CloseClaudeFn = func() { closeCalls++ }
		prompts := []string{}
		f.app.AskFn = func(prompt string) bool {
			prompts = append(prompts, prompt)
			return false
		}
		if code := f.app.Run([]string{"delete"}); code != 0 {
			t.Fatalf("expected cancel exit 0, got %d", code)
		}
		out := f.out.String()
		if !strings.Contains(out, "The following folders and their contents will be removed:\n"+appPath+"\n"+root) {
			t.Fatalf("unexpected delete listing %q", out)
		}
		if len(prompts) != 1 || prompts[0] != "Remove these folders?" {
			t.Fatalf("unexpected prompts %q", prompts)
		}
		if _, err := os.Stat(asarPath); err != nil {
			t.Fatalf("cancel must keep app: %v", err)
		}
		if _, err := os.Stat(filepath.Join(root, "state.json")); err != nil {
			t.Fatalf("cancel must keep root: %v", err)
		}
		if closeCalls != 0 {
			t.Fatalf("cancel must not close Claude")
		}

		// A failed download must leave the app and tracker data untouched.
		f.app.AskFn = func(string) bool { return true }
		f.app.DownloadClaudeFn = func(string, string) (*platform.DownloadClaudeResult, error) {
			return nil, errors.New("offline")
		}
		if code := f.app.Run([]string{"delete"}); code != 1 {
			t.Fatalf("expected offline delete exit 1, got %d", code)
		}
		for _, kept := range []string{asarPath, filepath.Join(root, "state.json")} {
			if _, err := os.Stat(kept); err != nil {
				t.Fatalf("failed download must keep %s: %v", kept, err)
			}
		}
		if closeCalls != 0 {
			t.Fatalf("failed download must not close Claude")
		}

		g := newFixture(t, "win32", "")
		g.env["LOCALAPPDATA"] = filepath.Join(g.home, "AppData", "Local")
		gasar := filepath.Join(g.home, "data", "app.asar")
		writeFixtureAsar(t, gasar, true)
		g.app.LocateClaudeFn = func() *locate.Install {
			return testInstall("win32", filepath.Dir(gasar), gasar, true)
		}
		g.app.AskFn = func(string) bool { return false }
		if code := g.app.Run([]string{"delete"}); code != 1 {
			t.Fatalf("expected unsafe data-dir delete exit 1, got %d", code)
		}
		if !strings.Contains(g.errOut.String(), "Claude was found in a data directory. Automatic removal is unsafe.") {
			t.Fatalf("unexpected data-dir error %q", g.errOut.String())
		}
	})

	t.Run("restore windows streams and replaces env", func(t *testing.T) {
		f := newFixture(t, "win32", "")
		streamer := &streamingRunner{}
		f.app.Runner = streamer
		f.app.Environ = func() []string {
			return []string{"PATH=/usr/bin", "CCU_MSIX=old", "HOME=" + f.home}
		}
		filePath := filepath.Join(f.home, "downloads", "Claude.msix")
		f.app.DownloadClaudeFn = func(string, string) (*platform.DownloadClaudeResult, error) {
			return &platform.DownloadClaudeResult{FilePath: filePath, Version: "2.0.1", Platform: "win32"}, nil
		}
		streamer.streamFn = func(command string, args []string, env []string, stdout, stderr io.Writer) platform.RunResult {
			_, _ = io.WriteString(stdout, "installing\n")
			_, _ = io.WriteString(stderr, "warn\n")
			return platform.RunResult{Status: 0}
		}
		if err := f.app.restoreOfficialClaude(filepath.Join(f.home, "Claude.exe"), func() {}); err != nil {
			t.Fatalf("restore failed: %v", err)
		}
		if len(streamer.streamCalls) != 1 {
			t.Fatalf("expected one stream call, got %d", len(streamer.streamCalls))
		}
		call := streamer.streamCalls[0]
		if call.command != "powershell.exe" || len(call.args) != 3 || call.args[0] != "-NoProfile" || call.args[1] != "-Command" ||
			call.args[2] != winRestoreClaude {
			t.Fatalf("unexpected powershell call %+v", call)
		}
		msixEntries := 0
		for _, entry := range call.env {
			if strings.HasPrefix(entry, "CCU_MSIX=") {
				msixEntries++
				if entry != "CCU_MSIX="+filePath {
					t.Fatalf("unexpected CCU_MSIX env %q", entry)
				}
			}
		}
		if msixEntries != 1 {
			t.Fatalf("expected exactly one CCU_MSIX entry, got %d in %q", msixEntries, call.env)
		}
		if !strings.Contains(f.out.String(), "installing") || !strings.Contains(f.errOut.String(), "warn") {
			t.Fatalf("streams not forwarded: out=%q err=%q", f.out.String(), f.errOut.String())
		}

		streamer.streamFn = func(string, []string, []string, io.Writer, io.Writer) platform.RunResult {
			return platform.RunResult{Status: 4}
		}
		err := f.app.restoreOfficialClaude(filepath.Join(f.home, "Claude.exe"), func() {})
		if err == nil || !strings.Contains(err.Error(), "Command failed: powershell.exe -NoProfile -Command") {
			t.Fatalf("expected powershell command failure, got %v", err)
		}

		nonStream := newFixture(t, "win32", "")
		nonStream.app.Environ = func() []string { return []string{"CCU_MSIX=old"} }
		nonStream.app.DownloadClaudeFn = f.app.DownloadClaudeFn
		if err := nonStream.app.restoreOfficialClaude(filepath.Join(nonStream.home, "Claude.exe"), func() {}); err != nil {
			t.Fatalf("fallback restore failed: %v", err)
		}
		if len(nonStream.runner.calls) != 1 || !strings.HasPrefix(nonStream.runner.calls[0], "powershell.exe -NoProfile -Command") {
			t.Fatalf("unexpected fallback calls %q", nonStream.runner.calls)
		}
	})

	t.Run("restore mac success and failures", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		parent := filepath.Join(f.home, "Applications")
		if err := os.MkdirAll(parent, 0o755); err != nil {
			t.Fatal(err)
		}
		appPath := filepath.Join(parent, "Claude.app")
		dlFile := filepath.Join(f.home, "downloads", "Claude.zip")
		writeTestFile(t, dlFile, []byte("zip"), 0o600)
		sourceApp := filepath.Join(f.home, "download-src", "Claude.app")
		writeTestFile(t, filepath.Join(sourceApp, "Contents", "Info.plist"), []byte("plist"), 0o644)
		version := "2.0.1"
		f.app.Runner = &recordingRunner{fn: func(command string, args []string, env []string) platform.RunResult {
			switch command {
			case "/usr/bin/ditto":
				if len(args) == 3 && args[0] == "-xk" {
					if err := update.CopyTree(sourceApp, filepath.Join(args[2], "Claude.app")); err != nil {
						return platform.RunResult{Status: -1, Error: err}
					}
				}
				return platform.RunResult{Status: 0}
			case "/usr/bin/plutil":
				if len(args) > 1 && args[0] == "-extract" && args[1] == "CFBundleShortVersionString" {
					return platform.RunResult{Status: 0, Stdout: version}
				}
				return platform.RunResult{Status: 0}
			case "/usr/bin/codesign":
				return platform.RunResult{Status: 0}
			}
			return platform.RunResult{Status: 0}
		}}
		f.app.DownloadClaudeFn = func(string, string) (*platform.DownloadClaudeResult, error) {
			return &platform.DownloadClaudeResult{FilePath: dlFile, Version: "2.0.1", Platform: "darwin"}, nil
		}
		if err := f.app.restoreOfficialClaude(appPath, func() {}); err != nil {
			t.Fatalf("mac restore failed: %v", err)
		}
		if _, err := os.Stat(filepath.Join(appPath, "Contents", "Info.plist")); err != nil {
			t.Fatalf("restored app missing: %v", err)
		}
		if _, err := os.Stat(dlFile); err != nil {
			t.Fatalf("successful restore should leave downloaded file: %v", err)
		}
		entries, err := os.ReadDir(parent)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".claude-restore-") {
				t.Fatalf("restore stage left behind: %s", entry.Name())
			}
		}

		g := newFixture(t, "darwin", "")
		gParent := filepath.Join(g.home, "Applications")
		if err := os.MkdirAll(gParent, 0o755); err != nil {
			t.Fatal(err)
		}
		gApp := filepath.Join(gParent, "Claude.app")
		gDl := filepath.Join(g.home, "downloads", "Claude.zip")
		writeTestFile(t, gDl, []byte("zip"), 0o600)
		gSource := filepath.Join(g.home, "download-src", "Claude.app")
		writeTestFile(t, filepath.Join(gSource, "Contents", "Info.plist"), []byte("plist"), 0o644)
		badVersion := "9.9.9"
		g.app.Runner = &recordingRunner{fn: func(command string, args []string, env []string) platform.RunResult {
			switch command {
			case "/usr/bin/ditto":
				if len(args) == 3 && args[0] == "-xk" {
					if err := update.CopyTree(gSource, filepath.Join(args[2], "Claude.app")); err != nil {
						return platform.RunResult{Status: -1, Error: err}
					}
				}
			case "/usr/bin/plutil":
				if len(args) > 1 && args[0] == "-extract" && args[1] == "CFBundleShortVersionString" {
					return platform.RunResult{Status: 0, Stdout: badVersion}
				}
			}
			return platform.RunResult{Status: 0}
		}}
		g.app.DownloadClaudeFn = func(string, string) (*platform.DownloadClaudeResult, error) {
			return &platform.DownloadClaudeResult{FilePath: gDl, Version: "2.0.1", Platform: "darwin"}, nil
		}
		err = g.app.restoreOfficialClaude(gApp, func() {})
		if err == nil || !strings.Contains(err.Error(), "Official Claude Desktop signature or version verification failed") {
			t.Fatalf("expected verification failure, got %v", err)
		}
		if _, statErr := os.Stat(gDl); !os.IsNotExist(statErr) {
			t.Fatalf("failed verification must remove download, stat err=%v", statErr)
		}
		if _, statErr := os.Stat(gApp); !os.IsNotExist(statErr) {
			t.Fatalf("failed restore must not install app, stat err=%v", statErr)
		}
		entries, _ = os.ReadDir(gParent)
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".claude-restore-") {
				t.Fatalf("restore stage left behind: %s", entry.Name())
			}
		}

		h := newFixture(t, "darwin", "")
		if err := os.MkdirAll(filepath.Join(h.home, "Applications"), 0o755); err != nil {
			t.Fatal(err)
		}
		existingApp := filepath.Join(h.home, "Applications", "Claude.app")
		writeTestFile(t, filepath.Join(existingApp, "marker"), []byte("keep"), 0o644)
		hDl := filepath.Join(h.home, "downloads", "Claude.zip")
		writeTestFile(t, hDl, []byte("zip"), 0o600)
		hSource := filepath.Join(h.home, "download-src", "Claude.app")
		writeTestFile(t, filepath.Join(hSource, "Contents", "Info.plist"), []byte("plist"), 0o644)
		h.app.Runner = &recordingRunner{fn: func(command string, args []string, env []string) platform.RunResult {
			if command == "/usr/bin/ditto" && len(args) == 3 && args[0] == "-xk" {
				if err := update.CopyTree(hSource, filepath.Join(args[2], "Claude.app")); err != nil {
					return platform.RunResult{Status: -1, Error: err}
				}
			}
			if command == "/usr/bin/plutil" && len(args) > 1 && args[0] == "-extract" && args[1] == "CFBundleShortVersionString" {
				return platform.RunResult{Status: 0, Stdout: "2.0.1"}
			}
			return platform.RunResult{Status: 0}
		}}
		h.app.DownloadClaudeFn = func(string, string) (*platform.DownloadClaudeResult, error) {
			return &platform.DownloadClaudeResult{FilePath: hDl, Version: "2.0.1", Platform: "darwin"}, nil
		}
		// The patched app is still in place when the swap starts, then gets replaced.
		swapped := false
		if err := h.app.restoreOfficialClaude(existingApp, func() {
			_, statErr := os.Stat(filepath.Join(existingApp, "marker"))
			swapped = statErr == nil
		}); err != nil {
			t.Fatalf("restore over existing app failed: %v", err)
		}
		if !swapped {
			t.Fatalf("expected the old app to exist until the swap")
		}
		if _, statErr := os.Stat(filepath.Join(existingApp, "Contents", "Info.plist")); statErr != nil {
			t.Fatalf("official app missing: %v", statErr)
		}
		if _, statErr := os.Stat(filepath.Join(existingApp, "marker")); !os.IsNotExist(statErr) {
			t.Fatalf("patched app must be gone, stat err=%v", statErr)
		}
	})
}

func TestLaunchClaude(t *testing.T) {
	t.Run("missing install", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		f.app.LaunchClaudeFn = nil
		if err := f.app.launchClaude(); err == nil || !strings.Contains(err.Error(), "Claude Desktop could not be located for restart") {
			t.Fatalf("unexpected error %v", err)
		}
	})

	t.Run("darwin open", func(t *testing.T) {
		f := newFixture(t, "darwin", "")
		f.app.LaunchClaudeFn = nil
		appPath := filepath.Join(f.home, "fixture", "Claude.app")
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("darwin", appPath, "", false) }
		if err := f.app.launchClaude(); err != nil {
			t.Fatalf("launch failed: %v", err)
		}
		if len(f.runner.calls) != 1 || f.runner.calls[0] != "open -a "+appPath {
			t.Fatalf("unexpected calls %q", f.runner.calls)
		}
		f.runner.fn = func(string, []string, []string) platform.RunResult { return platform.RunResult{Status: 5} }
		if err := f.app.launchClaude(); err == nil || err.Error() != "Command failed: open -a "+appPath {
			t.Fatalf("unexpected failure %v", err)
		}
	})

	t.Run("detached non-darwin", func(t *testing.T) {
		f := newFixture(t, "win32", "")
		f.app.LaunchClaudeFn = nil
		appPath := filepath.Join(f.home, "fixture", "Claude")
		asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
		f.app.LocateClaudeFn = func() *locate.Install { return testInstall("win32", appPath, asarPath, true) }

		var gotExec, gotCwd string
		f.app.LaunchDetachedFn = func(executable, cwd string) error {
			gotExec, gotCwd = executable, cwd
			return nil
		}
		if err := f.app.launchClaude(); err == nil || !strings.Contains(err.Error(), "Claude.exe was not found at "+filepath.Join(appPath, "Contents", "Claude.exe")) {
			t.Fatalf("expected missing exe, got %v", err)
		}
		writeTestFile(t, filepath.Join(appPath, "Contents", "Claude.exe"), []byte("exe"), 0o755)
		if err := f.app.launchClaude(); err != nil {
			t.Fatalf("detached launch failed: %v", err)
		}
		if gotExec != filepath.Join(appPath, "Contents", "Claude.exe") || gotCwd != filepath.Join(appPath, "Contents") {
			t.Fatalf("unexpected detached args exec=%q cwd=%q", gotExec, gotCwd)
		}
		f.app.LaunchDetachedFn = func(string, string) error { return errors.New("detach boom") }
		if err := f.app.launchClaude(); err == nil || err.Error() != "detach boom" {
			t.Fatalf("expected detach error, got %v", err)
		}
	})
}

type macBundle struct {
	appPath       string
	asarPath      string
	originalBytes []byte
	patchedBytes  []byte
	patchedHash   string
}

func setupMacBundle(t *testing.T, f *appFixture, initiallyPatched bool) *macBundle {
	t.Helper()
	appPath := filepath.Join(f.home, "fixture", "Claude.app")
	asarPath := filepath.Join(appPath, "Contents", "Resources", "app.asar")
	original := buildAsarBytes(t, false)
	patched := buildAsarBytes(t, true)
	if initiallyPatched {
		writeTestFile(t, asarPath, patched, 0o644)
	} else {
		writeTestFile(t, asarPath, original, 0o644)
	}
	writeTestFile(t, filepath.Join(appPath, "Contents", "Info.plist"), []byte("plist"), 0o644)
	writeTestFile(t, filepath.Join(appPath, "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework"), []byte{}, 0o644)
	tmpAsar := filepath.Join(t.TempDir(), "patched.asar")
	writeTestFile(t, tmpAsar, patched, 0o644)
	hash, err := platform.ComputeAsarHeaderHash(tmpAsar)
	if err != nil {
		t.Fatalf("hash patched asar: %v", err)
	}
	return &macBundle{appPath: appPath, asarPath: asarPath, originalBytes: original, patchedBytes: patched, patchedHash: hash}
}

func macInstallRunner(patchedHash, version string) func(string, []string, []string) platform.RunResult {
	return func(command string, args []string, env []string) platform.RunResult {
		switch command {
		case "/usr/bin/ditto":
			if len(args) == 2 {
				if err := update.CopyTree(args[0], args[1]); err != nil {
					return platform.RunResult{Status: -1, Error: err}
				}
			}
			return platform.RunResult{Status: 0}
		case "/usr/libexec/PlistBuddy":
			for _, arg := range args {
				if strings.Contains(arg, "Print :CFBundleIdentifier") {
					return platform.RunResult{Status: 0, Stdout: "com.anthropic.claudefordesktop"}
				}
			}
			for _, arg := range args {
				if strings.Contains(arg, "Print ") {
					return platform.RunResult{Status: 0, Stdout: patchedHash}
				}
			}
			return platform.RunResult{Status: 0}
		case "/usr/bin/plutil":
			if len(args) >= 2 && args[0] == "-extract" {
				if args[1] == "CFBundleShortVersionString" {
					return platform.RunResult{Status: 0, Stdout: version}
				}
				if args[1] == "ElectronAsarIntegrity" {
					return platform.RunResult{Status: 0, Stdout: `{"Resources/app.asar":{"hash":"` + patchedHash + `"}}`}
				}
			}
			return platform.RunResult{Status: 0}
		default:
			return platform.RunResult{Status: 0}
		}
	}
}

func wireMacInstallPatch(f *appFixture, bundle *macBundle) {
	f.app.PatchAsarFn = func(asarPath, extensionDir string, opts patch.Options) (*patch.PatchResult, error) {
		if err := os.WriteFile(asarPath, bundle.patchedBytes, 0o644); err != nil {
			return nil, err
		}
		return &patch.PatchResult{AsarPath: asarPath, AlreadyPatched: false}, nil
	}
}

func TestMacInstallDesktopSelfTestRollback(t *testing.T) {
	sourceDir := materializePayload(t)
	f := newFixture(t, "darwin", sourceDir)
	bundle := setupMacBundle(t, f, false)
	f.runner.fn = macInstallRunner(bundle.patchedHash, "1.2.3")
	wireMacInstallPatch(f, bundle)
	var runtimeRoot string
	f.app.InstallUserRuntimeFn = func(extensionDir string, opts patch.UserRuntimeOptions) error {
		runtimeRoot = opts.Root
		return nil
	}
	runtimeDir := filepath.Join(f.home, "isolated-runtime")
	selfTestPath := ""
	err := f.app.installMacDesktop(sourceDir, InstallOptions{
		AppPath:    bundle.appPath,
		RuntimeDir: runtimeDir,
		SelfTestFn: func(appPath string) platform.LaunchSelfTestResult {
			selfTestPath = appPath
			return platform.LaunchSelfTestResult{OK: false, Log: "selftest boom"}
		},
	})
	if err == nil {
		t.Fatal("expected self-test failure")
	}
	for _, want := range []string{
		"Claude Desktop failed its launch self-test.",
		"rolled back to your previous Claude.app.",
		"Crash evidence: " + filepath.Join(f.home, "ccu-install-crash.log"),
	} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("error missing %q: %v", want, err.Error())
		}
	}
	if selfTestPath != bundle.appPath {
		t.Fatalf("self-test path %q want %q", selfTestPath, bundle.appPath)
	}
	if runtimeRoot != runtimeDir {
		t.Fatalf("runtime root %q want %q", runtimeRoot, runtimeDir)
	}
	got, readErr := os.ReadFile(bundle.asarPath)
	if readErr != nil || !bytes.Equal(got, bundle.originalBytes) {
		t.Fatalf("expected original asar restored, err=%v", readErr)
	}
	evidence, readErr := os.ReadFile(filepath.Join(f.home, "ccu-install-crash.log"))
	if readErr != nil {
		t.Fatalf("crash evidence missing: %v", readErr)
	}
	if !strings.Contains(string(evidence), "selftest boom") {
		t.Fatalf("crash evidence missing self-test log: %q", string(evidence))
	}
}

func TestRunHealCLIEndToEndRollbackAndSuccess(t *testing.T) {
	sourceDir := materializePayload(t)
	cases := []struct {
		name      string
		forceFail string
		exitCode  int
		patched   bool
		logWant   string
		errWant   string
		outWant   string
	}{
		{
			name:      "success",
			forceFail: "",
			exitCode:  0,
			patched:   true,
			logWant:   "Heal succeeded at",
			outWant:   "[notify suppressed] Claude Count Usage: Usage counter restored after a Claude update",
		},
		{
			name:      "static verification rollback",
			forceFail: "plist-integrity",
			exitCode:  1,
			patched:   false,
			logWant:   "macOS heal static verification failed (plist-integrity)",
			errWant:   "macOS heal static verification failed (plist-integrity):",
			outWant:   "[notify suppressed] Claude Count Usage: Usage counter could not be restored; Claude was left unchanged",
		},
		{
			name:      "marker rollback",
			forceFail: "marker",
			exitCode:  1,
			patched:   false,
			logWant:   "macOS heal static verification failed (marker)",
			errWant:   "macOS heal static verification failed (marker):",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newFixture(t, "darwin", sourceDir)
			bundle := setupMacBundle(t, f, false)
			f.runner.fn = macInstallRunner(bundle.patchedHash, "1.2.3")
			wireMacInstallPatch(f, bundle)
			runtimeDir := filepath.Join(f.home, "isolated-runtime")
			f.env["CCU_RUNTIME_DIR"] = runtimeDir
			f.env["CCU_ASSUME_NOT_RUNNING"] = "1"
			f.env["CCU_SKIP_VERSION_CHECK"] = "0"
			if c.forceFail != "" {
				f.env["CCU_FORCE_VERIFY_FAIL"] = c.forceFail
			}
			f.app.ResolveInstallFn = func() *locate.Install {
				return testInstall("darwin", bundle.appPath, bundle.asarPath, false)
			}
			var runtimeRoot string
			f.app.InstallUserRuntimeFn = func(extensionDir string, opts patch.UserRuntimeOptions) error {
				runtimeRoot = opts.Root
				return nil
			}

			code := f.app.Run([]string{"--heal", "--app-path", bundle.appPath})
			if code != c.exitCode {
				t.Fatalf("exit code %d want %d (out=%q err=%q)", code, c.exitCode, f.out.String(), f.errOut.String())
			}
			if runtimeRoot != runtimeDir {
				t.Fatalf("runtime root %q want %q", runtimeRoot, runtimeDir)
			}
			if f.env["CCU_SKIP_VERSION_CHECK"] != "0" {
				t.Fatalf("CCU_SKIP_VERSION_CHECK not restored: %q", f.env["CCU_SKIP_VERSION_CHECK"])
			}
			got, err := os.ReadFile(bundle.asarPath)
			if err != nil {
				t.Fatal(err)
			}
			if c.patched && !bytes.Equal(got, bundle.patchedBytes) {
				t.Fatal("expected app.asar to be patched")
			}
			if !c.patched && !bytes.Equal(got, bundle.originalBytes) {
				t.Fatal("expected app.asar to be rolled back to original bytes")
			}
			logData, err := os.ReadFile(filepath.Join(runtimeDir, "logs", "heal.log"))
			if err != nil {
				t.Fatalf("heal.log missing: %v", err)
			}
			if !strings.Contains(string(logData), c.logWant) {
				t.Fatalf("heal.log missing %q:\n%s", c.logWant, string(logData))
			}
			if c.errWant != "" && !strings.Contains(f.errOut.String(), c.errWant) {
				t.Fatalf("stderr missing %q: %q", c.errWant, f.errOut.String())
			}
			if c.outWant != "" && !strings.Contains(f.out.String(), c.outWant) {
				t.Fatalf("stdout missing %q: %q", c.outWant, f.out.String())
			}
			if _, err := os.Stat(filepath.Join(runtimeDir, "heal.lock")); !os.IsNotExist(err) {
				t.Fatalf("heal lock should be released, stat err=%v", err)
			}
		})
	}
}

func TestFinalizeMacHealInstallDirect(t *testing.T) {
	makeStage := func(t *testing.T) (string, string, string) {
		t.Helper()
		stage := t.TempDir()
		appPath := filepath.Join(stage, "Claude.app")
		writeTestFile(t, filepath.Join(appPath, "marker"), []byte("new"), 0o644)
		previous := filepath.Join(stage, "previous.app")
		return stage, appPath, previous
	}

	t.Run("success calls cleanup and notify", func(t *testing.T) {
		stage, appPath, previous := makeStage(t)
		cleaned := ""
		notifyTitle, notifyMessage := "", ""
		runLog := []string{}
		err := (&App{}).finalizeMacHealInstall(finalizeMacHealOptions{
			AppPath:  appPath,
			AsarPath: filepath.Join(appPath, "Contents", "Resources", "app.asar"),
			Previous: previous,
			Stage:    stage,
			Exists:   false,
			CheckPatchFn: func(string, string) asar.CheckResult {
				return asar.CheckResult{State: "patched"}
			},
			ReadPlistHashFn: func(string) string { return "ABC" },
			ComputeHashFn:   func(string) (string, error) { return "abc", nil },
			CodesignFn:      func(string) platform.RunResult { return platform.RunResult{Status: 0} },
			CleanupFn:       func(path string) { cleaned = path },
			NotifyFn: func(title, message string) {
				notifyTitle, notifyMessage = title, message
			},
			LogError: func(message string) { runLog = append(runLog, message) },
		})
		if err != nil {
			t.Fatalf("finalize failed: %v", err)
		}
		if cleaned != appPath || notifyTitle != notifyTitle || notifyTitle != "Claude Count Usage" || notifyMessage != notifyRestored {
			t.Fatalf("cleanup=%q notify=%q/%q", cleaned, notifyTitle, notifyMessage)
		}
		if len(runLog) != 0 {
			t.Fatalf("unexpected LogError calls: %q", runLog)
		}
	})

	t.Run("failure rolls back previous app", func(t *testing.T) {
		stage, appPath, previous := makeStage(t)
		writeTestFile(t, filepath.Join(previous, "marker"), []byte("old"), 0o644)
		var logged []string
		var notifyTitle, notifyMessage string
		err := (&App{}).finalizeMacHealInstall(finalizeMacHealOptions{
			AppPath:  appPath,
			AsarPath: filepath.Join(appPath, "Contents", "Resources", "app.asar"),
			Previous: previous,
			Stage:    stage,
			Exists:   true,
			CheckPatchFn: func(string, string) asar.CheckResult {
				return asar.CheckResult{State: "unpatched", Details: "no marker"}
			},
			LogError: func(message string) { logged = append(logged, message) },
			NotifyFn: func(title, message string) { notifyTitle, notifyMessage = title, message },
		})
		if err == nil || err.Error() != "macOS heal static verification failed (marker). Rolled back." {
			t.Fatalf("unexpected error %v", err)
		}
		got, readErr := os.ReadFile(filepath.Join(appPath, "marker"))
		if readErr != nil || string(got) != "old" {
			t.Fatalf("previous app not restored: %q err=%v", string(got), readErr)
		}
		if data, readErr := os.ReadFile(filepath.Join(stage, "failed.app", "marker")); readErr != nil || string(data) != "new" {
			t.Fatalf("failed app not moved to failed.app: %q err=%v", string(data), readErr)
		}
		if len(logged) != 1 || !strings.Contains(logged[0], "failed (marker): checkPatch returned unpatched: no marker") {
			t.Fatalf("unexpected LogError %q", logged)
		}
		if notifyTitle != "Claude Count Usage" || notifyMessage != notifyFailed {
			t.Fatalf("unexpected notify %q/%q", notifyTitle, notifyMessage)
		}
	})

	t.Run("failure plist integrity and codesign without previous", func(t *testing.T) {
		stage, appPath, previous := makeStage(t)
		var logged []string
		err := (&App{}).finalizeMacHealInstall(finalizeMacHealOptions{
			AppPath:  appPath,
			AsarPath: filepath.Join(appPath, "Contents", "Resources", "app.asar"),
			Previous: previous,
			Stage:    stage,
			Exists:   false,
			CheckPatchFn: func(string, string) asar.CheckResult {
				return asar.CheckResult{State: "patched"}
			},
			ReadPlistHashFn: func(string) string { return "" },
			ComputeHashFn:   func(string) (string, error) { return "abc", nil },
			CodesignFn:      func(string) platform.RunResult { return platform.RunResult{Status: 0} },
			LogError:        func(message string) { logged = append(logged, message) },
		})
		if err == nil || err.Error() != "macOS heal static verification failed (plist-integrity). Rolled back." {
			t.Fatalf("unexpected plist error %v", err)
		}
		if _, statErr := os.Stat(appPath); !os.IsNotExist(statErr) {
			t.Fatalf("app should be moved away, stat err=%v", statErr)
		}
		if _, statErr := os.Stat(filepath.Join(stage, "failed.app")); statErr != nil {
			t.Fatalf("failed.app missing: %v", statErr)
		}
		if len(logged) != 1 || !regexp.MustCompile(`failed \(plist-integrity\): Info\.plist ElectronAsarIntegrity \(missing\) does not match ASAR header hash \(abc\)`).MatchString(logged[0]) {
			t.Fatalf("unexpected log %q", logged)
		}

		stage2, appPath2, previous2 := makeStage(t)
		logged = nil
		err = (&App{}).finalizeMacHealInstall(finalizeMacHealOptions{
			AppPath:  appPath2,
			AsarPath: filepath.Join(appPath2, "Contents", "Resources", "app.asar"),
			Previous: previous2,
			Stage:    stage2,
			Exists:   false,
			CheckPatchFn: func(string, string) asar.CheckResult {
				return asar.CheckResult{State: "patched"}
			},
			ReadPlistHashFn: func(string) string { return "ABC" },
			ComputeHashFn:   func(string) (string, error) { return "abc", nil },
			CodesignFn:      func(string) platform.RunResult { return platform.RunResult{Status: 2} },
			LogError:        func(message string) { logged = append(logged, message) },
		})
		if err == nil || err.Error() != "macOS heal static verification failed (codesign). Rolled back." {
			t.Fatalf("unexpected codesign error %v", err)
		}
		if len(logged) != 1 || !strings.Contains(logged[0], "codesign --verify --deep --strict exited with status 2") {
			t.Fatalf("unexpected codesign log %q", logged)
		}
	})
}
