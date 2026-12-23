package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/heal"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
	"github.com/abdullah-alhar/claude-count-usage/internal/update"
)

const (
	notifyTitle    = "Claude Count Usage"
	notifyRestored = "Usage counter restored after a Claude update"
	notifyFailed   = "Usage counter could not be restored; Claude was left unchanged"
)

// InstallOptions mirrors the options object passed to installMacDesktop/cmdInstall/cmdPatch.
type InstallOptions struct {
	WithHeal          bool
	AllowUntestedHeal bool
	PrintOnly         bool
	HealMode          bool
	Quiet             bool
	AppPath           string
	RuntimeDir        string
	NotifyLogger      func(level, message string)
	ForceVerifyFail   string
	IsClaudeRunning   func(healMode bool, logger func(string)) bool
	CheckPatchFn      func(asarPath, expected string) asar.CheckResult
	ReadPlistHashFn   func(appPath string) string
	CodesignFn        func(appPath string) platform.RunResult
	ComputeHashFn     func(asarPath string) (string, error)
	NotifyFn          func(title, message string)
	CleanupFn         func(appPath string)
	SelfTestFn        func(appPath string) platform.LaunchSelfTestResult
	PatchVersion      string
	OnUpdateProgress  func(update.Progress)
}

type finalizeMacHealOptions struct {
	AppPath              string
	AsarPath             string
	Previous             string
	Stage                string
	Exists               bool
	ExpectedPatchVersion string
	CheckPatchFn         func(asarPath, expected string) asar.CheckResult
	ReadPlistHashFn      func(appPath string) string
	ComputeHashFn        func(asarPath string) (string, error)
	CodesignFn           func(appPath string) platform.RunResult
	NotifyFn             func(title, message string)
	CleanupFn            func(appPath string)
	LogError             func(message string)
}

