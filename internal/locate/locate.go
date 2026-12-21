package locate

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// DirEntry is the minimal directory entry shape used by the install resolvers.
type DirEntry struct {
	Name  string
	IsDir bool
}

// FS abstracts the file system probes used by location discovery.
type FS interface {
	Exists(path string) bool
	IsDir(path string) bool
	ReadDir(path string) ([]DirEntry, error)
}

// OSFS implements FS over the host operating system.
type OSFS struct{}

func (OSFS) Exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func (OSFS) IsDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func (OSFS) ReadDir(path string) ([]DirEntry, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	out := make([]DirEntry, 0, len(entries))
	for _, e := range entries {
		out = append(out, DirEntry{Name: e.Name(), IsDir: e.IsDir()})
	}
	return out, nil
}

// DefaultPlatform returns the Node os.platform() spelling for the host.
func DefaultPlatform() string {
	switch runtime.GOOS {
	case "darwin":
		return "darwin"
	case "windows":
		return "win32"
	default:
		return runtime.GOOS
	}
}

// HostPlatformForGo maps Go GOOS names to the Node spelling.
func HostPlatformForGo(goos string) string {
	switch goos {
	case "darwin":
		return "darwin"
	case "windows":
		return "win32"
	default:
		return goos
	}
}

// PathJoin joins path elements using Node's path.posix or path.win32 semantics.
func PathJoin(platform string, parts ...string) string {
	if platform == "win32" {
		return JoinWin(parts...)
	}
	return JoinPosix(parts...)
}

func JoinPosix(parts ...string) string {
	var filtered []string
	for _, p := range parts {
		if p != "" {
			filtered = append(filtered, p)
		}
	}
	if len(filtered) == 0 {
		return "."
	}
	joined := strings.Join(filtered, "/")
	// Collapse repeated slashes and resolve "." segments, approximating path.posix.normalize.
	abs := strings.HasPrefix(joined, "/")
	segments := strings.Split(joined, "/")
	var out []string
	for _, seg := range segments {
		switch seg {
		case "", ".":
			continue
		case "..":
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
		default:
			out = append(out, seg)
		}
	}
	res := strings.Join(out, "/")
	if abs {
		res = "/" + res
	}
	if res == "" {
		return "."
	}
	return res
}

func JoinWin(parts ...string) string {
	var filtered []string
	for _, p := range parts {
		if p != "" {
			filtered = append(filtered, p)
		}
	}
	if len(filtered) == 0 {
		return "."
	}
	first := filtered[0]
	joined := first
	for _, p := range filtered[1:] {
		if strings.HasSuffix(joined, "\\") || strings.HasSuffix(joined, "/") {
			joined += p
		} else {
			joined += "\\" + p
		}
	}
	joined = strings.ReplaceAll(joined, "/", "\\")
	drive := ""
	rest := joined
	if len(rest) >= 2 && rest[1] == ':' && ((rest[0] >= 'A' && rest[0] <= 'Z') || (rest[0] >= 'a' && rest[0] <= 'z')) {
		drive = rest[:2]
		rest = rest[2:]
	}
	abs := drive != "" || strings.HasPrefix(rest, "\\")
	segments := strings.Split(rest, "\\")
	var out []string
	for _, seg := range segments {
		switch seg {
		case "", ".":
			continue
		case "..":
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
		default:
			out = append(out, seg)
		}
	}
	body := strings.Join(out, "\\")
	if drive != "" {
		return drive + "\\" + body
	}
	if abs {
		return "\\" + body
	}
	if body == "" {
		return "."
	}
	return body
}

// Install is a located Claude Desktop installation.
type Install struct {
	AppPath    string
	VersionDir string
	AsarPath   string
	Platform   string
	Version    string
	Portable   bool
	Protected  bool
}

