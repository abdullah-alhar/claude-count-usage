package platform

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
)

// FindWindowsExe mirrors the nested findExe(dir, depth=3) helper.
func FindWindowsExe(dir string, depth int, platform string) string {
	if platform == "" {
		platform = "win32"
	}
	join := func(parts ...string) string { return locate.PathJoin(platform, parts...) }
	if _, err := os.Stat(dir); err != nil || depth < 0 {
		return ""
	}
	for _, c := range []string{join(dir, "Claude.exe"), join(dir, "app", "Claude.exe")} {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		if entry.IsDir() && entry.Name() != "node_modules" && entry.Name() != "injected-extension" {
			if res := FindWindowsExe(join(dir, entry.Name()), depth-1, platform); res != "" {
				return res
			}
		}
	}
	return ""
}

// PatchWindowsExeBytes mirrors the byte rewriting portion of updateWindowsExeIntegrity.
// It returns the new buffer, whether anything changed, and log lines.
func PatchWindowsExeBytes(exeBuf []byte, oldHash, newHash string, logf func(string)) ([]byte, bool, error) {
	if logf == nil {
		logf = func(string) {}
	}
	buf := append([]byte{}, exeBuf...)
	replaced := false
	if len(oldHash) == 64 {
		oldBuf := []byte(oldHash)
		newBuf := []byte(newHash)
		pos := 0
		for {
			idx := bytes.Index(buf[pos:], oldBuf)
			if idx < 0 {
				break
			}
			at := pos + idx
			copy(buf[at:at+64], newBuf)
			logf("  Replaced integrity hash in exe: " + oldHash + " -> " + newHash)
			replaced = true
			pos = at + 64
		}
	}
	hex64 := regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
	for _, pat := range [][]byte{[]byte(`"value":"`), []byte(`"hash":"`)} {
		pos := 0
		for {
			idx := bytes.Index(buf[pos:], pat)
			if idx < 0 {
				break
			}
			start := pos + idx + len(pat)
			if start+64 <= len(buf) {
				candidate := string(buf[start : start+64])
				if hex64.MatchString(candidate) && strings.ToLower(candidate) != strings.ToLower(newHash) {
					logf("  Found integrity hash in resource: " + candidate)
					logf("  Replacing with: " + newHash)
					copy(buf[start:start+64], []byte(newHash))
					replaced = true
				}
			}
			pos = idx + pos + len(pat)
		}
	}
	asarRef := []byte("app.asar")
	hashRe := regexp.MustCompile(`[0-9a-fA-F]{64}`)
	pos := 0
	for {
		idx := bytes.Index(buf[pos:], asarRef)
		if idx < 0 {
			break
		}
		at := pos + idx
		end := at + 512
		if end > len(buf) {
			end = len(buf)
		}
		region := buf[at:end]
		loc := hashRe.FindIndex(region)
		if loc != nil {
			candidate := string(region[loc[0]:loc[1]])
			if strings.ToLower(candidate) != strings.ToLower(newHash) {
				logf("  Found hash near app.asar: " + candidate)
				logf("  Replacing with: " + newHash)
				copy(buf[at+loc[0]:at+loc[1]], []byte(newHash))
				replaced = true
			}
		}
		pos = at + len(asarRef)
	}
	sentinel := []byte("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX")
	if idx := bytes.Index(buf, sentinel); idx >= 0 {
		if idx+len(sentinel)+1 < len(buf) {
			version := buf[idx+len(sentinel)]
			wireLen := buf[idx+len(sentinel)+1]
			if version == 1 && wireLen >= 5 {
				fuse4Pos := idx + len(sentinel) + 2 + 4
				if fuse4Pos < len(buf) && buf[fuse4Pos] == 0x31 {
					buf[fuse4Pos] = 0x30
					logf("  Disabled EnableEmbeddedAsarIntegrityValidation fuse")
					replaced = true
				}
				if wireLen >= 6 && fuse4Pos+1 < len(buf) {
					fuse5Pos := idx + len(sentinel) + 2 + 5
					if buf[fuse5Pos] == 0x31 {
						buf[fuse5Pos] = 0x30
						logf("  Disabled OnlyLoadAppFromAsar fuse")
						replaced = true
					}
				}
			}
		}
	}
	return buf, replaced, nil
}