func (a *App) cmdInstall(extensionDir string, options InstallOptions) error {
	if options.PrintOnly {
		if options.WithHeal {
			_, err := a.enableHealScheduler(true, false, options.AllowUntestedHeal)
			return err
		}
		return nil
	}
	healMode := options.HealMode
	checkRunning := options.IsClaudeRunning
	if checkRunning == nil {
		checkRunning = a.isClaudeRunning
	}
	if a.Platform == "darwin" {
		if err := a.installMacDesktop(extensionDir, options); err != nil {
			return err
		}
		if options.WithHeal {
			if _, err := a.enableHealScheduler(false, false, options.AllowUntestedHeal); err != nil {
				return err
			}
		}
		return nil
	}
	if healMode {
		if checkRunning(true, nil) {
			return &patch.ClaudeRunningError{}
		}
	} else {
		a.closeRunningClaude()
	}
	install := a.locateClaude()
	if healMode && (install == nil || install.Protected) {
		return errors.New("scheduled repair requires an existing writable installation")
	}
	if install != nil && install.Platform == "win32" && install.Protected {
		a.println("Detected MSIX installation in WindowsApps (protected by system permissions).")
		a.println("Setting up editable portable Claude Desktop in AppData...")
		portableDir := filepath.Join(a.Home, "AppData", "Local", "ClaudeDesktopInjector", "Claude")
		copied := false
		func() {
			defer func() { _ = recover() }()
			if pathExists(portableDir) {
				_ = os.RemoveAll(portableDir)
			}
			if err := os.MkdirAll(portableDir, 0o777); err != nil {
				return
			}
			if err := update.CopyTree(install.AppPath, portableDir); err != nil {
				return
			}
			if locate.FindAsarUnder(locate.OSFS{}, portableDir, 4, "win32") != "" {
				copied = true
				a.println("Copied Claude files to: " + portableDir)
			}
		}()
		if !copied {
			a.println("Fetching official installer directly from Anthropic...")
			dl, err := a.downloadClaude("", "")
			if err != nil {
				return err
			}
			if _, err := a.installDownloadedClaude(dl.FilePath); err != nil {
				return err
			}
		}
		install = a.locateClaude()
		if install == nil || install.Protected {
			return errors.New("Failed to set up editable Claude Desktop installation")
		}
	}
	if install == nil {
		a.println("Claude Desktop not detected (or repairing bundle)...")
		a.println("Fetching official installer directly from Anthropic...")
		dl, err := a.downloadClaude("", "")
		if err != nil {
			return err
		}
		appPath, err := a.installDownloadedClaude(dl.FilePath)
		if err != nil {
			return err
		}
		a.println("Installed Claude Desktop to: " + appPath)
		install = a.locateClaude()
		if install == nil {
			return errors.New("Failed to locate Claude Desktop after installation")
		}
	} else {
		a.println("Found Claude Desktop at: " + install.AppPath)
	}

	a.println("Patching " + install.AsarPath + " ...")
	patchResult, err := a.patchAsar(install.AsarPath, extensionDir, patch.Options{
		RuntimeDir:      options.RuntimeDir,
		HealMode:        healMode,
		SourceDir:       a.SourceDir,
		Platform:        a.Platform,
		Home:            a.Home,
		Env:             a.getenv,
		Log:             a.logf(),
		IsClaudeRunning: func() bool { return checkRunning(true, nil) },
	})
	if err != nil {
		return err
	}
	var healHelpers []patch.HealHelper
	// A native agent can outlive the embedded runtime. Preserve the installed
	// scripts so a scheduled repair cannot roll back a signed in-app update.
	if healMode && a.NativeAgent == "" {
		healHelpers, err = patch.ReadHealRuntimeHelpers(a.SourceDir)
		if err != nil {
			return err
		}
	}
	if err := a.installUserRuntime(extensionDir, patch.UserRuntimeOptions{
		Root:        a.ccuRoot(),
		HealHelpers: healHelpers,
		Log:         a.logf(),
	}); err != nil {
		return err
	}
	a.clearServiceWorkerCache()

	if install.Platform == "win32" {
		if !patchResult.AlreadyPatched {
			if err := platform.UpdateWindowsExeIntegrityWithHooks(install.AppPath, install.AsarPath, platform.WindowsExeIntegrityOptions{
				HealMode:     healMode,
				CheckRunning: func() bool { return checkRunning(true, nil) },
				CloseRunning: a.closeRunningClaude,
				Platform:     "win32",
				Logf:         a.logf(),
			}); err != nil {
				return err
			}
		}
		if !healMode {
			platform.SetupWindowsShortcuts(install.AppPath, a.Home, a.getenv, a.runner(), "win32", a.logf())
		}
	}
	if !patch.IsAsarPatched(install.AsarPath) {
		return fmt.Errorf("Verification failed: %s does not contain the injection marker after patching.", install.AsarPath)
	}
	if options.WithHeal {
		if _, err := a.enableHealScheduler(false, false, options.AllowUntestedHeal); err != nil {
			return err
		}
	}
	if install.Platform != "darwin" {
		a.println("\n Claude Count Usage installed successfully into Claude Desktop!")
	}
	return nil
}

