package heal

import (
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

var HealModuleFiles = []string{"check.js", "runner.js", "scheduler.js", "status.js"}
var RuntimeExtraFiles = []string{"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js"}
var RuntimeFiles = []string{
	"desktop-injector.js", "wrapper-runtime.js", "ccu-update.js",
	"heal/check.js", "heal/runner.js", "heal/scheduler.js", "heal/status.js",
}

// PlistInfo is the parsed subset of a LaunchAgent plist used by status/doctor.
type PlistInfo struct {
	ProgramArguments  []string
	RunAtLoad         *bool
	StartInterval     *int
	ThrottleInterval  *int
	WatchPaths        []string
	StandardOutPath   string
	StandardErrorPath string
}

func unescapeXML(value string) string {
	r := strings.NewReplacer(
		"&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&amp;", "&",
	)
	return r.Replace(value)
}

// ParsePlistXML mirrors heal/status.js parsePlistXml.
func ParsePlistXML(xml string) PlistInfo {
	readKeyRaw := func(key string) (string, bool) {
		re := regexp.MustCompile(`(?s)<key>\s*` + regexp.QuoteMeta(key) + `\s*</key>\s*(.*?)(<key>|</dict>)`)
		m := re.FindStringSubmatch(xml)
		if m == nil {
			return "", false
		}
		return strings.TrimSpace(m[1]), true
	}
	readStrings := func(raw string, ok bool) []string {
		out := []string{}
		if !ok || raw == "" {
			return out
		}
		re := regexp.MustCompile(`(?s)<string>(.*?)</string>`)
		for _, m := range re.FindAllStringSubmatch(raw, -1) {
			out = append(out, unescapeXML(m[1]))
		}
		return out
	}
	readBool := func(key string) *bool {
		raw, ok := readKeyRaw(key)
		if !ok || raw == "" {
			return nil
		}
		if regexp.MustCompile(`<true\s*/>`).MatchString(raw) {
			v := true
			return &v
		}
		if regexp.MustCompile(`<false\s*/>`).MatchString(raw) {
			v := false
			return &v
		}
		return nil
	}
	readInteger := func(key string) *int {
		raw, ok := readKeyRaw(key)
		if !ok || raw == "" {
			return nil
		}
		m := regexp.MustCompile(`<integer>\s*(-?\d+)\s*</integer>`).FindStringSubmatch(raw)
		if m == nil {
			return nil
		}
		var v int
		_, err := fmt.Sscanf(m[1], "%d", &v)
		if err != nil {
			return nil
		}
		return &v
	}
	progRaw, progOK := readKeyRaw("ProgramArguments")
	watchRaw, watchOK := readKeyRaw("WatchPaths")
	outRaw, outOK := readKeyRaw("StandardOutPath")
	errRaw, errOK := readKeyRaw("StandardErrorPath")
	outStrings := readStrings(outRaw, outOK)
	errStrings := readStrings(errRaw, errOK)
	info := PlistInfo{
		ProgramArguments: readStrings(progRaw, progOK),
		RunAtLoad:        readBool("RunAtLoad"),
		StartInterval:    readInteger("StartInterval"),
		ThrottleInterval: readInteger("ThrottleInterval"),
		WatchPaths:       readStrings(watchRaw, watchOK),
	}
	if len(outStrings) > 0 {
		info.StandardOutPath = outStrings[0]
	}
	if len(errStrings) > 0 {
		info.StandardErrorPath = errStrings[0]
	}
	return info
}

// ExtractPatchVersion mirrors heal/status.js extractPatchVersion.
func ExtractPatchVersion(source string) string {
	m := regexp.MustCompile(`const\s+PATCH_VERSION\s*=\s*['"]([^'"]+)['"]`).FindStringSubmatch(source)
	if m == nil {
		return ""
	}
	return m[1]
}

// IsExecutableFile mirrors heal/status.js isExecutableFile.
func IsExecutableFile(filePath string) (exists bool, executable bool) {
	if filePath == "" {
		return false, false
	}
	info, err := os.Stat(filePath)
	if err != nil {
		return false, false
	}
	_ = info
	if accessExecutable(filePath) {
		return true, true
	}
	return true, false
}

func isRegularFile(file string) bool {
	if file == "" {
		return false
	}
	info, err := os.Stat(file)
	return err == nil && info.Mode().IsRegular()
}

var (
	reExplicitExit   = regexp.MustCompile(`(?i)\bexit(?:ed|Code)?\s*(?:=|with\s+status|:)?\s*(-?\d+)\b`)
	reDeferredHeal   = regexp.MustCompile(`(?i)Deferred heal\b`)
	reHealSucceeded  = regexp.MustCompile(`(?i)Heal succeeded\b`)
	reAlreadyPatched = regexp.MustCompile(`(?i)Already patched\b`)
	reHealFailed     = regexp.MustCompile(`(?i)Heal (?:failed|verification failed)\b`)
)

// ParseLastExitCode mirrors heal/status.js parseLastExitCode.
func ParseLastExitCode(lines []string) *int {
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		if m := reExplicitExit.FindStringSubmatch(line); m != nil {
			var v int
			_, _ = fmt.Sscanf(m[1], "%d", &v)
			return &v
		}
		if reDeferredHeal.MatchString(line) {
			v := 75
			return &v
		}
		if reHealSucceeded.MatchString(line) {
			v := 0
			return &v
		}
		if reAlreadyPatched.MatchString(line) {
			v := 0
			return &v
		}
		if reHealFailed.MatchString(line) {
			v := 1
			return &v
		}
	}
	return nil
}

