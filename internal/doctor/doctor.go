package doctor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/heal"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

const unsupportedMessage = "Claude Count Usage doctor currently supports macOS only."

// Options configures Doctor. All side effects are injectable.
type Options struct {
	Platform string
	Home     string
	UID      *int
	Locate   func() *locate.Install
	Run      platform.Runner
	FS       locate.FS
}

// LocateDoctorApp mirrors desktop-injector.js locateDoctorApp. It checks the
// standard macOS app locations through fs, then falls back to the first
// existing app directory even when its ASAR is missing.
func LocateDoctorApp(homedir string, fs locate.FS) *locate.Install {
	if fs == nil {
		fs = locate.OSFS{}
	}
	paths := []string{"/Applications/Claude.app", locate.JoinPosix(homedir, "Applications", "Claude.app")}
	found := locate.ResolveInstall(locate.Deps{
		Platform:    "darwin",
		Home:        homedir,
		FS:          fs,
		MacAppPaths: paths,
	})
	if found != nil {
		return found
	}
	for _, appPath := range paths {
		if fs.Exists(appPath) {
			return &locate.Install{
				AppPath:  appPath,
				AsarPath: locate.JoinPosix(appPath, "Contents", "Resources", "app.asar"),
				Platform: "darwin",
			}
		}
	}
	return nil
}

var claudeCrashPattern = regexp.MustCompile(`(?i)^Claude(?:[-_ ].*)?\.(?:ips|crash)$`)

// LatestClaudeCrash mirrors desktop-injector.js latestClaudeCrash.
func LatestClaudeCrash(homedir string) string {
	return latestClaudeCrash(homedir, nil)
}

func latestClaudeCrash(homedir string, fs locate.FS) string {
	dir := locate.JoinPosix(homedir, "Library", "Logs", "DiagnosticReports")
	var names []string
	if fs != nil {
		if !fs.Exists(dir) {
			return "none found"
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return "none found"
		}
		return "unavailable"
	}
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	latestName := ""
	var latestTime int64
	for _, name := range names {
		if !claudeCrashPattern.MatchString(name) {
			continue
		}
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			if os.IsNotExist(err) {
				return "none found"
			}
			return "unavailable"
		}
		if !info.Mode().IsRegular() {
			continue
		}
		mtime := info.ModTime().UnixNano()
		if latestName == "" || mtime > latestTime {
			latestName = name
			latestTime = mtime
		}
	}
	if latestName == "" {
		return "none found"
	}
	return latestName
}

// limitedBuffer caps captured output at 32 MiB like spawnSync maxBuffer.
type limitedBuffer struct {
	buf      bytes.Buffer
	limit    int
	overflow bool
}

var errMaxBuffer = errors.New("maxBuffer length exceeded")

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.buf.Len()+len(p) > b.limit {
		b.overflow = true
		return 0, errMaxBuffer
	}
	return b.buf.Write(p)
}

type timeoutRunner struct{}

func (timeoutRunner) Run(command string, args []string, _ []string) platform.RunResult {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, command, args...)
	stdout := &limitedBuffer{limit: 32 * 1024 * 1024}
	stderr := &limitedBuffer{limit: 32 * 1024 * 1024}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	err := cmd.Run()
	res := platform.RunResult{Stdout: stdout.buf.String(), Stderr: stderr.buf.String()}
	if err != nil {
		if ctx.Err() != nil {
			res.Status = -1
			res.Error = ctx.Err()
			return res
		}
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			res.Status = exitErr.ExitCode()
			return res
		}
		res.Status = -1
		res.Error = err
		return res
	}
	return res
}

func probeResult(run platform.Runner, command string, args []string) (res *platform.RunResult) {
	if run == nil {
		run = timeoutRunner{}
	}
	defer func() {
		if recover() != nil {
			res = nil
		}
	}()
	out := run.Run(command, args, nil)
	if out.Error != nil || out.Status < 0 {
		return nil
	}
	return &out
}

func probeValue(res *platform.RunResult) string {
	if res == nil || res.Status != 0 {
		return ""
	}
	return strings.TrimSpace(res.Stdout)
}