func (a *App) cmdPatch(extensionDir string, options InstallOptions) error {
	if options.PrintOnly {
		if options.WithHeal {
			_, err := a.enableHealScheduler(true, false, options.AllowUntestedHeal)
			return err
		}
		return nil
	}
	if a.Platform == "darwin" {
		if err := a.installMacDesktop(extensionDir, InstallOptions{}); err != nil {
			return err
		}
		if options.WithHeal {
			if _, err := a.enableHealScheduler(false, false, options.AllowUntestedHeal); err != nil {
				return err
			}
		}
		return nil
	}
	a.closeRunningClaude()
	install := a.locateClaude()
	if install == nil {
		return errors.New(`Claude Desktop not found. Use "install" to automatically download and install it.`)
	}
	if install.Protected {
		return errors.New("Open the standard installer to set up an editable Claude Desktop installation.")
	}
	patchResult, err := a.patchAsar(install.AsarPath, extensionDir, patch.Options{
		SourceDir: a.SourceDir,
		Platform:  a.Platform,
		Home:      a.Home,
		Env:       a.getenv,
		Log:       a.logf(),
	})
	if err != nil {
		return err
	}
	if err := a.installUserRuntime(extensionDir, patch.UserRuntimeOptions{Root: a.ccuRoot(), Log: a.logf()}); err != nil {
		return err
	}
	a.clearServiceWorkerCache()
	if install.Platform == "win32" {
		if !patchResult.AlreadyPatched {
			if err := platform.UpdateWindowsExeIntegrityWithHooks(install.AppPath, install.AsarPath, platform.WindowsExeIntegrityOptions{
				HealMode:     false,
				CloseRunning: a.closeRunningClaude,
				Platform:     "win32",
				Logf:         a.logf(),
			}); err != nil {
				return err
			}
		}
		platform.SetupWindowsShortcuts(install.AppPath, a.Home, a.getenv, a.runner(), "win32", a.logf())
	}
	if !patch.IsAsarPatched(install.AsarPath) {
		return fmt.Errorf("Verification failed: %s does not contain the injection marker after patching.", install.AsarPath)
	}
	if options.WithHeal {
		if _, err := a.enableHealScheduler(false, false, options.AllowUntestedHeal); err != nil {
			return err
		}
	}
	if install.Platform != "darwin" {
		a.println("Patched successfully.")
	}
	return nil
}

func macAppPaths(home string) []string {
	return []string{"/Applications/Claude.app", filepath.Join(home, "Applications", "Claude.app")}
}