// NodeInfo is the LaunchAgent node executable check result.
type NodeInfo struct {
	Path       string
	Exists     bool
	Executable bool
}

// LaunchAgentStatus mirrors the darwin launchAgent object in collectHealStatus.
type LaunchAgentStatus struct {
	ScriptInside      bool
	Label             string
	PlistPath         string
	PlistExists       bool
	Loaded            bool
	RunAtLoad         *bool
	StartInterval     *int
	WatchPaths        []string
	ProgramArguments  []string
	ScriptExists      bool
	StandardOutPath   string
	StandardErrorPath string
	Node              NodeInfo
}

// HealFilesStatus mirrors status.healFiles.
type HealFilesStatus struct {
	Native                bool
	Dir                   string
	Files                 map[string]bool
	AllPresent            bool
	InstalledPatchVersion string
	ExpectedPatchVersion  string
	PatchVersionMatches   bool
}

// LockStatus mirrors status.lock.
type LockStatus struct {
	Present    bool
	Path       string
	AgeSeconds int
	AgeKnown   bool
	Stale      bool
}

// LogStatus mirrors status.log.
type LogStatus struct {
	Path                   string
	Lines                  []string
	LastExitCode           *int
	DuplicateLinesPossible bool
}

// HealStatus mirrors collectHealStatus's result.
type HealStatus struct {
	Platform            string
	InstallPath         string
	PatchState          string
	PatchDetails        string
	ClaudeRunning       bool
	LaunchAgent         *LaunchAgentStatus
	AgentDir            string
	AgentDirExists      bool
	Version             string
	VersionMatches      bool
	MissingRuntimeFiles []string
	HealFiles           HealFilesStatus
	Lock                LockStatus
	Log                 LogStatus
}

// StatusOptions configures CollectHealStatus.
type StatusOptions struct {
	Platform             string
	Home                 string
	Env                  func(string) string
	Root                 string
	UID                  *int
	Label                string
	ExpectedPatchVersion string
	LogLimit             int
	Now                  func() int64
	Locate               func() *locate.Install
	IsClaudeRunning      func() bool
	Run                  platform.Runner
}