func yesNo(value bool) string {
	if value {
		return "yes"
	}
	return "no"
}

func existsWith(fs locate.FS, path string) bool {
	if fs == nil {
		fs = locate.OSFS{}
	}
	return fs.Exists(path)
}

var (
	reExpectedHash = regexp.MustCompile(`^[a-f0-9]{64}$`)
	reQuarantine   = regexp.MustCompile(`\bcom\.apple\.quarantine\b`)
	reRedactHeader = regexp.MustCompile(`(?i)\b(?:cookie|authorization|x-api-key)\s*:[^\r\n]*`)
	reRedactBearer = regexp.MustCompile(`(?i)\bBearer\s+\S+`)
	reRedactURL    = regexp.MustCompile(`(?i)https?://\S+`)
	reRedactEmail  = regexp.MustCompile(`(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}`)
)

// RedactDoctorOutput mirrors the exact replacement order in doctor().
func RedactDoctorOutput(text, homedir string) string {
	if homedir != "" {
		text = strings.ReplaceAll(text, homedir, "~")
	}
	text = reRedactHeader.ReplaceAllString(text, "[redacted header]")
	text = reRedactBearer.ReplaceAllString(text, "Bearer [redacted]")
	text = reRedactURL.ReplaceAllString(text, "[URL]")
	text = reRedactEmail.ReplaceAllString(text, "[email]")
	return text
}

type funcRunner struct {
	fn func(command string, args []string, env []string) platform.RunResult
}

func (f funcRunner) Run(command string, args []string, env []string) platform.RunResult {
	return f.fn(command, args, env)
}