// Deps provides platform, home, environment and file system access for location.
type Deps struct {
	Platform     string
	Home         string
	Env          func(string) string
	FS           FS
	MacAppPaths  []string
	SearchRoots  []SearchRoot
	WindowsApps  string
	WindowAppsFS bool
}

// SearchRoot is a Windows search root; Dir may also be supplied through Portable.
type SearchRoot struct {
	Dir      string
	Portable bool
}

func defaultDeps(d Deps) Deps {
	if d.Platform == "" {
		d.Platform = DefaultPlatform()
	}
	if d.Home == "" {
		d.Home, _ = os.UserHomeDir()
	}
	if d.Env == nil {
		d.Env = os.Getenv
	}
	if d.FS == nil {
		d.FS = OSFS{}
	}
	if d.WindowsApps == "" {
		d.WindowsApps = `C:\Program Files\WindowsApps`
	}
	return d
}

// CcuRoot returns the ClaudeCountUsage data root for the platform, matching
// ccu-update.js ccuRoot(), desktop-injector.js ccuRoot() and wrapper-runtime.js.
func CcuRoot(platform, home string, env func(string) string) string {
	if env == nil {
		env = os.Getenv
	}
	switch platform {
	case "darwin":
		return JoinPosix(home, "Library", "Application Support", "ClaudeCountUsage")
	case "win32":
		appData := env("APPDATA")
		if appData == "" {
			appData = JoinWin(home, "AppData", "Roaming")
		}
		return JoinWin(appData, "ClaudeCountUsage")
	default:
		config := env("XDG_CONFIG_HOME")
		if config == "" {
			config = JoinPosix(home, ".config")
		}
		return JoinPosix(config, "ClaudeCountUsage")
	}
}

func ExtensionDir(root string) string { return filepath.Join(root, "extension") }
func RuntimeDir(root string) string   { return filepath.Join(root, "runtime") }
func StatePath(root string) string    { return filepath.Join(root, "state.json") }
func TempDir(root string) string      { return filepath.Join(root, "tmp") }

// BackupPath mirrors asarBackupPath(asarPath, runtimeDir).
func BackupPath(platform, asarPath, runtimeDir, home string, env func(string) string) string {
	if platform == "darwin" {
		if runtimeDir == "" {
			runtimeDir = CcuRoot(platform, home, env)
		}
		return JoinPosix(runtimeDir, "backup", "app.asar.original")
	}
	return asarPath + ".bak"
}

// LocateClaude mirrors desktop-injector.js locateClaude().
func LocateClaude(d Deps) *Install {
	d = defaultDeps(d)
	switch d.Platform {
	case "darwin":
		appPaths := d.MacAppPaths
		if len(appPaths) == 0 {
			appPaths = []string{"/Applications/Claude.app", JoinPosix(d.Home, "Applications", "Claude.app")}
		}
		for _, appPath := range appPaths {
			asarPath := JoinPosix(appPath, "Contents", "Resources", "app.asar")
			if d.FS.Exists(asarPath) {
				return &Install{AppPath: appPath, AsarPath: asarPath, Platform: "darwin"}
			}
		}
		return nil
	case "win32":
		portableDir := JoinWin(d.Home, "AppData", "Local", "ClaudeDesktopInjector", "Claude")
		if portableAsar := FindAsarUnder(d.FS, portableDir, 4, "win32"); portableAsar != "" {
			return &Install{AppPath: portableDir, AsarPath: portableAsar, Platform: "win32", Portable: true}
		}
		localAppData := d.Env("LOCALAPPDATA")
		if localAppData == "" {
			localAppData = JoinWin(d.Home, "AppData", "Local")
		}
		appData := d.Env("APPDATA")
		if appData == "" {
			appData = JoinWin(d.Home, "AppData", "Roaming")
		}
		candidateDirs := []string{
			JoinWin(localAppData, "Programs", "Claude"),
			JoinWin(appData, "Claude"),
			JoinWin(localAppData, "Claude"),
		}
		for _, dir := range candidateDirs {
			if asar := FindAsarUnder(d.FS, dir, 4, "win32"); asar != "" {
				return &Install{AppPath: dir, AsarPath: asar, Platform: "win32"}
			}
		}
		if d.FS.Exists(d.WindowsApps) {
			if entries, err := d.FS.ReadDir(d.WindowsApps); err == nil {
				for _, entry := range entries {
					if !strings.HasPrefix(strings.ToLower(entry.Name), "anthropicpbc.claude") {
						continue
					}
					dir := JoinWin(d.WindowsApps, entry.Name)
					if asar := FindAsarUnder(d.FS, dir, 4, "win32"); asar != "" {
						return &Install{AppPath: dir, AsarPath: asar, Platform: "win32", Protected: true}
					}
				}
			}
		}
		return nil
	}
	return nil
}

