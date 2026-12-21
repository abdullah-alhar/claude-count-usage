package app

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/doctor"
	"github.com/abdullah-alhar/claude-count-usage/internal/heal"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
	"github.com/abdullah-alhar/claude-count-usage/internal/update"
)

const usageText = `Usage:
  ccu install [extensionDir] [--with-heal] [--print-only]
  ccu patch   [extensionDir] [--with-heal] [--print-only]
  ccu --heal  [--dry-run] [--asar <path>] [--app-path <path>] [--i-know-this-is-real]
  ccu doctor
  ccu --heal-status
  ccu --enable-heal-only [--print-only]
  ccu --disable-heal [--purge] [--print-only]
  ccu unpatch
  ccu update  <package.zip> [--sha256 <hash>] [--version <version>]
  ccu check
  ccu locate
  ccu delete`

// App holds all injectable dependencies and output streams for the CLI actions.
type App struct {
	NativeAgent string
	agentErr    error
	Platform    string
	Arch        string
	Home        string
	SourceDir   string
	Out         io.Writer
	Err         io.Writer
	Runner      platform.Runner

	HTTPClient *http.Client

	Getenv    func(string) string
	LookupEnv func(string) (string, bool)
	Setenv    func(string, string) error
	Unsetenv  func(string) error
	Environ   func() []string
	Now       func() time.Time

	// Optional hooks used by tests (and safety guards) to avoid real OS actions.
	LocateClaudeFn          func() *locate.Install
	ResolveInstallFn        func() *locate.Install
	LocateDoctorFn          func() *locate.Install
	CheckPatchFn            func(asarPath, expected string) asar.CheckResult
	GetMacReleaseFn         func() (string, string, error)
	DownloadClaudeFn        func(macReleaseURL, macReleaseVersion string) (*platform.DownloadClaudeResult, error)
	InstallDownloadedClaude func(filePath string) (string, error)
	PatchAsarFn             func(asarPath, extensionDir string, opts patch.Options) (*patch.PatchResult, error)
	InstallUserRuntimeFn    func(extensionDir string, opts patch.UserRuntimeOptions) error
	ApplyUpdateFn           func(opts update.ApplyZipOptions) (*update.ApplyResult, error)
	AskFn                   func(prompt string) bool
	CloseClaudeFn           func()
	IsClaudeRunningFn       func(healMode bool, logger func(string)) bool
	SelfTestFn              func(appPath string) platform.LaunchSelfTestResult
	LaunchClaudeFn          func() error
	LaunchDetachedFn        func(executable, cwd string) error
	WorkerRunFn             func(args []string, stdout, stderr io.Writer) (int, error)
}

// NewHost creates an App wired to the current machine and the materialized payload source dir.
func NewHost(sourceDir string) *App {
	self, err := os.Executable()
	return &App{
		agentErr:    err,
		NativeAgent: self,
		Platform:    platform.DefaultPlatform(),
		Arch:        runtime.GOARCH,
		SourceDir:   sourceDir,
	}
}

func (a *App) ensureDefaults() {
	if a.Platform == "" {
		a.Platform = platform.DefaultPlatform()
	}
	if a.Arch == "" {
		a.Arch = runtime.GOARCH
	}
	if a.Home == "" {
		a.Home, _ = os.UserHomeDir()
	}
	if a.Getenv == nil {
		a.Getenv = os.Getenv
	}
	if a.LookupEnv == nil {
		a.LookupEnv = os.LookupEnv
	}
	if a.Setenv == nil {
		a.Setenv = os.Setenv
	}
	if a.Unsetenv == nil {
		a.Unsetenv = os.Unsetenv
	}
	if a.Environ == nil {
		a.Environ = os.Environ
	}
	if a.Now == nil {
		a.Now = time.Now
	}
}

func (a *App) out() io.Writer {
	if a.Out != nil {
		return a.Out
	}
	return os.Stdout
}

func (a *App) errOut() io.Writer {
	if a.Err != nil {
		return a.Err
	}
	return os.Stderr
}

func (a *App) println(line string) {
	fmt.Fprintln(a.out(), line)
}

func (a *App) errorLine(line string) {
	fmt.Fprintln(a.errOut(), line)
}

func (a *App) logf() func(string) {
	return func(line string) { a.println(line) }
}