// CollectHealStatus mirrors heal/status.js collectHealStatus.
func CollectHealStatus(opts StatusOptions) HealStatus {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.Env == nil {
		opts.Env = os.Getenv
	}
	if opts.Root == "" {
		opts.Root = locate.CcuRoot(opts.Platform, opts.Home, opts.Env)
	}
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.ExpectedPatchVersion == "" {
		opts.ExpectedPatchVersion = asar.PatchVersion
	}
	if opts.LogLimit == 0 {
		opts.LogLimit = 20
	}
	if opts.Now == nil {
		opts.Now = func() int64 { return time.Now().UnixMilli() }
	}
	if opts.Locate == nil {
		opts.Locate = func() *locate.Install {
			return locate.ResolveInstall(locate.Deps{Platform: opts.Platform, Home: opts.Home, Env: opts.Env})
		}
	}
	if opts.IsClaudeRunning == nil {
		opts.IsClaudeRunning = func() bool { return false }
	}
	if opts.Run == nil {
		opts.Run = platform.DefaultRunner()
	}

	install := opts.Locate()
	asarPath := ""
	if install != nil {
		asarPath = install.AsarPath
	}
	patchResult := asar.CheckResult{State: "missing", Details: "Claude Desktop installation not found"}
	if asarPath != "" {
		patchResult = asar.CheckPatch(asarPath, opts.ExpectedPatchVersion)
	}
	claudeRunning := opts.IsClaudeRunning()

	runtimeRoot := filepath.Join(opts.Root, "heal-agent")
	healDir := filepath.Join(runtimeRoot, "heal")
	version := ""
	if data, err := os.ReadFile(filepath.Join(runtimeRoot, "VERSION")); err == nil {
		version = strings.TrimSpace(string(data))
	}
	requiredRuntime := append(append([]string{}, RuntimeFiles...), "VERSION")
	native := isRegularFile(filepath.Join(runtimeRoot, nativeName(opts.Platform)))
	if native {
		requiredRuntime = []string{nativeName(opts.Platform), "VERSION"}
	}
	missing := []string{}
	missingSet := map[string]bool{}
	for _, name := range requiredRuntime {
		if !isRegularFile(filepath.Join(runtimeRoot, name)) {
			missing = append(missing, name)
			missingSet[name] = true
		}
	}
	healFilePresence := map[string]bool{}
	installedPatchVersion := ""
	for _, name := range HealModuleFiles {
		full := filepath.Join(healDir, name)
		present := !missingSet[filepath.Join("heal", name)]
		healFilePresence[name] = present
		if present && name == "check.js" {
			if data, err := os.ReadFile(full); err == nil {
				installedPatchVersion = ExtractPatchVersion(string(data))
			} else {
				installedPatchVersion = ""
			}
		}
	}
	allHealFilesPresent := true
	for _, name := range HealModuleFiles {
		if !healFilePresence[name] {
			allHealFilesPresent = false
			break
		}
	}
	if native {
		installedPatchVersion = version
	}
	patchVersionMatches := installedPatchVersion != "" && installedPatchVersion == opts.ExpectedPatchVersion

	lockPath := filepath.Join(opts.Root, "heal.lock")
	lock := LockStatus{Present: false, Path: lockPath}
	if _, err := os.Stat(lockPath); err == nil {
		var ageMs int64
		ageKnown := false
		if info, serr := os.Stat(lockPath); serr == nil {
			ageMs = opts.Now() - info.ModTime().UnixMilli()
			if ageMs < 0 {
				ageMs = 0
			}
			ageKnown = true
		}
		lock = LockStatus{Present: true, Path: lockPath, AgeKnown: ageKnown}
		if ageKnown {
			lock.AgeSeconds = int(math.Round(float64(ageMs) / 1000))
			lock.Stale = ageMs >= 10*60*1000
		}
	}

	logPath := filepath.Join(opts.Root, "logs", "heal.log")
	logLines := []string{}
	var lastExitCode *int
	if data, err := os.ReadFile(logPath); err == nil {
		allLines := []string{}
		for _, line := range regexp.MustCompile(`\r?\n`).Split(string(data), -1) {
			if line != "" {
				allLines = append(allLines, line)
			}
		}
		if opts.LogLimit > 0 && len(allLines) > opts.LogLimit {
			logLines = allLines[len(allLines)-opts.LogLimit:]
		} else {
			logLines = allLines
		}
		lastExitCode = ParseLastExitCode(allLines)
	}

	var launchAgent *LaunchAgentStatus
	if opts.Platform == "darwin" {
		plistPath := LaunchAgentPath(opts.Home, opts.Label)
		plistExists := false
		if _, err := os.Stat(plistPath); err == nil {
			plistExists = true
		}
		parsed := PlistInfo{ProgramArguments: []string{}, WatchPaths: []string{}}
		nodeInfo := NodeInfo{}
		if plistExists {
			if data, err := os.ReadFile(plistPath); err == nil {
				parsed = ParsePlistXML(string(data))
				nodePath := ""
				if len(parsed.ProgramArguments) > 0 {
					nodePath = parsed.ProgramArguments[0]
				}
				exists, executable := IsExecutableFile(nodePath)
				nodeInfo = NodeInfo{Path: nodePath, Exists: exists, Executable: executable}
			}
		}
		loaded := false
		if opts.UID != nil {
			launchTarget := fmt.Sprintf("gui/%d/%s", *opts.UID, opts.Label)
			res := opts.Run.Run("launchctl", []string{"print", launchTarget}, []string{"encoding=utf8", "stdio=ignore"})
			loaded = res.Error == nil && res.Status == 0
		}
		scriptPath := ""
		if len(parsed.ProgramArguments) > 1 {
			scriptPath = parsed.ProgramArguments[1]
			if scriptPath == "--heal" && nodeInfo.Path == filepath.Join(runtimeRoot, "ccu") {
				scriptPath = nodeInfo.Path
			}
		}
		scriptInside := false
		if scriptPath != "" && filepath.IsAbs(scriptPath) {
			realRoot, err1 := filepath.EvalSymlinks(runtimeRoot)
			realScript, err2 := filepath.EvalSymlinks(scriptPath)
			if err1 == nil && err2 == nil {
				if rel, err := filepath.Rel(realRoot, realScript); err == nil {
					scriptInside = strings.HasPrefix(scriptPath, runtimeRoot+string(filepath.Separator)) &&
						rel != "" && rel != "." && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)
				}
			}
		}
		scriptExists := false
		if scriptPath != "" {
			scriptExists = isRegularFile(scriptPath)
		}
		launchAgent = &LaunchAgentStatus{
			ScriptInside:      scriptInside,
			Label:             opts.Label,
			PlistPath:         plistPath,
			PlistExists:       plistExists,
			Loaded:            loaded,
			RunAtLoad:         parsed.RunAtLoad,
			StartInterval:     parsed.StartInterval,
			WatchPaths:        parsed.WatchPaths,
			ProgramArguments:  parsed.ProgramArguments,
			ScriptExists:      scriptExists,
			StandardOutPath:   parsed.StandardOutPath,
			StandardErrorPath: parsed.StandardErrorPath,
			Node:              nodeInfo,
		}
	}

	logDupRisk := false
	if launchAgent != nil && launchAgent.PlistExists && launchAgent.ScriptExists &&
		launchAgent.StandardErrorPath == logPath {
		hasHeal := false
		hasDryRun := false
		for _, arg := range launchAgent.ProgramArguments {
			if arg == "--heal" {
				hasHeal = true
			}
			if arg == "--dry-run" {
				hasDryRun = true
			}
		}
		logDupRisk = hasHeal && !hasDryRun
	}

	return HealStatus{
		Platform:            opts.Platform,
		InstallPath:         asarPath,
		PatchState:          patchResult.State,
		PatchDetails:        patchResult.Details,
		ClaudeRunning:       claudeRunning,
		LaunchAgent:         launchAgent,
		AgentDir:            runtimeRoot,
		AgentDirExists:      pathExists(runtimeRoot),
		Version:             version,
		VersionMatches:      version == opts.ExpectedPatchVersion,
		MissingRuntimeFiles: missing,
		HealFiles: HealFilesStatus{
			Native:                native,
			Dir:                   healDir,
			Files:                 healFilePresence,
			AllPresent:            allHealFilesPresent,
			InstalledPatchVersion: installedPatchVersion,
			ExpectedPatchVersion:  opts.ExpectedPatchVersion,
			PatchVersionMatches:   patchVersionMatches,
		},
		Lock: lock,
		Log: LogStatus{
			Path:                   logPath,
			Lines:                  logLines,
			LastExitCode:           lastExitCode,
			DuplicateLinesPossible: logDupRisk,
		},
	}
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// FormatHealStatus mirrors heal/status.js formatHealStatus.
func FormatHealStatus(status HealStatus) string {
	lines := []string{}
	lines = append(lines, "=== Self-Heal Status ===")
	lines = append(lines, "Platform: "+status.Platform)
	installPath := status.InstallPath
	if installPath == "" {
		installPath = "(not found)"
	}
	lines = append(lines, "Install path: "+installPath)
	lines = append(lines, fmt.Sprintf("Patch state: %s (%s)", status.PatchState, status.PatchDetails))
	running := "no"
	if status.ClaudeRunning {
		running = "yes"
	}
	lines = append(lines, "Claude running: "+running)

	if status.Platform == "darwin" && status.LaunchAgent != nil {
		la := status.LaunchAgent
		lines = append(lines, "")
		lines = append(lines, "LaunchAgent:")
		lines = append(lines, "  Label: "+la.Label)
		plistState := "not registered"
		if la.PlistExists {
			plistState = "exists"
		}
		lines = append(lines, fmt.Sprintf("  Plist: %s (%s)", plistState, la.PlistPath))
		loaded := "no"
		if la.Loaded {
			loaded = "yes"
		}
		lines = append(lines, "  Loaded in launchctl: "+loaded)
		if la.PlistExists {
			runAtLoad := "unknown"
			if la.RunAtLoad != nil {
				if *la.RunAtLoad {
					runAtLoad = "true"
				} else {
					runAtLoad = "false"
				}
			}
			lines = append(lines, "  RunAtLoad: "+runAtLoad)
			startInterval := "unknown"
			if la.StartInterval != nil {
				startInterval = fmt.Sprintf("%d", *la.StartInterval)
			}
			lines = append(lines, "  StartInterval: "+startInterval)
			watch := "(none)"
			if len(la.WatchPaths) > 0 {
				watch = strings.Join(la.WatchPaths, ", ")
			}
			lines = append(lines, "  WatchPaths: "+watch)
			nodePath := la.Node.Path
			if nodePath == "" {
				nodePath = "(missing)"
			}
			exists := yesNo(la.Node.Exists)
			executable := yesNo(la.Node.Executable)
			label := "Node"
			if filepath.Base(nodePath) == "ccu" {
				label = "Native agent"
			}
			lines = append(lines, fmt.Sprintf("  %s path: %s (exists=%s, executable=%s)", label, nodePath, exists, executable))
		}
	} else {
		lines = append(lines, "")
		lines = append(lines, "LaunchAgent: (not applicable on this platform)")
	}

	lines = append(lines, "")
	missing := status.MissingRuntimeFiles
	agent := status.LaunchAgent
	script := "n/a"
	if agent != nil && agent.PlistExists {
		if agent.ScriptExists {
			script = "yes"
		} else {
			script = "no"
		}
	}
	lines = append(lines, "Heal agent directory: "+status.AgentDir)
	if agent != nil && !agent.PlistExists && !agent.Loaded && !status.AgentDirExists {
		lines = append(lines, "Self-heal is not enabled.")
	} else {
		version := status.Version
		if version == "" {
			version = "(missing)"
		}
		prefix := ""
		if !status.VersionMatches {
			prefix = "ERROR: "
		}
		expected := status.HealFiles.ExpectedPatchVersion
		lines = append(lines, fmt.Sprintf("%sVERSION: %s (expected %s)", prefix, version, expected))
		errorPrefix := ""
		if len(missing) > 0 || script == "no" {
			errorPrefix = "ERROR: "
		}
		if agent != nil && agent.PlistExists && agent.ScriptExists && !agent.ScriptInside {
			scriptPath := ""
			if len(agent.ProgramArguments) > 1 {
				scriptPath = agent.ProgramArguments[1]
			}
			lines = append(lines, "ERROR: Plist script outside heal-agent: "+scriptPath)
		}
		complete := "yes"
		if len(missing) > 0 {
			complete = "no (missing: " + strings.Join(missing, ", ") + ")"
		}
		lines = append(lines, fmt.Sprintf("%sRuntime files complete: %s | Plist script exists: %s", errorPrefix, complete, script))
		if status.HealFiles.Native {
			lines = append(lines, "Native Go agent")
		} else {
			lines = append(lines, fmt.Sprintf("Heal files (%s):", status.HealFiles.Dir))
			for _, name := range HealModuleFiles {
				state := "missing"
				if status.HealFiles.Files[name] {
					state = "present"
				}
				lines = append(lines, fmt.Sprintf("  %s: %s", name, state))
			}
		}
		installed := status.HealFiles.InstalledPatchVersion
		if installed == "" {
			installed = "(missing)"
		}
		match := "no"
		if status.HealFiles.PatchVersionMatches {
			match = "yes"
		}
		lines = append(lines, fmt.Sprintf("  PATCH_VERSION: installed=%s, expected=%s, match=%s", installed, status.HealFiles.ExpectedPatchVersion, match))
	}

	lines = append(lines, "")
	if status.Lock.Present {
		ageLabel := "unknown age"
		if status.Lock.AgeKnown {
			ageLabel = fmt.Sprintf("%ds", status.Lock.AgeSeconds)
		}
		stale := ""
		if status.Lock.Stale {
			stale = ", STALE"
		}
		lines = append(lines, fmt.Sprintf("Lock file: present (%s%s) (%s)", ageLabel, stale, status.Lock.Path))
	} else {
		lines = append(lines, "Lock file: absent ("+status.Lock.Path+")")
	}

	lastExit := "(not logged)"
	if status.Log.LastExitCode != nil {
		lastExit = fmt.Sprintf("%d", *status.Log.LastExitCode)
	}
	lines = append(lines, "Last exit code: "+lastExit)
	lines = append(lines, "Log file: "+status.Log.Path)
	if len(status.Log.Lines) > 0 {
		lines = append(lines, fmt.Sprintf("Last %d line(s) of heal.log:", len(status.Log.Lines)))
		for _, line := range status.Log.Lines {
			lines = append(lines, "  "+line)
		}
	} else {
		lines = append(lines, "Last lines of heal.log: (empty or absent)")
	}

	if status.Log.DuplicateLinesPossible {
		lines = append(lines, "Warning: LaunchAgent stderr and healLogger both write macOS static verification failures to heal.log. Those messages may appear twice.")
	}

	if status.Platform == "darwin" && status.LaunchAgent != nil {
		lines = append(lines, "")
		if status.LaunchAgent.PlistExists {
			lines = append(lines, "Hint: disable with `node desktop-injector.js --disable-heal [--purge] [--print-only]` (re-register: `--enable-heal-only`).")
		} else {
			lines = append(lines, "Hint: enable with `node desktop-injector.js --enable-heal-only [--print-only]` (disable: `--disable-heal`).")
		}
	}
	if status.Platform == "win32" {
		lines = append(lines, "Warning: Windows support is untested on real hardware.")
	}
	return strings.Join(lines, "\n")
}

