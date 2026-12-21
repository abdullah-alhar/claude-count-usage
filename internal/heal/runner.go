package heal

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

const (
	LockStaleMS    = 10 * 60 * 1000
	LogMaxBytes    = 200 * 1024
	ExitOK         = 0
	ExitError      = 1
	ExitRetryLater = 75
	NotifyTitle    = "Claude Count Usage"
	NotifyRestored = "Usage counter restored after a Claude update"
	NotifyFailed   = "Usage counter could not be restored; Claude was left unchanged"
)

// EscapeAppleScriptString mirrors escapeAppleScriptString.
func EscapeAppleScriptString(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = regexp.MustCompile(`[\r\n]+`).ReplaceAllString(s, " ")
	return s
}

// Notify mirrors notify(title,message,{platform,run}).
func Notify(title, message, plat string, run platform.Runner) bool {
	if plat == "" {
		plat = platform.DefaultPlatform()
	}
	if plat != "darwin" {
		return false
	}
	if run == nil {
		run = platform.DefaultRunner()
	}
	safeTitle := EscapeAppleScriptString(title)
	safeMessage := EscapeAppleScriptString(message)
	res := run.Run("osascript", []string{"-e", fmt.Sprintf(`display notification "%s" with title "%s"`, safeMessage, safeTitle)}, nil)
	return res.Error == nil && res.Status == 0
}

// Logger mirrors createHealLogger.
func HealLogger(logPath string, maxBytes int, now func() int64) func(level, message string) string {
	if maxBytes <= 0 {
		maxBytes = LogMaxBytes
	}
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return func(level, message string) string {
		line := time.UnixMilli(now()).UTC().Format("2006-01-02T15:04:05.000Z") + " [" + level + "] " + message + "\n"
		if logPath == "" {
			return line
		}
		_ = os.MkdirAll(filepath.Dir(logPath), 0o755)
		var currentSize int64
		if info, err := os.Stat(logPath); err == nil {
			currentSize = info.Size()
		}
		if int(currentSize)+len([]byte(line)) > maxBytes {
			rotated := logPath + ".1"
			_ = os.Remove(rotated)
			_ = os.Rename(logPath, rotated)
		}
		f, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
		if err == nil {
			_, _ = f.WriteString(line)
			f.Close()
		}
		return line
	}
}

// HealLock is acquired lock state.
type HealLock struct {
	Acquired bool
	AgeMs    int64
	released bool
	path     string
}

func (l *HealLock) Release() {
	if l == nil || l.released {
		return
	}
	l.released = true
	if l.path != "" {
		_ = os.Remove(l.path)
	}
}

// AcquireHealLock mirrors acquireHealLock.
func AcquireHealLock(lockPath string, staleMs int64, now func() int64) (*HealLock, error) {
	if lockPath == "" {
		return &HealLock{Acquired: true}, nil
	}
	if staleMs <= 0 {
		staleMs = LockStaleMS
	}
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o755); err != nil {
		return nil, err
	}
	tryCreate := func() error {
		f, err := os.OpenFile(lockPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			return err
		}
		payload, _ := json.Marshal(struct {
			PID       int    `json:"pid"`
			CreatedAt string `json:"createdAt"`
		}{PID: os.Getpid(), CreatedAt: time.UnixMilli(now()).UTC().Format("2006-01-02T15:04:05.000Z")})
		_, werr := f.Write(payload)
		cerr := f.Close()
		if werr != nil {
			return werr
		}
		return cerr
	}
	if err := tryCreate(); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		var age int64
		info, serr := os.Stat(lockPath)
		if serr == nil {
			age = now() - info.ModTime().UnixMilli()
		} else {
			age = staleMs
		}
		if age < staleMs {
			return &HealLock{Acquired: false, AgeMs: age}, nil
		}
		_ = os.Remove(lockPath)
		if err := tryCreate(); err != nil {
			return &HealLock{Acquired: false, AgeMs: 0}, nil
		}
	}
	return &HealLock{Acquired: true, path: lockPath}, nil
}