func writeAccessibleDir(dir string) bool {
	f, err := os.CreateTemp(dir, ".ccu-write-check-")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

func runChecked(run platform.Runner, command string, args []string) error {
	res := run.Run(command, args, nil)
	if res.Error != nil {
		return res.Error
	}
	if res.Status != 0 {
		if strings.TrimSpace(res.Stderr) != "" {
			return fmt.Errorf("Command failed: %s %s\n%s", command, strings.Join(args, " "), strings.TrimSpace(res.Stderr))
		}
		return fmt.Errorf("Command failed: %s %s", command, strings.Join(args, " "))
	}
	return nil
}

func (a *App) installMacDesktop(extensionDir string, options InstallOptions) error {
	healMode := options.HealMode
	checkRunning := options.IsClaudeRunning
	if checkRunning == nil {
		checkRunning = a.isClaudeRunning
	}
	if healMode && checkRunning(true, nil) {
		return &patch.ClaudeRunningError{}
	}
	appPathOverride := options.AppPath
	redirected := appPathOverride != ""
	skipVersionCheck := a.getenv("CCU_SKIP_VERSION_CHECK") == "1" || healMode || redirected

	appPath := appPathOverride
	if appPath == "" {
		for _, candidate := range macAppPaths(a.Home) {
			if pathExists(candidate) {
				appPath = candidate
				break
			}
		}
	}
	if appPath == "" {
		if skipVersionCheck {
			return errors.New("No existing Claude Desktop found. This installer patches the installed app and does not download one.")
		}
		if writeAccessibleDir("/Applications") {
			appPath = "/Applications/Claude.app"
		} else {
			appPath = filepath.Join(a.Home, "Applications", "Claude.app")
		}
	}
	if redirected && !pathExists(appPath) {
		return fmt.Errorf("Target app bundle not found at %s", appPath)
	}

	releaseURL, releaseVersion := "", ""
	if !skipVersionCheck {
		var err error
		releaseURL, releaseVersion, err = a.getMacRelease()
		if err != nil {
			return err
		}
	}
	parent := filepath.Dir(appPath)
	if err := os.MkdirAll(parent, 0o777); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(parent, ".claude-count-install-")
	if err != nil {
		return err
	}
	candidate := filepath.Join(stage, "Claude.app")
	previous := filepath.Join(stage, "previous.app")
	asarRelative := filepath.Join("Contents", "Resources", "app.asar")
	official := platform.AnthropicSignature + ` and identifier "com.anthropic.claudefordesktop"`
	exists := pathExists(appPath)
	defer func() {
		if !pathExists(previous) {
			_ = os.RemoveAll(stage)
		}
	}()

	if exists {
		if err := platform.CheckMacBundleOwner(appPath); err != nil {
			return err
		}
	}
	version := ""
	if exists {
		version = platform.MacVersion(appPath, a.runner())
	}
	asarPath := filepath.Join(appPath, asarRelative)
	patched := exists && patch.IsAsarPatched(asarPath)
	healthy := false
	if exists && platform.HasSignedMacUpdater(appPath, a.runner()) {
		if patched {
			res := a.runner().Run("codesign", []string{"--verify", "--deep", "--strict", appPath}, nil)
			healthy = res.Error == nil && res.Status == 0
		} else {
			healthy = platform.SignedByAnthropic(appPath, a.runner(), official)
		}
	}
	action := "reuse"
	if !skipVersionCheck {
		action, err = platform.MacInstallAction(version, releaseVersion, healthy)
		if err != nil {
			return err
		}
	}
	installedDisplay := version
	if installedDisplay == "" {
		installedDisplay = "not found"
	}
	if skipVersionCheck {
		a.println(fmt.Sprintf("Claude Desktop: using installed %s (version check skipped).", installedDisplay))
	} else {
		a.println(fmt.Sprintf("Claude Desktop: installed %s, official release %s.", installedDisplay, releaseVersion))
	}
	if action == "download" {
		dl, err := a.downloadClaude(releaseURL, releaseVersion)
		if err != nil {
			return err
		}
		if err := runChecked(a.runner(), "/usr/bin/ditto", []string{"-xk", dl.FilePath, stage}); err != nil {
			return err
		}
		if platform.MacVersion(candidate, a.runner()) != releaseVersion ||
			!platform.SignedByAnthropic(candidate, a.runner(), official) ||
			!platform.HasSignedMacUpdater(candidate, a.runner()) {
			_ = os.Remove(dl.FilePath)
			return errors.New("Downloaded Claude Desktop failed version or signature verification. Existing app was not replaced.")
		}
	} else {
		a.println("Using the installed Claude Desktop build; no Desktop download needed.")
		if err := runChecked(a.runner(), "/usr/bin/ditto", []string{appPath, candidate}); err != nil {
			return err
		}
	}
	candidateAsar := filepath.Join(candidate, asarRelative)
	patchResult, err := a.patchAsar(candidateAsar, extensionDir, patch.Options{
		RuntimeDir:      options.RuntimeDir,
		HealMode:        healMode,
		SourceDir:       a.SourceDir,
		Platform:        a.Platform,
		Home:            a.Home,
		Env:             a.getenv,
		Log:             a.logf(),
		IsClaudeRunning: func() bool { return checkRunning(true, nil) },
	})
	if err != nil {
		return err
	}
	if !patchResult.AlreadyPatched {
		oldHash, err := platform.UpdateInfoPlistHash(candidate, candidateAsar, a.runner(), a.logf())
		if err != nil {
			return err
		}
		if err := platform.PatchElectronIntegrityDigestUnchecked(candidate, oldHash, nil, a.runner(), a.logf()); err != nil {
			return err
		}
		if err := platform.SignMacNative(candidate, a.runner(), a.logf()); err != nil {
			return err
		}
	}
	if !patch.IsAsarPatched(candidateAsar) {
		return errors.New("Tracker bootstrap verification failed.")
	}
	if healMode {
		if checkRunning(true, nil) {
			return &patch.ClaudeRunningError{}
		}
	} else {
		a.closeRunningClaude()
		if checkRunning(false, nil) {
			return errors.New("Claude Desktop is still running after a force quit. Quit it manually and run the installer again.")
		}
	}
	if (exists && platform.MacVersion(appPath, a.runner()) != version) || exists != pathExists(appPath) {
		return errors.New("Claude Desktop changed during installation; run the installer again.")
	}
	if !patchResult.AlreadyPatched {
		if exists {
			if err := os.Rename(appPath, previous); err != nil {
				return err
			}
		}
		if err := os.Rename(candidate, appPath); err != nil {
			if exists {
				_ = os.Rename(previous, appPath)
			}
			return err
		}
	}
	var healHelpers []patch.HealHelper
	// A native agent can outlive the embedded runtime. Preserve the installed
	// scripts so a scheduled repair cannot roll back a signed in-app update.
	if healMode && a.NativeAgent == "" {
		healHelpers, err = patch.ReadHealRuntimeHelpers(a.SourceDir)
		if err != nil {
			if !patchResult.AlreadyPatched {
				_ = os.Rename(appPath, candidate)
				if exists {
					_ = os.Rename(previous, appPath)
				}
			}
			return err
		}
	}
	runtimeRoot := options.RuntimeDir
	if runtimeRoot == "" {
		runtimeRoot = a.ccuRoot()
	}
	if err := a.installUserRuntime(extensionDir, patch.UserRuntimeOptions{
		Root:        runtimeRoot,
		HealHelpers: healHelpers,
		Log:         a.logf(),
	}); err != nil {
		if !patchResult.AlreadyPatched {
			_ = os.Rename(appPath, candidate)
			if exists {
				_ = os.Rename(previous, appPath)
			}
		}
		return err
	}
	if redirected {
		a.println("Skipping Service Worker cache clear (--app-path mode).")
	} else {
		a.clearServiceWorkerCache()
	}
	if !patchResult.AlreadyPatched {
		if healMode {
			forceFail := ""
			if redirected {
				forceFail = options.ForceVerifyFail
			}
			notifyFn := options.NotifyFn
			if notified := redirected; notified {
				notifyFn = func(title, message string) {
					line := fmt.Sprintf("[notify suppressed] %s: %s", title, message)
					if options.NotifyLogger != nil {
						options.NotifyLogger("info", line)
					}
					a.println(line)
				}
			} else if notifyFn == nil {
				notifyFn = func(title, message string) {
					heal.Notify(title, message, a.Platform, a.runner())
				}
			}
			cleanupFn := options.CleanupFn
			if redirected {
				cleanupFn = func(string) {
					a.println("Skipping macOS leftovers/LaunchAgent cleanup (--app-path mode).")
				}
			} else if cleanupFn == nil {
				cleanupFn = func(path string) {
					platform.CleanupMacLeftovers(path, a.Home, a.runner(), a.logf())
				}
			}
			checkPatchFn := options.CheckPatchFn
			if forceFail == "marker" {
				checkPatchFn = func(asarPath, expected string) asar.CheckResult {
					return asar.CheckResult{State: "stale", Details: "forced failure via CCU_FORCE_VERIFY_FAIL=marker"}
				}
			} else if checkPatchFn == nil {
				checkPatchFn = a.checkPatch
			}
			readPlistHashFn := options.ReadPlistHashFn
			if forceFail == "plist-integrity" {
				readPlistHashFn = func(string) string { return strings.Repeat("0", 64) }
			} else if readPlistHashFn == nil {
				readPlistHashFn = func(path string) string { return platform.ReadInfoPlistHash(path, a.runner()) }
			}
			codesignFn := options.CodesignFn
			if forceFail == "codesign" {
				codesignFn = func(string) platform.RunResult { return platform.RunResult{Status: 1} }
			} else if codesignFn == nil {
				codesignFn = func(target string) platform.RunResult {
					return a.runner().Run("codesign", []string{"--verify", "--deep", "--strict", target}, nil)
				}
			}
			computeHashFn := options.ComputeHashFn
			if computeHashFn == nil {
				computeHashFn = platform.ComputeAsarHeaderHash
			}
			expectedPatchVersion := options.PatchVersion
			if expectedPatchVersion == "" {
				expectedPatchVersion = asar.PatchVersion
			}
			if err := a.finalizeMacHealInstall(finalizeMacHealOptions{
				AppPath:              appPath,
				AsarPath:             filepath.Join(appPath, asarRelative),
				Previous:             previous,
				Stage:                stage,
				Exists:               exists,
				ExpectedPatchVersion: expectedPatchVersion,
				CheckPatchFn:         checkPatchFn,
				ReadPlistHashFn:      readPlistHashFn,
				ComputeHashFn:        computeHashFn,
				CodesignFn:           codesignFn,
				NotifyFn:             notifyFn,
				CleanupFn:            cleanupFn,
				LogError: func(msg string) {
					if options.NotifyLogger != nil {
						options.NotifyLogger("error", msg)
					}
					a.errorLine(msg)
				},
			}); err != nil {
				return err
			}
		} else {
			testLaunch := options.SelfTestFn
			if testLaunch == nil {
				testLaunch = a.selfTest
			}
			selfTest := testLaunch(appPath)
			if !selfTest.OK {
				failedApp := filepath.Join(stage, "failed.app")
				_ = os.Rename(appPath, failedApp)
				if exists {
					_ = os.Rename(previous, appPath)
				}
				evidencePath := platform.SaveCrashEvidence(failedApp, selfTest.Log, a.Home, a.runner(), a.now)
				suffix := ""
				if exists {
					suffix = " to your previous Claude.app"
				}
				return fmt.Errorf("Claude Desktop failed its launch self-test. The install was rolled back%s. Crash evidence: %s", suffix, evidencePath)
			}
			platform.CleanupMacLeftovers(appPath, a.Home, a.runner(), a.logf())
		}
	}
	if pathExists(previous) {
		_ = os.RemoveAll(previous)
	}
	extensionVersion, ok := patch.ReadExtensionVersion(extensionDir)
	if !ok {
		extensionVersion = "null"
	}
	a.println(fmt.Sprintf("Claude Count %s installed in %s.", extensionVersion, appPath))
	return nil
}

func (a *App) finalizeMacHealInstall(options finalizeMacHealOptions) error {
	staticCheck := platform.VerifyMacHealStatic(
		options.AppPath,
		options.AsarPath,
		options.ExpectedPatchVersion,
		options.CheckPatchFn,
		options.ReadPlistHashFn,
		options.ComputeHashFn,
		options.CodesignFn,
	)
	if !staticCheck.OK {
		failedApp := filepath.Join(options.Stage, "failed.app")
		if err := os.Rename(options.AppPath, failedApp); err != nil {
			return err
		}
		if options.Exists {
			if err := os.Rename(options.Previous, options.AppPath); err != nil {
				return err
			}
		}
		if options.LogError != nil {
			options.LogError(fmt.Sprintf("macOS heal static verification failed (%s): %s", staticCheck.FailedCheck, staticCheck.Reason))
		}
		if options.NotifyFn != nil {
			options.NotifyFn(notifyTitle, notifyFailed)
		}
		return fmt.Errorf("macOS heal static verification failed (%s). Rolled back.", staticCheck.FailedCheck)
	}
	if options.CleanupFn != nil {
		options.CleanupFn(options.AppPath)
	}
	if options.NotifyFn != nil {
		options.NotifyFn(notifyTitle, notifyRestored)
	}
	return nil
}

func (a *App) cmdUnpatch() error {
	a.closeRunningClaude()
	install := a.locateClaude()
	if install == nil {
		return errors.New("Claude Desktop not found.")
	}
	if install.Platform == "darwin" {
		if err := platform.CheckMacBundleAccess(install.AppPath, install.AsarPath); err != nil {
			return err
		}
	}
	if err := patch.UnpatchAsar(install.AsarPath, patch.Options{
		Platform: a.Platform,
		Home:     a.Home,
		Env:      a.getenv,
		Log:      a.logf(),
	}); err != nil {
		return err
	}
	a.clearServiceWorkerCache()
	a.unregisterHealScheduler()
	_ = os.RemoveAll(a.ccuRoot())
	if install.Platform == "darwin" {
		platform.CleanupMacLeftovers(install.AppPath, a.Home, a.runner(), a.logf())
		if _, err := platform.UpdateInfoPlistHash(install.AppPath, install.AsarPath, a.runner(), a.logf()); err != nil {
			return err
		}
		if err := platform.SignMac(install.AppPath, a.runner(), a.logf()); err != nil {
			return err
		}
	}
	if install.Platform != "darwin" {
		a.println("Unpatched and restored original Claude Desktop.")
	}
	return nil
}

func (a *App) cmdCheck() int {
	install := a.locateClaude()
	if install == nil {
		a.println("NOT_INSTALLED")
		return 1
	}
	if patch.IsAsarPatched(install.AsarPath) {
		a.println("PATCHED")
		return 0
	}
	a.println("UNPATCHED")
	return 0
}

func (a *App) cmdLocate() int {
	install := a.locateClaude()
	if install == nil {
		a.println("NOT_FOUND")
		return 1
	}
	if install.Protected {
		a.println("PROTECTED:" + install.AppPath)
		return 2
	}
	a.println("FOUND:" + install.AppPath)
	return 0
}

func (a *App) cmdUpdate(zipPath, sha, version string) error {
	if zipPath == "" || !pathExists(zipPath) {
		return errors.New("Usage: ccu update <package.zip> [--sha256 <hash>] [--version <version>]")
	}
	applyFn := a.ApplyUpdateFn
	if applyFn == nil {
		applyFn = update.ApplyUpdateZip
	}
	result, err := applyFn(update.ApplyZipOptions{
		ZipPath: zipPath,
		Sha256:  sha,
		Root:    a.ccuRoot(),
		Version: version,
	})
	if err != nil {
		return err
	}
	versionDisplay := result.Version
	if versionDisplay == "" {
		versionDisplay = "unknown version"
	}
	a.println(fmt.Sprintf("Updated tracker files to %s. Restart Claude Desktop to use them.", versionDisplay))
	return nil
}

func (a *App) cmdDelete() error {
	install := a.locateClaude()
	if install != nil && install.Protected {
		return errors.New("Managed Claude Desktop installation. Use Windows Settings to manage the app.")
	}
	root := a.ccuRoot()
	appPath := ""
	if install != nil && patch.IsAsarPatched(install.AsarPath) {
		appPath = install.AppPath
		if install.Platform == "win32" && !install.Portable {
			programs := filepath.Join(a.getenv("LOCALAPPDATA"), "Programs", "Claude")
			if appPath != programs {
				return errors.New("Claude was found in a data directory. Automatic removal is unsafe.")
			}
		}
	}
	paths := []string{}
	if appPath != "" {
		paths = append(paths, appPath)
	}
	paths = append(paths, root)
	a.println("The following folders and their contents will be removed:")
	for _, target := range paths {
		a.println(target)
	}
	if appPath != "" {
		a.println("Claude Desktop stays installed: the patched app is replaced by a verified official build. Chats, settings and login data are kept.")
	}
	if !a.askYes("Remove these folders?") {
		return nil
	}
	if appPath != "" {
		// Download and verify first. If that fails, nothing has been changed.
		if err := a.restoreOfficialClaude(appPath, func() {
			a.closeRunningClaude()
			a.unregisterHealScheduler()
		}); err != nil {
			return err
		}
		// macOS swaps the app in place; on Windows the official package lives elsewhere.
		if install.Platform == "win32" {
			if err := os.RemoveAll(appPath); err != nil {
				return err
			}
		}
	} else {
		a.unregisterHealScheduler()
	}
	// Last, because the verified download is cached inside it.
	return os.RemoveAll(root)
}

// An existing official package is left alone; Add-AppxPackage refuses to install over a newer one.
const winRestoreClaude = "$ErrorActionPreference='Stop'; if (-not (Get-AppxPackage | Where-Object { $_.Publisher -match 'Anthropic' })) { Add-AppxPackage -Path $env:CCU_MSIX }"

func (a *App) restoreOfficialClaude(appPath string, beforeSwap func()) error {
	dl, err := a.downloadClaude("", "")
	if err != nil {
		return err
	}
	plat := dl.Platform
	if plat == "" {
		plat = a.Platform
	}
	if plat == "win32" {
		beforeSwap()
		env := replaceEnv(a.environ(), "CCU_MSIX", dl.FilePath)
		args := []string{
			"-NoProfile", "-Command",
			winRestoreClaude,
		}
		var res platform.RunResult
		if streamer, ok := a.runner().(platform.StreamRunner); ok {
			res = streamer.RunStream("powershell.exe", args, env, a.out(), a.errOut())
		} else {
			res = a.runner().Run("powershell.exe", args, env)
		}
		if res.Error != nil {
			return res.Error
		}
		if res.Status != 0 {
			return fmt.Errorf("Command failed: powershell.exe %s", strings.Join(args, " "))
		}
		return nil
	}
	stage, err := os.MkdirTemp(filepath.Dir(appPath), ".claude-restore-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err := runChecked(a.runner(), "/usr/bin/ditto", []string{"-xk", dl.FilePath, stage}); err != nil {
		return err
	}
	candidate := filepath.Join(stage, "Claude.app")
	official := platform.AnthropicSignature + ` and identifier "com.anthropic.claudefordesktop"`
	if platform.MacVersion(candidate, a.runner()) != dl.Version ||
		!platform.SignedByAnthropic(candidate, a.runner(), official) {
		_ = os.Remove(dl.FilePath)
		return errors.New("Official Claude Desktop signature or version verification failed")
	}
	beforeSwap()
	previous := filepath.Join(stage, "previous.app")
	if pathExists(appPath) {
		if err := os.Rename(appPath, previous); err != nil {
			return err
		}
	}
	if err := os.Rename(candidate, appPath); err != nil {
		if pathExists(previous) {
			_ = os.Rename(previous, appPath)
		}
		return err
	}
	return nil
}

func (a *App) launchClaude() error {
	if a.LaunchClaudeFn != nil {
		return a.LaunchClaudeFn()
	}
	install := a.locateClaude()
	if install == nil {
		return errors.New("Claude Desktop could not be located for restart")
	}
	if install.Platform == "darwin" {
		res := a.runner().Run("open", []string{"-a", install.AppPath}, nil)
		if res.Error != nil {
			return res.Error
		}
		if res.Status != 0 {
			return fmt.Errorf("Command failed: open -a %s", install.AppPath)
		}
		return nil
	}
	executable := filepath.Join(filepath.Dir(filepath.Dir(install.AsarPath)), "Claude.exe")
	if !pathExists(executable) {
		return errors.New("Claude.exe was not found at " + executable)
	}
	if a.LaunchDetachedFn != nil {
		return a.LaunchDetachedFn(executable, filepath.Dir(executable))
	}
	return platform.LaunchDetached(executable, filepath.Dir(executable))
}

func replaceEnv(env []string, name, value string) []string {
	prefix := name + "="
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			continue
		}
		out = append(out, entry)
	}
	return append(out, prefix+value)
}