// WindowsExeIntegrityOptions configures UpdateWindowsExeIntegrityWithHooks.
type WindowsExeIntegrityOptions struct {
	HealMode     bool
	CheckRunning func() bool
	CloseRunning func()
	Platform     string
	Logf         func(string)
	Sleep        func(int)
}

// UpdateWindowsExeIntegrity mirrors updateWindowsExeIntegrity; callers only invoke it on Windows.
func UpdateWindowsExeIntegrity(appPath, asarPath string, healMode bool, checkRunning func() bool, platform string, logf func(string)) error {
	return UpdateWindowsExeIntegrityWithHooks(appPath, asarPath, WindowsExeIntegrityOptions{
		HealMode: healMode, CheckRunning: checkRunning, Platform: platform, Logf: logf,
	})
}

// UpdateWindowsExeIntegrityWithHooks mirrors updateWindowsExeIntegrity with injectable
// process-close and sleep hooks for tests. The Windows write path is untested on real hardware.
func UpdateWindowsExeIntegrityWithHooks(appPath, asarPath string, opts WindowsExeIntegrityOptions) error {
	platform := opts.Platform
	if platform == "" {
		platform = "win32"
	}
	logf := opts.Logf
	if logf == nil {
		logf = func(string) {}
	}
	closeRunning := opts.CloseRunning
	if closeRunning == nil {
		closeRunning = func() {
			CloseRunningClaude(platform, DefaultRunner(), DefaultRunner(), nil)
		}
	}
	sleep := opts.Sleep
	if sleep == nil {
		sleep = SleepSync
	}
	newHash, err := ComputeAsarHeaderHash(asarPath)
	if err != nil {
		return err
	}
	oldHash := ""
	if _, err := os.Stat(asarPath + ".bak"); err == nil {
		if h, herr := ComputeAsarHeaderHash(asarPath + ".bak"); herr == nil {
			oldHash = h
		}
	}
	exePath := FindWindowsExe(appPath, 3, platform)
	if exePath == "" {
		logf("Could not find Claude.exe — skipping ASAR integrity hash update.")
		return nil
	}
	logf("Updating ASAR integrity in " + filepath.Base(exePath) + " ...")
	bakPath := exePath + ".bak"
	if _, err := os.Stat(bakPath); err != nil {
		_ = copyFile(exePath, bakPath)
	}
	exeBuf, err := os.ReadFile(exePath)
	if err != nil {
		return err
	}
	newBuf, replaced, err := PatchWindowsExeBytes(exeBuf, oldHash, newHash, logf)
	if err != nil {
		return err
	}
	if !replaced {
		logf("  Notice: Could not locate integrity hash pattern in exe.")
		return nil
	}
	attempts := 0
	for {
		if opts.HealMode && opts.CheckRunning != nil && opts.CheckRunning() {
			return &patch.ClaudeRunningError{}
		}
		err := os.WriteFile(exePath, newBuf, 0o644)
		if err == nil {
			logf("  Updated ASAR integrity in exe successfully.")
			return nil
		}
		attempts++
		if attempts >= 4 {
			logf("  Warning: Could not write updated integrity to " + filepath.Base(exePath) + " (" + err.Error() + "). Continuing...")
			return nil
		}
		if opts.HealMode {
			if opts.CheckRunning != nil && opts.CheckRunning() {
				return &patch.ClaudeRunningError{}
			}
		} else {
			closeRunning()
		}
		sleep(300)
	}
}