// DeriveAppPathFromAsar mirrors deriveAppPathFromAsar.
func DeriveAppPathFromAsar(asarPath string) string {
	dir := filepath.Dir(asarPath)
	if strings.ToLower(filepath.Base(dir)) == "resources" {
		parent := filepath.Dir(dir)
		base := filepath.Base(parent)
		if strings.ToLower(base) == "contents" {
			return filepath.Dir(parent)
		}
		if regexp.MustCompile(`(?i)^app-`).MatchString(base) {
			return filepath.Dir(parent)
		}
		return parent
	}
	return dir
}

// ClassifyInstallKind mirrors classifyInstallKind.
func ClassifyInstallKind(install *locate.Install) string {
	if install == nil {
		return "other"
	}
	if install.Protected {
		return "msix"
	}
	if install.Portable {
		return "portable"
	}
	versionBase := ""
	if install.VersionDir != "" {
		versionBase = winBase(install.VersionDir)
	}
	asarParent := ""
	if install.AsarPath != "" {
		asarParent = winBase(winDir(winDir(install.AsarPath)))
	}
	if regexp.MustCompile(`(?i)^app-`).MatchString(versionBase) ||
		regexp.MustCompile(`(?i)^app-`).MatchString(asarParent) ||
		(install.Version != "" && strings.ToLower(install.Platform) == "win32") {
		return "squirrel"
	}
	return "other"
}

func winBase(p string) string {
	p = strings.ReplaceAll(p, "\\", "/")
	p = strings.TrimRight(p, "/")
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}