// Doctor mirrors desktop-injector.js doctor. It performs read-only inspection.
// Windows builds are untested on real Windows hardware and append an explicit
// warning to the unsupported-platform message.
func Doctor(opts Options) string {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Platform != "darwin" {
		if opts.Platform == "win32" {
			return unsupportedMessage + "\nWarning: Windows support is untested on real hardware."
		}
		return unsupportedMessage
	}
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.FS == nil {
		opts.FS = locate.OSFS{}
	}
	if opts.Run == nil {
		opts.Run = timeoutRunner{}
	}
	locateFn := opts.Locate
	if locateFn == nil {
		locateFn = func() *locate.Install { return LocateDoctorApp(opts.Home, opts.FS) }
	}
	var uid int
	if opts.UID != nil {
		uid = *opts.UID
	} else {
		uid = os.Getuid()
	}

	install := locateFn()
	run := opts.Run
	probe := func(command string, args []string) *platform.RunResult {
		return probeResult(run, command, args)
	}

	var job *platform.RunResult
	statusRun := funcRunner{fn: func(_ string, args []string, _ []string) platform.RunResult {
		job = probe("/bin/launchctl", args)
		if job == nil {
			return platform.RunResult{Status: -1, Error: errors.New("unavailable")}
		}
		return *job
	}}
	status := heal.CollectHealStatus(heal.StatusOptions{
		Platform: "darwin",
		Home:     opts.Home,
		UID:      &uid,
		Locate:   func() *locate.Install { return install },
		Run:      statusRun,
		LogLimit: 50,
	})

	lines := []string{"=== Claude Count Usage doctor (read-only) ==="}
	lines = append(lines, "Claude app: "+func() string {
		if install != nil && install.AppPath != "" {
			return install.AppPath
		}
		return "not found"
	}())
	lines = append(lines, fmt.Sprintf("Patch state: %s (%s)", status.PatchState, status.PatchDetails))
	if install != nil {
		appPath := install.AppPath
		asarPath := install.AsarPath
		plist := filepath.Join(appPath, "Contents", "Info.plist")
		version := probeValue(probe("/usr/bin/plutil", []string{"-extract", "CFBundleShortVersionString", "raw", plist}))
		hash := ""
		if existsWith(opts.FS, plist) {
			hash = strings.ToLower(probeValue(probe("/usr/libexec/PlistBuddy", []string{
				"-c", "Print :ElectronAsarIntegrity:Resources/app.asar:hash", plist,
			})))
		}
		expected := ""
		if reExpectedHash.MatchString(hash) {
			expected = hash
		}
		actual := ""
		if info, err := asar.ReadHeaderMinimal(asarPath); err == nil {
			sum := sha256.Sum256(info.HeaderBuf)
			actual = hex.EncodeToString(sum[:])
		}
		versionDisplay := version
		if versionDisplay == "" {
			versionDisplay = "unavailable"
		}
		expectedDisplay := expected
		if expectedDisplay == "" {
			expectedDisplay = "unavailable"
		}
		actualDisplay := actual
		if actualDisplay == "" {
			actualDisplay = "unavailable"
		}
		lines = append(lines, "Claude version: "+versionDisplay)
		lines = append(lines, "Info.plist ASAR SHA-256: "+expectedDisplay)
		lines = append(lines, "ASAR header SHA-256: "+actualDisplay)
		integrity := "unknown"
		if expected != "" && actual != "" {
			if expected == actual {
				integrity = "match"
			} else {
				integrity = "MISMATCH"
			}
		}
		lines = append(lines, "Integrity: "+integrity)
		signature := probe("/usr/bin/codesign", []string{"--verify", "--deep", "--strict", appPath})
		if signature == nil {
			lines = append(lines, "codesign: unavailable")
		} else {
			state := "FAIL"
			if signature.Status == 0 {
				state = "pass"
			}
			lines = append(lines, fmt.Sprintf("codesign: %s (exit %d)", state, signature.Status))
		}
		attrs := probe("/usr/bin/xattr", []string{"-r", appPath})
		quarantine := "unknown"
		if attrs != nil && attrs.Status == 0 {
			value := probeValue(attrs)
			if reQuarantine.MatchString(value) {
				quarantine = "present"
			} else {
				quarantine = "absent"
			}
		}
		lines = append(lines, "Quarantine: "+quarantine)
	}

	agent := status.LaunchAgent
	plistExists := agent != nil && agent.PlistExists
	agentLoaded := agent != nil && agent.Loaded
	loaded := "unknown"
	if job != nil && (job.Status == 0 || job.Status == 113) {
		loaded = yesNo(agentLoaded)
	}
	lines = append(lines, fmt.Sprintf("LaunchAgent: plist=%s, loaded=%s", yesNo(plistExists), loaded))
	if plistExists {
		label := "Node"
		if status.HealFiles.Native {
			label = "Native agent"
		}
		lines = append(lines, fmt.Sprintf("%s executable: %s | Script exists: %s | Inside heal-agent: %s", label,
			yesNo(agent.Node.Executable), yesNo(agent.ScriptExists), yesNo(agent.ScriptInside)))
	}
	if !plistExists && !agentLoaded && !existsWith(opts.FS, status.AgentDir) {
		lines = append(lines, "Heal agent: not installed")
	} else {
		agentState := "complete"
		if len(status.MissingRuntimeFiles) > 0 {
			agentState = "missing " + strings.Join(status.MissingRuntimeFiles, ", ")
		}
		lines = append(lines, "Heal agent: "+agentState)
		version := status.Version
		if version == "" {
			version = "missing"
		}
		installedPatch := status.HealFiles.InstalledPatchVersion
		if installedPatch == "" {
			installedPatch = "missing"
		}
		match := yesNo(status.VersionMatches && status.HealFiles.PatchVersionMatches)
		lines = append(lines, fmt.Sprintf("VERSION: %s | PATCH_VERSION: %s | Expected: %s | Match: %s",
			version, installedPatch, asar.PatchVersion, match))
	}
	lines = append(lines, "Latest Claude crash report: "+latestClaudeCrash(opts.Home, opts.FS))
	lastExit := "unknown"
	if status.Log.LastExitCode != nil {
		lastExit = fmt.Sprintf("%d", *status.Log.LastExitCode)
	}
	lines = append(lines, "Last logged heal exit: "+lastExit)
	lines = append(lines, "heal.log (last 50 nonempty lines):")
	if len(status.Log.Lines) > 0 {
		lines = append(lines, status.Log.Lines...)
	} else {
		lines = append(lines, "(empty or unavailable)")
	}
	return RedactDoctorOutput(strings.Join(lines, "\n"), opts.Home)
}