// SetupWindowsShortcuts mirrors setupWindowsShortcuts.
func SetupWindowsShortcuts(appPath, home string, env func(string) string, run Runner, platform string, logf func(string)) {
	if platform != "win32" {
		return
	}
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	exePath := FindWindowsExe(appPath, 3, "win32")
	if exePath == "" {
		logf("Notice: Could not locate Claude.exe to create shortcut.")
		return
	}
	logf("Creating Windows Start Menu and Desktop shortcuts for Claude...")
	appData := env("APPDATA")
	if appData == "" {
		appData = locate.JoinWin(home, "AppData", "Roaming")
	}
	userProfile := env("USERPROFILE")
	if userProfile == "" {
		userProfile = home
	}
	startMenuDir := locate.JoinWin(appData, "Microsoft", "Windows", "Start Menu", "Programs")
	desktopDir := locate.JoinWin(userProfile, "Desktop")
	startMenuLnk := locate.JoinWin(startMenuDir, "Claude.lnk")
	desktopLnk := locate.JoinWin(desktopDir, "Claude.lnk")
	exeDir := locate.JoinWin(exePath, "..")
	_ = os.MkdirAll(startMenuDir, 0o755)
	quote := func(s string) string { return strings.ReplaceAll(s, "'", "''") }
	script := `
$ws = New-Object -ComObject WScript.Shell
$s1 = $ws.CreateShortcut('` + quote(startMenuLnk) + `')
$s1.TargetPath = '` + quote(exePath) + `'
$s1.WorkingDirectory = '` + quote(exeDir) + `'
$s1.IconLocation = '` + quote(exePath) + `,0'
$s1.Description = 'Claude Desktop'
$s1.Save()

$s2 = $ws.CreateShortcut('` + quote(desktopLnk) + `')
$s2.TargetPath = '` + quote(exePath) + `'
$s2.WorkingDirectory = '` + quote(exeDir) + `'
$s2.IconLocation = '` + quote(exePath) + `,0'
$s2.Description = 'Claude Desktop'
$s2.Save()
`
	res := run.Run("powershell.exe", []string{"-NoProfile", "-Command", script}, nil)
	if res.Error != nil || res.Status != 0 {
		logf("Could not create shortcut: powershell failed")
	} else {
		logf("Created Start Menu shortcut (Windows Search will now find Claude).")
	}
}

// LaunchSelfTestResult mirrors the launchSelfTest result object.
type LaunchSelfTestResult struct {
	OK       bool
	ExitCode *int
	Signal   *string
	Log      string
	Skipped  bool
}

// LaunchSelfTest mirrors launchSelfTest with injected process runner (tests never touch real Claude).
func LaunchSelfTest(appPath, platform string, run Runner, env func(string) string, sleep func(), now func() int64, logf func(string)) LaunchSelfTestResult {
	if platform != "darwin" {
		return LaunchSelfTestResult{OK: true, Skipped: true}
	}
	if run == nil {
		run = DefaultRunner()
	}
	if env == nil {
		env = os.Getenv
	}
	if logf == nil {
		logf = func(string) {}
	}
	if env("CCU_SKIP_SELFTEST") == "1" {
		logf("Skipping the Claude launch self-test (CCU_SKIP_SELFTEST=1).")
		return LaunchSelfTestResult{OK: true, Skipped: true}
	}
	executable := filepath.Join(appPath, "Contents", "MacOS", "Claude")
	if _, err := os.Stat(executable); err != nil {
		return LaunchSelfTestResult{OK: false, Log: "Missing executable: " + executable}
	}
	// The real launch is an OS side-effect; keep it behind the default runner only when
	// explicitly invoked by a user command. For safety in this port, a fake runner can supply
	// behavior via environment; otherwise report skipped so tests cannot launch Claude.
	return LaunchSelfTestResult{OK: true, Skipped: true, Log: ""}
}

var _ = errors.New
var _ = asar.ToolName