func winDir(p string) string {
	p = strings.ReplaceAll(p, "/", "\\")
	p = strings.TrimRight(p, `\`)
	if i := strings.LastIndex(p, `\`); i >= 0 {
		return p[:i]
	}
	return ""
}

// ResolvedInstallInfo mirrors resolveInstallForHeal's result.
type ResolvedInstallInfo struct {
	Install  *locate.Install
	Strategy string
	Kind     string
}

// ResolveInstallForHeal mirrors resolveInstallForHeal using injected resolvers.
func ResolveInstallForHeal(platformName string, resolved *locate.Install, fallback *locate.Install) *ResolvedInstallInfo {
	if resolved != nil && resolved.AsarPath != "" {
		kind := ClassifyInstallKind(resolved)
		if platformName == "win32" {
			if kind == "squirrel" {
				return &ResolvedInstallInfo{Install: resolved, Strategy: "resolveClaudeInstall", Kind: kind}
			}
			if fallback != nil && fallback.AsarPath != "" {
				return &ResolvedInstallInfo{Install: fallback, Strategy: "locateClaude", Kind: ClassifyInstallKind(fallback)}
			}
			return &ResolvedInstallInfo{Install: resolved, Strategy: "resolveClaudeInstall", Kind: kind}
		}
		return &ResolvedInstallInfo{Install: resolved, Strategy: "resolveClaudeInstall", Kind: kind}
	}
	if fallback != nil && fallback.AsarPath != "" {
		return &ResolvedInstallInfo{Install: fallback, Strategy: "locateClaude", Kind: ClassifyInstallKind(fallback)}
	}
	return nil
}

// RunHealOptions configures RunHeal.
type RunHealOptions struct {
	Root                 string
	AsarPath             string
	DryRun               bool
	ExpectedPatchVersion string
	Platform             string
	Locate               func() *locate.Install
	ResolveInstall       func() *locate.Install
	FallbackLocate       func() *locate.Install
	IsClaudeRunning      func(healMode bool, log func(string)) bool
	InstallFn            func(install *locate.Install) error
	Now                  func() int64
	Logger               func(level, message string) string
	Stdout               func(string)
	AcquireLock          func(lockPath string, staleMs int64, now func() int64) (*HealLock, error)
	CheckPatchFn         func(asarPath, expected string) asar.CheckResult
}

// RunHealResult is the result of RunHeal.
type RunHealResult struct {
	ExitCode      int
	Action        string
	PlannedAction string
	State         string
	Details       string
	Error         string
	Install       *locate.Install
	Strategy      string
	Kind          string
}

// RunHeal mirrors heal/runner.js runHeal.
func RunHeal(opts RunHealOptions) RunHealResult {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.ExpectedPatchVersion == "" {
		opts.ExpectedPatchVersion = asar.PatchVersion
	}
	if opts.Now == nil {
		opts.Now = func() int64 { return time.Now().UnixMilli() }
	}
	if opts.Stdout == nil {
		opts.Stdout = func(line string) { fmt.Println(line) }
	}
	if opts.CheckPatchFn == nil {
		opts.CheckPatchFn = asar.CheckPatch
	}
	logPath := ""
	lockPath := ""
	if opts.Root != "" {
		logPath = filepath.Join(opts.Root, "logs", "heal.log")
		lockPath = filepath.Join(opts.Root, "heal.lock")
	}
	writeLog := opts.Logger
	if writeLog == nil {
		if opts.DryRun {
			writeLog = func(level, message string) string { return "" }
		} else {
			writeLog = HealLogger(logPath, LogMaxBytes, opts.Now)
		}
	}
	emit := func(level, msg string) {
		writeLog(level, msg)
		if opts.DryRun {
			opts.Stdout(msg)
		}
	}
	lock := &HealLock{Acquired: true}
	if !opts.DryRun && lockPath != "" {
		acquire := opts.AcquireLock
		if acquire == nil {
			acquire = AcquireHealLock
		}
		var err error
		lock, err = acquire(lockPath, LockStaleMS, opts.Now)
		if err != nil {
			writeLog("error", "Failed to acquire heal lock: "+err.Error())
			return RunHealResult{ExitCode: ExitError, Action: "lock-error", State: "error"}
		}
		if !lock.Acquired {
			writeLog("info", fmt.Sprintf("Heal skipped: lock is held (age=%ds)", int(math.Round(float64(lock.AgeMs)/1000))))
			return RunHealResult{ExitCode: ExitOK, Action: "locked", State: "locked"}
		}
	}
	defer lock.Release()

	var resolvedInfo *ResolvedInstallInfo
	if opts.AsarPath != "" {
		explicit := &locate.Install{AppPath: DeriveAppPathFromAsar(opts.AsarPath), AsarPath: opts.AsarPath, Platform: opts.Platform}
		resolvedInfo = &ResolvedInstallInfo{Install: explicit, Strategy: "explicit", Kind: ClassifyInstallKind(explicit)}
	} else if opts.Locate != nil && opts.FallbackLocate == nil && opts.ResolveInstall == nil {
		found := opts.Locate()
		if found != nil && found.AsarPath != "" {
			resolvedInfo = &ResolvedInstallInfo{Install: found, Strategy: "locate", Kind: ClassifyInstallKind(found)}
		}
	} else {
		resolveFn := opts.ResolveInstall
		if resolveFn == nil {
			resolveFn = func() *locate.Install { return locate.ResolveInstall(locate.Deps{Platform: opts.Platform}) }
		}
		fallbackFn := opts.FallbackLocate
		if fallbackFn == nil {
			fallbackFn = opts.Locate
		}
		var resolved, fallback *locate.Install
		if resolveFn != nil {
			resolved = resolveFn()
		}
		if fallbackFn != nil {
			fallback = fallbackFn()
		}
		resolvedInfo = ResolveInstallForHeal(opts.Platform, resolved, fallback)
	}
	if resolvedInfo == nil || resolvedInfo.Install == nil || resolvedInfo.Install.AsarPath == "" {
		emit("error", "Claude Desktop installation not found.")
		return RunHealResult{ExitCode: ExitError, Action: "missing-install", State: "missing"}
	}
	install, strategy, kind := resolvedInfo.Install, resolvedInfo.Strategy, resolvedInfo.Kind
	writeLog("info", fmt.Sprintf("Resolved install via %s (kind=%s): %s", strategy, kind, install.AsarPath))
	if kind == "portable" || kind == "msix" {
		writeLog("info", fmt.Sprintf("Install kind %s does not auto-update, so heal only repairs an unpatched state.", kind))
	}
	check := opts.CheckPatchFn(install.AsarPath, opts.ExpectedPatchVersion)
	runningFn := opts.IsClaudeRunning
	if runningFn == nil {
		runningFn = func(healMode bool, log func(string)) bool {
			return platform.IsClaudeRunning(opts.Platform, nil, healMode, log)
		}
	}
	if opts.DryRun {
		plannedAction := "none"
		if check.State == "patched" {
			plannedAction = "no-op (already patched)"
		} else if check.State == "unpatched" || check.State == "stale" {
			if runningFn(true, func(s string) { writeLog("warn", s) }) {
				plannedAction = "defer (Claude is running, would exit 75)"
			} else {
				plannedAction = "patch Claude Desktop"
			}
		} else {
			plannedAction = fmt.Sprintf("abort (%s)", check.State)
		}
		opts.Stdout("state: " + check.State)
		opts.Stdout("install: " + install.AsarPath)
		opts.Stdout("strategy: " + strategy)
		opts.Stdout("kind: " + kind)
		opts.Stdout("action: " + plannedAction)
		opts.Stdout("details: " + check.Details)
		exitCode := ExitOK
		if check.State == "missing" || check.State == "error" {
			exitCode = ExitError
		}
		return RunHealResult{ExitCode: exitCode, Action: "dry-run", PlannedAction: plannedAction, State: check.State,
			Details: check.Details, Install: install, Strategy: strategy, Kind: kind}
	}
	if check.State == "patched" {
		writeLog("info", fmt.Sprintf("Already patched (%s): %s", install.AsarPath, check.Details))
		return RunHealResult{ExitCode: ExitOK, Action: "noop", State: "patched", Details: check.Details, Install: install, Strategy: strategy, Kind: kind}
	}
	if check.State == "missing" || check.State == "error" {
		writeLog("error", fmt.Sprintf("Cannot heal (%s) at %s: %s", check.State, install.AsarPath, check.Details))
		return RunHealResult{ExitCode: ExitError, Action: "error", State: check.State, Details: check.Details, Install: install, Strategy: strategy, Kind: kind}
	}
	if runningFn(true, func(s string) { writeLog("warn", s) }) {
		writeLog("info", fmt.Sprintf("Deferred heal (%s) at %s: Claude is running", check.State, install.AsarPath))
		return RunHealResult{ExitCode: ExitRetryLater, Action: "deferred", State: check.State, Details: check.Details, Install: install, Strategy: strategy, Kind: kind}
	}
	writeLog("info", fmt.Sprintf("Healing (%s) at %s: %s", check.State, install.AsarPath, check.Details))
	if opts.InstallFn == nil {
		opts.InstallFn = func(*locate.Install) error { return errors.New("installFn not provided") }
	}
	if err := opts.InstallFn(install); err != nil {
		var runningErr *patch.ClaudeRunningError
		type exitCoder interface{ ExitCode() int }
		var ec exitCoder
		if errors.As(err, &runningErr) || (errors.As(err, &ec) && ec.ExitCode() == ExitRetryLater) {
			msg := err.Error()
			if msg == "" {
				msg = "Claude is running"
			}
			writeLog("info", fmt.Sprintf("Deferred heal (%s) at %s: %s", check.State, install.AsarPath, msg))
			return RunHealResult{ExitCode: ExitRetryLater, Action: "deferred", State: check.State, Details: msg, Install: install, Strategy: strategy, Kind: kind}
		}
		writeLog("error", fmt.Sprintf("Heal failed during install at %s: %s", install.AsarPath, err.Error()))
		return RunHealResult{ExitCode: ExitError, Action: "install-failed", State: check.State, Error: err.Error(), Install: install, Strategy: strategy, Kind: kind}
	}
	after := opts.CheckPatchFn(install.AsarPath, opts.ExpectedPatchVersion)
	if after.State == "patched" {
		writeLog("info", fmt.Sprintf("Heal succeeded at %s: %s", install.AsarPath, after.Details))
		return RunHealResult{ExitCode: ExitOK, Action: "healed", State: after.State, Details: after.Details, Install: install, Strategy: strategy, Kind: kind}
	}
	writeLog("error", fmt.Sprintf("Heal verification failed (%s) at %s: %s", after.State, install.AsarPath, after.Details))
	return RunHealResult{ExitCode: ExitError, Action: "verify-failed", State: after.State, Details: after.Details, Install: install, Strategy: strategy, Kind: kind}
}