var skipAsarDirs = map[string]bool{"node_modules": true, "injected-extension": true, ".git": true}

// FindAsarUnder mirrors findAsarUnder(dir, maxDepth).
func FindAsarUnder(fsImpl FS, dir string, maxDepth int, platform string) string {
	if fsImpl == nil {
		fsImpl = OSFS{}
	}
	if platform == "" {
		platform = DefaultPlatform()
	}
	if !fsImpl.Exists(dir) || maxDepth < 0 {
		return ""
	}
	candidates := []string{
		PathJoin(platform, dir, "resources", "app.asar"),
		PathJoin(platform, dir, "app", "resources", "app.asar"),
		PathJoin(platform, dir, "Contents", "Resources", "app.asar"),
		PathJoin(platform, dir, "app.asar"),
	}
	for _, c := range candidates {
		if fsImpl.Exists(c) {
			return c
		}
	}
	entries, err := fsImpl.ReadDir(dir)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		if entry.IsDir && !skipAsarDirs[entry.Name] {
			if found := FindAsarUnder(fsImpl, PathJoin(platform, dir, entry.Name), maxDepth-1, platform); found != "" {
				return found
			}
		}
	}
	return ""
}

// SemverParts is the parse result of parseSemverParts.
type SemverParts struct {
	Core       []int
	Prerelease string
}

var semverPattern = regexp.MustCompile(`^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$`)
var appVersionPattern = regexp.MustCompile(`(?i)^app-(\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?)$`)

// ParseSemverParts mirrors heal/check.js parseSemverParts.
func ParseSemverParts(raw string) *SemverParts {
	match := semverPattern.FindStringSubmatch(raw)
	if match == nil {
		return nil
	}
	parts := strings.Split(match[1], ".")
	core := make([]int, len(parts))
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil {
			return nil
		}
		core[i] = n
	}
	return &SemverParts{Core: core, Prerelease: match[2]}
}

// CompareSemver mirrors heal/check.js compareSemver.
func CompareSemver(a, b string) int {
	pa := ParseSemverParts(a)
	pb := ParseSemverParts(b)
	if pa == nil && pb == nil {
		return 0
	}
	if pa == nil {
		return -1
	}
	if pb == nil {
		return 1
	}
	length := len(pa.Core)
	if len(pb.Core) > length {
		length = len(pb.Core)
	}
	for i := 0; i < length; i++ {
		da, db := 0, 0
		if i < len(pa.Core) {
			da = pa.Core[i]
		}
		if i < len(pb.Core) {
			db = pb.Core[i]
		}
		if da != db {
			if da < db {
				return -1
			}
			return 1
		}
	}
	if pa.Prerelease != "" && pb.Prerelease == "" {
		return -1
	}
	if pa.Prerelease == "" && pb.Prerelease != "" {
		return 1
	}
	if pa.Prerelease != "" && pb.Prerelease != "" && pa.Prerelease != pb.Prerelease {
		if compareUTF16(pa.Prerelease, pb.Prerelease) < 0 {
			return -1
		}
		return 1
	}
	return 0
}