func (a *App) getenv(name string) string {
	if a.Getenv != nil {
		return a.Getenv(name)
	}
	return os.Getenv(name)
}

func (a *App) lookupEnv(name string) (string, bool) {
	if a.LookupEnv != nil {
		return a.LookupEnv(name)
	}
	return os.LookupEnv(name)
}

func (a *App) setenv(name, value string) error {
	if a.Setenv != nil {
		return a.Setenv(name, value)
	}
	return os.Setenv(name, value)
}

func (a *App) unsetenv(name string) error {
	if a.Unsetenv != nil {
		return a.Unsetenv(name)
	}
	return os.Unsetenv(name)
}

func (a *App) environ() []string {
	if a.Environ != nil {
		return a.Environ()
	}
	return os.Environ()
}

func (a *App) runner() platform.Runner {
	if a.Runner != nil {
		return a.Runner
	}
	return platform.DefaultRunner()
}

func (a *App) httpClient() *http.Client {
	if a.HTTPClient != nil {
		return a.HTTPClient
	}
	return &http.Client{Timeout: 30 * time.Second}
}

func (a *App) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

func (a *App) ccuRoot() string {
	return locate.CcuRoot(a.Platform, a.Home, a.getenv)
}

func (a *App) envMap() map[string]string {
	return map[string]string{
		"CCU_RUNTIME_DIR":        a.getenv("CCU_RUNTIME_DIR"),
		"CCU_ASSUME_NOT_RUNNING": a.getenv("CCU_ASSUME_NOT_RUNNING"),
		"CCU_FORCE_VERIFY_FAIL":  a.getenv("CCU_FORCE_VERIFY_FAIL"),
	}
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func sliceContains(items []string, target string) bool {
	for _, item := range items {
		if item == target {
			return true
		}
	}
	return false
}

func (a *App) locateClaude() *locate.Install {
	if a.LocateClaudeFn != nil {
		return a.LocateClaudeFn()
	}
	return locate.LocateClaude(locate.Deps{
		Platform: a.Platform,
		Home:     a.Home,
		Env:      a.getenv,
	})
}

func (a *App) resolveInstall() *locate.Install {
	if a.ResolveInstallFn != nil {
		return a.ResolveInstallFn()
	}
	return locate.ResolveInstall(locate.Deps{
		Platform: a.Platform,
		Home:     a.Home,
		Env:      a.getenv,
	})
}

func (a *App) checkPatch(asarPath, expected string) asar.CheckResult {
	if a.CheckPatchFn != nil {
		return a.CheckPatchFn(asarPath, expected)
	}
	return asar.CheckPatch(asarPath, expected)
}

func (a *App) patchAsar(asarPath, extensionDir string, options patch.Options) (*patch.PatchResult, error) {
	if a.PatchAsarFn != nil {
		return a.PatchAsarFn(asarPath, extensionDir, options)
	}
	return patch.PatchAsarWithHook(asarPath, extensionDir, nil, options)
}

func (a *App) installUserRuntime(extensionDir string, options patch.UserRuntimeOptions) error {
	if a.InstallUserRuntimeFn != nil {
		return a.InstallUserRuntimeFn(extensionDir, options)
	}
	_, err := patch.InstallUserRuntime(extensionDir, options)
	return err
}

func (a *App) getMacRelease() (string, string, error) {
	if a.GetMacReleaseFn != nil {
		return a.GetMacReleaseFn()
	}
	return platform.GetMacDownloadURL(a.httpClient())
}

func (a *App) archName() string {
	if a.Arch == "arm64" {
		return "arm64"
	}
	return "x64"
}

func (a *App) downloadClaude(macURL, macVersion string) (*platform.DownloadClaudeResult, error) {
	if a.DownloadClaudeFn != nil {
		return a.DownloadClaudeFn(macURL, macVersion)
	}
	return platform.DownloadClaude(a.Platform, a.archName(), a.ccuRoot(), macURL, macVersion, a.httpClient(), a.runner(), a.logf())
}

func (a *App) installDownloadedClaude(filePath string) (string, error) {
	if a.InstallDownloadedClaude != nil {
		return a.InstallDownloadedClaude(filePath)
	}
	return platform.InstallDownloadedClaude(filePath, a.Platform, a.Home, a.runner(), a.logf())
}

func (a *App) closeRunningClaude() {
	if a.CloseClaudeFn != nil {
		a.CloseClaudeFn()
		return
	}
	platform.CloseRunningClaude(a.Platform, a.runner(), a.runner(), nil)
}

func (a *App) isClaudeRunning(healMode bool, logger func(string)) bool {
	if a.IsClaudeRunningFn != nil {
		return a.IsClaudeRunningFn(healMode, logger)
	}
	return platform.IsClaudeRunning(a.Platform, a.runner(), healMode, logger)
}

func (a *App) selfTest(appPath string) platform.LaunchSelfTestResult {
	if a.SelfTestFn != nil {
		return a.SelfTestFn(appPath)
	}
	return platform.LaunchSelfTest(appPath, a.Platform, a.runner(), a.getenv, nil, nil, a.logf())
}

func (a *App) clearServiceWorkerCache() {
	cleared := update.ClearServiceWorkerCache(update.ClearCacheOptions{
		Platform: a.Platform,
		Home:     a.Home,
		Env:      a.getenv,
	})
	for _, dir := range cleared {
		a.println("Cleared cached service workers: " + dir)
	}
}

func (a *App) enableHealScheduler(printOnly, selfCheck, allowUntested bool) (heal.EnableResult, error) {
	if a.Platform != "darwin" && !(a.Platform == "win32" && allowUntested) {
		return heal.EnableResult{}, fmt.Errorf("Enabling heal scheduler requires macOS LaunchAgents. Windows support is untested; pass --i-know-this-is-untested to continue.")
	}
	if a.agentErr != nil {
		return heal.EnableResult{}, fmt.Errorf("locate native agent: %w", a.agentErr)
	}
	return heal.EnableHealScheduler(heal.EnableOptions{
		Platform:      a.Platform,
		Home:          a.Home,
		Root:          a.ccuRoot(),
		SourceDir:     a.SourceDir,
		NativeAgent:   a.NativeAgent,
		PrintOnly:     printOnly,
		SelfCheck:     selfCheck,
		AllowUntested: allowUntested,
		Stdout:        a.println,
		Env:           a.getenv,
		Run:           a.runner(),
	})
}

func (a *App) unregisterHealScheduler() {
	heal.UnregisterHealScheduler(heal.UnregisterOptions{
		Platform: a.Platform,
		Homedir:  a.Home,
		Run:      a.runner(),
	})
}

func (a *App) askYes(prompt string) bool {
	if a.AskFn != nil {
		return a.AskFn(prompt)
	}
	fmt.Fprintf(a.out(), "%s Type yes: ", prompt)
	reader := bufio.NewReader(os.Stdin)
	line, err := reader.ReadString('\n')
	if err != nil && line == "" {
		return false
	}
	return strings.TrimRight(line, "\r\n") == "yes"
}

func (a *App) runDoctor() (int, error) {
	text := doctor.Doctor(doctor.Options{
		Platform: a.Platform,
		Home:     a.Home,
		Locate:   a.LocateDoctorFn,
		Run:      a.Runner,
	})
	a.println(text)
	return 0, nil
}

func (a *App) runHealStatus() (int, error) {
	status := heal.CollectHealStatus(heal.StatusOptions{
		Platform:             a.Platform,
		Home:                 a.Home,
		Env:                  a.getenv,
		Root:                 a.ccuRoot(),
		ExpectedPatchVersion: asar.PatchVersion,
		Locate: func() *locate.Install {
			if install := a.resolveInstall(); install != nil {
				return install
			}
			return a.locateClaude()
		},
		IsClaudeRunning: func() bool {
			return a.isClaudeRunning(true, nil)
		},
		Run: a.runner(),
	})
	a.println(heal.FormatHealStatus(status))
	return 0, nil
}

func (a *App) runManageHeal(command string, allArgs []string) (int, error) {
	if command != "--disable-heal" && a.agentErr != nil {
		return 1, fmt.Errorf("locate native agent: %w", a.agentErr)
	}
	err := heal.ManageHealAgent(command, heal.ManageOptions{
		Platform:      a.Platform,
		Home:          a.Home,
		Root:          a.ccuRoot(),
		SourceDir:     a.SourceDir,
		NativeAgent:   a.NativeAgent,
		PrintOnly:     sliceContains(allArgs, "--print-only"),
		Purge:         sliceContains(allArgs, "--purge"),
		AllowUntested: sliceContains(allArgs, "--i-know-this-is-untested"),
		Stdout:        a.println,
		Env:           a.getenv,
		Run:           a.runner(),
		Locate:        a.resolveInstall,
		CheckPatchFn:  a.checkPatch,
	})
	return 0, err
}

func (a *App) runHealCLI(allArgs []string, flagValue func(string, string) string) (int, error) {
	overrides := platform.ResolveHealOverrides(
		flagValue("--app-path", ""),
		sliceContains(allArgs, "--i-know-this-is-real"),
		a.envMap(),
		a.Home,
		nil,
		a.Platform,
	)
	if !overrides.OK {
		a.errorLine(overrides.Error)
		return 1, nil
	}
	root := a.ccuRoot()
	if overrides.Enabled && overrides.RuntimeDir != "" {
		root = overrides.RuntimeDir
	}
	storedExt := locate.ExtensionDir(root)
	fromAgent := filepath.Base(a.SourceDir) == "heal-agent" || filepath.Dir(a.NativeAgent) == filepath.Join(root, "heal-agent")
	healExtDir := a.SourceDir
	if fromAgent || pathExists(storedExt) {
		healExtDir = storedExt
	}
	dryRun := sliceContains(allArgs, "--dry-run")
	var healLogger func(level, message string) string
	if !dryRun {
		healLogger = heal.HealLogger(filepath.Join(root, "logs", "heal.log"), heal.LogMaxBytes, func() int64 {
			return a.now().UnixMilli()
		})
	}
	healIsClaudeRunning := func(healMode bool, log func(string)) bool {
		_ = healMode
		if overrides.Enabled && overrides.AssumeNotRunning {
			if healLogger != nil {
				healLogger("info", "CCU_ASSUME_NOT_RUNNING=1 (--app-path mode): treating Claude as not running")
			}
			return false
		}
		return a.isClaudeRunning(true, log)
	}
	asarArg := flagValue("--asar", "")
	if asarArg == "" && overrides.Enabled {
		asarArg = filepath.Join(overrides.AppPath, "Contents", "Resources", "app.asar")
	}
	result := heal.RunHeal(heal.RunHealOptions{
		Root:                 root,
		AsarPath:             asarArg,
		DryRun:               dryRun,
		ExpectedPatchVersion: asar.PatchVersion,
		Platform:             a.Platform,
		ResolveInstall:       a.resolveInstall,
		FallbackLocate:       a.locateClaude,
		Logger:               healLogger,
		IsClaudeRunning:      healIsClaudeRunning,
		Stdout:               a.println,
		InstallFn: func(*locate.Install) error {
			if fromAgent && !pathExists(filepath.Join(storedExt, "manifest.json")) {
				return fmt.Errorf("Missing installed payload at %s", storedExt)
			}
			if fromAgent && a.NativeAgent != "" {
				for _, name := range update.RuntimeFiles {
					if !pathExists(filepath.Join(locate.RuntimeDir(root), name)) {
						return fmt.Errorf("missing installed runtime %s; reinstall before repair", name)
					}
				}
			}
			prevSkip, hadPrevSkip := a.lookupEnv("CCU_SKIP_VERSION_CHECK")
			_ = a.setenv("CCU_SKIP_VERSION_CHECK", "1")
			defer func() {
				if !hadPrevSkip {
					_ = a.unsetenv("CCU_SKIP_VERSION_CHECK")
				} else {
					_ = a.setenv("CCU_SKIP_VERSION_CHECK", prevSkip)
				}
			}()
			appPathOpt := ""
			if overrides.Enabled {
				appPathOpt = overrides.AppPath
			}
			runtimeDirOpt := ""
			if overrides.Enabled && overrides.RuntimeDir != "" {
				runtimeDirOpt = overrides.RuntimeDir
			}
			forceFail := ""
			if overrides.Enabled {
				forceFail = overrides.ForceVerifyFail
			}
			notifyLogger := func(level, message string) {
				if healLogger != nil {
					healLogger(level, message)
				}
			}
			return a.cmdInstall(healExtDir, InstallOptions{
				WithHeal:          false,
				AllowUntestedHeal: sliceContains(allArgs, "--i-know-this-is-untested"),
				Quiet:             true,
				HealMode:          true,
				IsClaudeRunning:   healIsClaudeRunning,
				AppPath:           appPathOpt,
				RuntimeDir:        runtimeDirOpt,
				NotifyLogger:      notifyLogger,
				ForceVerifyFail:   forceFail,
			})
		},
	})
	return result.ExitCode, nil
}

// Run parses args exactly like the Node CLI and returns the process exit code.
func (a *App) Run(args []string) int {
	a.ensureDefaults()
	cmd := ""
	arg1 := ""
	if len(args) > 0 {
		cmd = args[0]
	}
	if len(args) > 1 {
		arg1 = args[1]
	}
	extDir := a.SourceDir
	if arg1 != "" && !strings.HasPrefix(arg1, "--") {
		extDir = arg1
	}
	withHeal := sliceContains(args, "--with-heal")
	printOnly := sliceContains(args, "--print-only")
	macWorker := a.Platform == "darwin" && sliceContains(args, "--mac-install-worker")
	flagValue := func(name, fallback string) string {
		for i, arg := range args {
			if arg == name {
				if i+1 < len(args) && args[i+1] != "" {
					return args[i+1]
				}
				return fallback
			}
		}
		return fallback
	}

	canonical := cmd
	switch cmd {
	case "status":
		canonical = "--heal-status"
	case "enable-heal":
		canonical = "--enable-heal-only"
	case "disable-heal":
		canonical = "--disable-heal"
	case "heal":
		canonical = "--heal"
	}

	code, err := a.dispatch(cmd, canonical, arg1, extDir, withHeal, printOnly, macWorker, args, flagValue)
	if err != nil {
		fmt.Fprintf(a.errOut(), "\n❌ Error: %s\n", err.Error())
		return 1
	}
	return code
}

func (a *App) dispatch(cmd, canonical, arg1, extDir string, withHeal, printOnly, macWorker bool, allArgs []string, flagValue func(string, string) string) (int, error) {
	if canonical == "doctor" {
		return a.runDoctor()
	}
	if canonical == "--enable-heal-only" || canonical == "--disable-heal" {
		return a.runManageHeal(canonical, allArgs)
	}
	if canonical == "--heal-status" {
		return a.runHealStatus()
	}
	if printOnly && withHeal {
		_, err := a.enableHealScheduler(true, false, sliceContains(allArgs, "--i-know-this-is-untested"))
		return 0, err
	}
	if printOnly {
		a.println("--print-only makes no changes (combine with --with-heal to preview scheduler registration).")
		return 0, nil
	}
	if canonical == "--heal" {
		return a.runHealCLI(allArgs, flagValue)
	}
	if a.Platform == "darwin" && !macWorker && (cmd == "install" || cmd == "patch" || cmd == "unpatch") {
		extraArgs := []string{}
		if withHeal {
			extraArgs = append(extraArgs, "--with-heal")
		}
		if cmd == "patch" && sliceContains(allArgs, "--launch") {
			extraArgs = append(extraArgs, "--launch")
		}
		status, err := a.runMacInstaller(cmd, extDir, extraArgs)
		if err != nil {
			a.errorLine(fmt.Sprintf("Claude Count Usage %s failed: %s", cmd, err.Error()))
			return 1, nil
		}
		return status, nil
	}

	switch cmd {
	case "install":
		if err := a.cmdInstall(extDir, InstallOptions{
			WithHeal:          withHeal,
			AllowUntestedHeal: sliceContains(allArgs, "--i-know-this-is-untested"),
		}); err != nil {
			return 0, err
		}
		return 0, nil
	case "patch":
		if err := a.cmdPatch(extDir, InstallOptions{
			WithHeal:          withHeal,
			AllowUntestedHeal: sliceContains(allArgs, "--i-know-this-is-untested"),
		}); err != nil {
			return 0, err
		}
		if sliceContains(allArgs, "--launch") {
			if err := a.launchClaude(); err != nil {
				return 0, err
			}
		}
		return 0, nil
	case "unpatch":
		if err := a.cmdUnpatch(); err != nil {
			return 0, err
		}
		return 0, nil
	case "update":
		if err := a.cmdUpdate(arg1, flagValue("--sha256", ""), flagValue("--version", "")); err != nil {
			return 0, err
		}
		return 0, nil
	case "check":
		return a.cmdCheck(), nil
	case "locate":
		return a.cmdLocate(), nil
	case "delete":
		if err := a.cmdDelete(); err != nil {
			return 0, err
		}
		return 0, nil
	default:
		a.println(usageText)
		return 1, nil
	}
}