func yesNo(v bool) string {
	if v {
		return "yes"
	}
	return "no"
}

// ValidateLaunchAgentPaths mirrors heal/status.js validateLaunchAgentPaths.
type PathValidation struct {
	OK     bool
	Errors []string
}

func ValidateLaunchAgentPaths(nodePath, scriptPath, runtimeRoot string) PathValidation {
	errs := []string{}
	if nodePath == "" || !filepath.IsAbs(nodePath) {
		display := nodePath
		if display == "" {
			display = "(empty)"
		}
		errs = append(errs, "Node path must be absolute: "+display)
	}
	if scriptPath == "" || !filepath.IsAbs(scriptPath) {
		display := scriptPath
		if display == "" {
			display = "(empty)"
		}
		errs = append(errs, "Heal script path must be absolute: "+display)
	}
	if runtimeRoot != "" && scriptPath != "" && filepath.IsAbs(scriptPath) {
		absRoot, _ := filepath.Abs(runtimeRoot)
		absScript, _ := filepath.Abs(scriptPath)
		rel, err := filepath.Rel(absRoot, absScript)
		if err != nil || rel == "." || rel == "" || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			errs = append(errs, fmt.Sprintf("Heal script path must live inside ClaudeCountUsage heal-agent (%s): %s", runtimeRoot, scriptPath))
		}
	}
	return PathValidation{OK: len(errs) == 0, Errors: errs}
}