func compareUTF16(a, b string) int {
	ua := utf16.Encode([]rune(a))
	ub := utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			if ua[i] < ub[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(ua) < len(ub):
		return -1
	case len(ua) > len(ub):
		return 1
	default:
		return 0
	}
}

// FindNewestWindowsAsarInDir mirrors heal/check.js findNewestWindowsAsarInDir.
func FindNewestWindowsAsarInDir(fsImpl FS, dir, platform string) *Install {
	if platform == "" {
		platform = "win32"
	}
	if fsImpl == nil {
		fsImpl = OSFS{}
	}
	if !fsImpl.Exists(dir) {
		return nil
	}
	entries, _ := fsImpl.ReadDir(dir)
	var versioned []Install
	for _, entry := range entries {
		if !entry.IsDir {
			continue
		}
		match := appVersionPattern.FindStringSubmatch(entry.Name)
		if match == nil {
			continue
		}
		asarPath := PathJoin(platform, dir, entry.Name, "resources", "app.asar")
		if !fsImpl.Exists(asarPath) {
			continue
		}
		versioned = append(versioned, Install{
			Version:    match[1],
			AppPath:    dir,
			VersionDir: PathJoin(platform, dir, entry.Name),
			AsarPath:   asarPath,
		})
	}
	if len(versioned) > 0 {
		sort.SliceStable(versioned, func(i, j int) bool {
			return CompareSemver(versioned[i].Version, versioned[j].Version) > 0
		})
		first := versioned[0]
		return &first
	}
	for _, rel := range []string{
		PathJoin(platform, "resources", "app.asar"),
		PathJoin(platform, "app", "resources", "app.asar"),
	} {
		asarPath := PathJoin(platform, dir, rel)
		if fsImpl.Exists(asarPath) {
			return &Install{AppPath: dir, VersionDir: dir, AsarPath: asarPath}
		}
	}
	return nil
}

// ResolveInstall mirrors heal/check.js resolveClaudeInstall.
func ResolveInstall(d Deps) *Install {
	d = defaultDeps(d)
	switch d.Platform {
	case "darwin":
		appPaths := d.MacAppPaths
		if len(appPaths) == 0 {
			appPaths = []string{"/Applications/Claude.app", JoinPosix(d.Home, "Applications", "Claude.app")}
		}
		for _, appPath := range appPaths {
			asarPath := JoinPosix(appPath, "Contents", "Resources", "app.asar")
			if d.FS.Exists(asarPath) {
				return &Install{AppPath: appPath, AsarPath: asarPath, Platform: "darwin"}
			}
		}
		return nil
	case "win32":
		localAppData := d.Env("LOCALAPPDATA")
		if localAppData == "" {
			localAppData = JoinWin(d.Home, "AppData", "Local")
		}
		appData := d.Env("APPDATA")
		if appData == "" {
			appData = JoinWin(d.Home, "AppData", "Roaming")
		}
		searchRoots := d.SearchRoots
		if len(searchRoots) == 0 {
			searchRoots = []SearchRoot{
				{Dir: JoinWin(d.Home, "AppData", "Local", "ClaudeDesktopInjector", "Claude"), Portable: true},
				{Dir: JoinWin(localAppData, "Programs", "Claude")},
				{Dir: JoinWin(appData, "Claude")},
				{Dir: JoinWin(localAppData, "Claude")},
			}
		}
		var firstFallback *Install
		for _, candidate := range searchRoots {
			found := FindNewestWindowsAsarInDir(d.FS, candidate.Dir, "win32")
			if found == nil {
				continue
			}
			result := *found
			result.Platform = "win32"
			if candidate.Portable {
				result.Portable = true
			}
			if found.Version != "" && !candidate.Portable {
				return &result
			}
			if firstFallback == nil {
				copyResult := result
				firstFallback = &copyResult
			}
		}
		return firstFallback
	}
	return nil
}