// FileCopy is one source-to-destination copy in a registration plan.
type FileCopy struct {
	From string
	To   string
}

// RegistrationPlan mirrors heal/status.js buildHealRegistrationPlan result.
type RegistrationPlan struct {
	Platform    string
	NodePath    string
	ScriptPath  string
	LogPath     string
	PlistPath   string
	Plist       string
	Commands    [][]string
	TaskNames   []string
	FilesToCopy []FileCopy
}

// PlanOptions configures BuildHealRegistrationPlan.
type PlanOptions struct {
	NativeAgent string
	Platform    string
	SourceDir   string
	Root        string
	NodePath    string
	Home        string
	Label       string
	TaskName    string
	Env         func(string) string
}

// DefaultNodePath supports legacy JavaScript registration plans.
func DefaultNodePath(env func(string) string) string {
	if env == nil {
		env = os.Getenv
	}
	if v := strings.TrimSpace(env("CCU_NODE_PATH")); v != "" {
		return v
	}
	if p, err := exec.LookPath("node"); err == nil {
		return p
	}
	return "node"
}

func nativeName(platform string) string {
	if platform == "win32" {
		return "ccu.exe"
	}
	return "ccu"
}

func BuildHealRegistrationPlan(opts PlanOptions) (*RegistrationPlan, error) {
	if opts.Platform == "" {
		opts.Platform = platform.DefaultPlatform()
	}
	if opts.Home == "" {
		opts.Home, _ = os.UserHomeDir()
	}
	if opts.Env == nil {
		opts.Env = os.Getenv
	}
	if opts.Root == "" {
		opts.Root = locate.CcuRoot(opts.Platform, opts.Home, opts.Env)
	}
	if opts.NodePath == "" && opts.NativeAgent == "" {
		opts.NodePath = DefaultNodePath(opts.Env)
	}
	if opts.Label == "" {
		opts.Label = LaunchAgentLabel
	}
	if opts.TaskName == "" {
		opts.TaskName = WinTaskName
	}
	destRuntime := filepath.Join(opts.Root, "heal-agent")
	logPath := filepath.Join(opts.Root, "logs", "heal-launchd.log")
	var scriptPath string
	var files []FileCopy
	if opts.NativeAgent != "" {
		if !filepath.IsAbs(opts.NativeAgent) || !filepath.IsAbs(destRuntime) {
			return nil, fmt.Errorf("native agent paths must be absolute")
		}
		scriptPath = filepath.Join(destRuntime, nativeName(opts.Platform))
		files = []FileCopy{{From: opts.NativeAgent, To: scriptPath}}
		opts.NodePath = ""
	} else {
		scriptPath = filepath.Join(destRuntime, "desktop-injector.js")
		for _, name := range RuntimeFiles {
			files = append(files, FileCopy{From: filepath.Join(opts.SourceDir, name), To: filepath.Join(destRuntime, name)})
		}
		if validation := ValidateLaunchAgentPaths(opts.NodePath, scriptPath, destRuntime); !validation.OK {
			return nil, fmt.Errorf("%s", strings.Join(validation.Errors, "; "))
		}
	}
	if opts.Platform == "darwin" {
		plistPath := LaunchAgentPath(opts.Home, opts.Label)
		plist := BuildLaunchAgentPlist(LaunchAgentOptions{
			Label:            opts.Label,
			ProgramArguments: agentArgs(opts.NodePath, scriptPath),
			LogPath:          logPath,
		})
		commands := [][]string{
			{"launchctl", "unload", plistPath},
			{"launchctl", "load", plistPath},
		}
		return &RegistrationPlan{
			Platform: opts.Platform, NodePath: opts.NodePath, ScriptPath: scriptPath,
			LogPath: logPath, PlistPath: plistPath, Plist: plist,
			Commands: commands, FilesToCopy: files,
		}, nil
	}
	if opts.Platform == "win32" {
		sch := BuildSchtasksCommands(opts.TaskName, opts.NodePath, scriptPath, 0)
		commands := make([][]string, 0, len(sch.CreateCommands))
		for _, args := range sch.CreateCommands {
			commands = append(commands, append([]string{"schtasks"}, args...))
		}
		return &RegistrationPlan{
			Platform: opts.Platform, NodePath: opts.NodePath, ScriptPath: scriptPath,
			LogPath: logPath, Commands: commands, TaskNames: sch.TaskNames, FilesToCopy: files,
		}, nil
	}
	return &RegistrationPlan{
		Platform: opts.Platform, NodePath: opts.NodePath, ScriptPath: scriptPath,
		LogPath: logPath, Commands: [][]string{}, FilesToCopy: files,
	}, nil
}

// FormatHealRegistrationPreview mirrors formatHealRegistrationPreview.
func FormatHealRegistrationPreview(plan *RegistrationPlan) string {
	lines := []string{}
	lines = append(lines, "=== Self-Heal Registration Preview (--print-only; no changes made) ===")
	lines = append(lines, "Platform: "+plan.Platform)
	if plan.NodePath == "" {
		lines = append(lines, "Native agent: "+plan.ScriptPath)
	} else {
		lines = append(lines, "Node path: "+plan.NodePath, "Script path: "+plan.ScriptPath)
	}
	lines = append(lines, "Log path: "+plan.LogPath)
	if plan.PlistPath != "" {
		lines = append(lines, "Plist path: "+plan.PlistPath)
	}
	if len(plan.TaskNames) > 0 {
		lines = append(lines, "Task names: "+strings.Join(plan.TaskNames, ", "))
	}
	lines = append(lines, "")
	lines = append(lines, "Files that would be copied:")
	for _, item := range plan.FilesToCopy {
		lines = append(lines, fmt.Sprintf("  %s -> %s", item.From, item.To))
	}
	lines = append(lines, "")
	lines = append(lines, fmt.Sprintf("Generate %s = %s", filepath.Join(filepath.Dir(plan.ScriptPath), "VERSION"), asar.PatchVersion))
	lines = append(lines, "Commands that would be run:")
	if len(plan.Commands) > 0 {
		for _, cmd := range plan.Commands {
			lines = append(lines, "  "+strings.Join(cmd, " "))
		}
	} else {
		lines = append(lines, "  (none on this platform)")
	}
	if plan.Plist != "" {
		lines = append(lines, "")
		lines = append(lines, "Plist XML that would be written:")
		lines = append(lines, strings.TrimRight(plan.Plist, "\n"))
	}
	return strings.Join(lines, "\n")
}
