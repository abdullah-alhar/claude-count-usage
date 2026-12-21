package update

import (
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/evanw/esbuild/pkg/api"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
)

const (
	AppDirName       = "ClaudeCountUsage"
	StateFile        = "state.json"
	ReleasePublicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAt+2pLNw45tuG5xcdqOkSVPIBw6XrynEIHkWq9yE2i0c=
-----END PUBLIC KEY-----`
)

// RuntimeFiles mirrors RUNTIME_FILES in desktop-injector.js.
var RuntimeFiles = []string{"wrapper-runtime.js", "ccu-update.js"}

var semverThree = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

// StateField is one ordered key/value update for state.json.
type StateField struct {
	Key   string
	Value *asar.Value
}

// ReadState mirrors ccu-update.js readState. Missing or invalid state is {}.
func ReadState(root string) *asar.Value {
	data, err := os.ReadFile(locate.StatePath(root))
	if err != nil {
		return asar.NewObject()
	}
	parsed, err := asar.ParseJSON(data)
	if err != nil || parsed == nil || parsed.Kind != asar.Object {
		return asar.NewObject()
	}
	return parsed
}

// WriteState mirrors ccu-update.js writeState. Errors are intentionally
// swallowed to match Node's empty catch, and the merged state is returned.
func WriteState(root string, fields ...StateField) *asar.Value {
	next := ReadState(root)
	for _, field := range fields {
		next.Set(field.Key, field.Value)
	}
	func() {
		if err := os.MkdirAll(root, 0o777); err != nil {
			return
		}
		tmp := locate.StatePath(root) + ".tmp"
		if err := os.WriteFile(tmp, asar.MarshalIndent2(next), 0o666); err != nil {
			return
		}
		_ = os.Rename(tmp, locate.StatePath(root))
	}()
	return next
}

// ReadExtensionVersion mirrors ccu-update.js readExtensionVersion.
func ReadExtensionVersion(dir string) (string, error) {
	data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return "", err
	}
	parsed, err := asar.ParseJSON(data)
	if err != nil {
		return "", err
	}
	if parsed == nil || parsed.Kind != asar.Object {
		return "", nil
	}
	version, ok := parsed.Get("version")
	if !ok || version == nil {
		return "", nil
	}
	if str, ok := version.StringValue(); ok {
		return str, nil
	}
	return asar.StringifyJSON(version), nil
}

// ExtensionIDForPath mirrors ccu-update.js extensionIdForPath for the host.
func ExtensionIDForPath(dir string) string {
	return ExtensionIDForPathPlatform(locate.DefaultPlatform(), dir)
}

// ExtensionIDForPathPlatform computes the Chromium extension ID for a path on
// the given Node platform spelling ("win32" uses UTF-16LE and uppercases a
// lowercase drive prefix).
func ExtensionIDForPathPlatform(platform, dir string) string {
	normalized := dir
	var payload []byte
	if platform == "win32" {
		if len(dir) >= 2 && dir[1] == ':' && dir[0] >= 'a' && dir[0] <= 'z' {
			normalized = strings.ToUpper(dir[:1]) + dir[1:]
		}
		units := utf16.Encode([]rune(normalized))
		payload = make([]byte, 0, len(units)*2)
		for _, unit := range units {
			payload = append(payload, byte(unit), byte(unit>>8))
		}
	} else {
		payload = []byte(normalized)
	}
	sum := sha256.Sum256(payload)
	hexDigits := hex.EncodeToString(sum[:])[:32]
	out := make([]byte, len(hexDigits))
	for i := 0; i < len(hexDigits); i++ {
		n := hexDigits[i]
		if n >= 'a' {
			n = n - 'a' + 10
		} else {
			n = n - '0'
		}
		out[i] = byte('a' + n)
	}
	return string(out)
}

func copyFileMode(src, dest string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o777); err != nil {
		return err
	}
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func copyTreeFiltered(src, dest string, skipLock bool) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := os.MkdirAll(dest, 0o777); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if skipLock && entry.Name() == "LOCK" {
				continue
			}
			if err := copyTreeFiltered(filepath.Join(src, entry.Name()), filepath.Join(dest, entry.Name()), skipLock); err != nil {
				return err
			}
		}
		return nil
	}
	return copyFileMode(src, dest)
}

// CopyTree mirrors ccu-update.js copyTree (follows symlinks through stat).
func CopyTree(src, dest string) error {
	return copyTreeFiltered(src, dest, false)
}

// MigrateExtensionSettings mirrors ccu-update.js migrateExtensionSettings.
func MigrateExtensionSettings(storage, sourceDir, destDir string) error {
	return MigrateExtensionSettingsPlatform(locate.DefaultPlatform(), storage, sourceDir, destDir)
}

// MigrateExtensionSettingsPlatform is MigrateExtensionSettings for an explicit
// Node platform spelling.
func MigrateExtensionSettingsPlatform(platform, storage, sourceDir, destDir string) error {
	for _, name := range []string{"Local Extension Settings", "Sync Extension Settings"} {
		parent := filepath.Join(storage, name)
		source := filepath.Join(parent, ExtensionIDForPathPlatform(platform, sourceDir))
		dest := filepath.Join(parent, ExtensionIDForPathPlatform(platform, destDir))
		if pathExists(dest) || !pathExists(source) {
			continue
		}
		temporary, err := os.MkdirTemp(parent, "ccu-settings-")
		if err != nil {
			return err
		}
		func() {
			defer os.RemoveAll(temporary)
			if copyErr := copyTreeFiltered(source, temporary, true); copyErr != nil {
				err = copyErr
				return
			}
			if renameErr := os.Rename(temporary, dest); renameErr != nil {
				err = renameErr
			}
		}()
		if err != nil {
			return err
		}
	}
	return nil
}

// Sha256File mirrors ccu-update.js sha256File.
func Sha256File(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// NormalizeSha mirrors ccu-update.js normalizeSha.
func NormalizeSha(value string) string {
	out := strings.ToLower(strings.TrimSpace(value))
	out = strings.TrimPrefix(out, "sha256:")
	return out
}

func pathExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// Package is a validated release package directory.
type Package struct {
	Version      string
	ExtensionDir string
	RuntimeDir   string
}

// ValidatePackageDir mirrors ccu-update.js validatePackageDir.
func ValidatePackageDir(packageDir, expectedVersion string) (*Package, error) {
	ext := filepath.Join(packageDir, "extension")
	runtime := filepath.Join(packageDir, "runtime")
	manifestData, err := os.ReadFile(filepath.Join(ext, "manifest.json"))
	if err != nil {
		return nil, err
	}
	manifest, err := asar.ParseJSON(manifestData)
	if err != nil {
		return nil, err
	}
	versionData, err := os.ReadFile(filepath.Join(packageDir, "version.json"))
	if err != nil {
		return nil, err
	}
	versionValue, err := asar.ParseJSON(versionData)
	if err != nil {
		return nil, err
	}
	versionNode, _ := versionValue.Get("version")
	version, _ := versionNode.StringValue()
	if versionNode == nil || !superString(versionNode) || !semverThree.MatchString(version) ||
		!manifestVersionMatches(manifest, version) ||
		(expectedVersion != "" && expectedVersion != version) {
		return nil, errors.New("Update package version does not match the release")
	}
	// Parse without executing scripts or following source map URLs.
	for _, name := range RuntimeFiles {
		src, err := os.ReadFile(filepath.Join(runtime, name))
		if err != nil {
			return nil, err
		}
		result := api.Transform(string(src), api.TransformOptions{Sourcefile: name, Loader: api.LoaderJS, LogLevel: api.LogLevelSilent})
		if len(result.Errors) > 0 {
			return nil, fmt.Errorf("invalid JavaScript in %s: %s", name, result.Errors[0].Text)
		}
	}
	for _, name := range []string{"background.js", "bg-components/update-check.js", "content-components/settings_card.js"} {
		info, err := os.Stat(filepath.Join(ext, name))
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, errors.New("Update package is missing " + name)
		}
	}
	return &Package{Version: version, ExtensionDir: ext, RuntimeDir: runtime}, nil
}

func superString(v *asar.Value) bool { return v != nil && v.Kind == asar.String }

func manifestVersionMatches(manifest *asar.Value, version string) bool {
	if manifest == nil || manifest.Kind != asar.Object {
		return false
	}
	node, ok := manifest.Get("version")
	if !ok || node == nil || node.Kind != asar.String {
		return false
	}
	return node.Str == version
}

// RenameWithRetry mirrors ccu-update.js renameWithRetry.
func RenameWithRetry(from, to string, attempts int) error {
	if attempts <= 0 {
		attempts = 8
	}
	for attempt := 1; ; attempt++ {
		err := os.Rename(from, to)
		if err == nil {
			return nil
		}
		if attempt >= attempts || !retryableRenameError(err) {
			return err
		}
		time.Sleep(150 * time.Millisecond)
	}
}

// ReplaceDirsAtomic mirrors ccu-update.js replaceDirsAtomic.
func ReplaceDirsAtomic(root string, names []string) error {
	type dirState struct {
		current    string
		incoming   string
		previous   string
		hadCurrent bool
		installed  bool
	}
	dirs := make([]*dirState, len(names))
	for i, name := range names {
		dirs[i] = &dirState{
			current:  filepath.Join(root, name),
			incoming: filepath.Join(root, name+".new"),
			previous: filepath.Join(root, name+".old"),
		}
	}
	fail := func(err error) error {
		for _, dir := range dirs {
			if dir.installed {
				_ = os.RemoveAll(dir.current)
			}
		}
		for _, dir := range dirs {
			if dir.hadCurrent && !pathExists(dir.current) && pathExists(dir.previous) {
				_ = RenameWithRetry(dir.previous, dir.current, 8)
			}
		}
		return err
	}
	for _, dir := range dirs {
		if err := os.RemoveAll(dir.previous); err != nil {
			return fail(err)
		}
		dir.hadCurrent = pathExists(dir.current)
		if dir.hadCurrent {
			if err := RenameWithRetry(dir.current, dir.previous, 8); err != nil {
				return fail(err)
			}
		}
	}
	for _, dir := range dirs {
		if err := RenameWithRetry(dir.incoming, dir.current, 8); err != nil {
			return fail(err)
		}
		dir.installed = true
	}
	return nil
}

// Progress is an applyUpdatePackage/download progress event.
type Progress struct {
	Phase   string
	Percent int
}

// ApplyOptions configures ApplyUpdatePackage.
type ApplyOptions struct {
	PackageDir string
	Root       string
	Version    string
	OnProgress func(Progress)
	Now        func() time.Time
}

// ApplyResult is returned by ApplyUpdatePackage and ApplyUpdateZip.
type ApplyResult struct {
	Version         string
	PreviousVersion *string
}

func emitProgress(onProgress func(Progress), phase string, percent int) {
	if onProgress != nil {
		onProgress(Progress{Phase: phase, Percent: percent})
	}
}

func jsTruthy(v *asar.Value) bool {
	if v == nil {
		return false
	}
	switch v.Kind {
	case asar.Null:
		return false
	case asar.Bool:
		return v.B
	case asar.Number:
		return v.Num != 0
	case asar.String:
		return v.Str != ""
	default:
		return true
	}
}

func previousVersionValue(root string) *asar.Value {
	state := ReadState(root)
	v, ok := state.Get("version")
	if ok && jsTruthy(v) {
		return v.Clone()
	}
	return asar.NewNull()
}

// ApplyUpdatePackage mirrors ccu-update.js applyUpdatePackage.
func ApplyUpdatePackage(opts ApplyOptions) (*ApplyResult, error) {
	pkg, err := ValidatePackageDir(opts.PackageDir, opts.Version)
	if err != nil {
		return nil, err
	}
	resolvedVersion := pkg.Version
	if err := os.MkdirAll(opts.Root, 0o777); err != nil {
		return nil, err
	}
	emitProgress(opts.OnProgress, "installing", 90)

	stagedExt := filepath.Join(opts.Root, "extension.new")
	stagedRuntime := filepath.Join(opts.Root, "runtime.new")
	if err := os.RemoveAll(stagedExt); err != nil {
		return nil, err
	}
	if err := os.RemoveAll(stagedRuntime); err != nil {
		return nil, err
	}
	if err := CopyTree(pkg.ExtensionDir, stagedExt); err != nil {
		return nil, err
	}
	if err := CopyTree(pkg.RuntimeDir, stagedRuntime); err != nil {
		return nil, err
	}

	previousValue := previousVersionValue(opts.Root)
	var previousVersion *string
	if previousValue.Kind == asar.String {
		s := previousValue.Str
		previousVersion = &s
	}
	if err := ReplaceDirsAtomic(opts.Root, []string{"extension", "runtime"}); err != nil {
		return nil, err
	}
	now := time.Now
	if opts.Now != nil {
		now = opts.Now
	}
	WriteState(opts.Root,
		StateField{Key: "version", Value: asar.NewString(resolvedVersion)},
		StateField{Key: "previousVersion", Value: previousValue},
		StateField{Key: "updatedAt", Value: asar.NewString(now().UTC().Format("2006-01-02T15:04:05.000Z"))},
		StateField{Key: "pendingRestart", Value: asar.NewBool(true)},
	)
	emitProgress(opts.OnProgress, "installing", 100)
	return &ApplyResult{Version: resolvedVersion, PreviousVersion: previousVersion}, nil
}

// ParseReleasePublicKey parses the embedded PEM Ed25519 release key.
func ParseReleasePublicKey() (ed25519.PublicKey, error) {
	block, _ := pem.Decode([]byte(ReleasePublicKey))
	if block == nil {
		return nil, errors.New("Invalid release public key")
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := pub.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("Invalid release public key type")
	}
	return key, nil
}

// ApplyZipOptions configures ApplyUpdateZip.
type ApplyZipOptions struct {
	ZipPath    string
	Sha256     string
	Root       string
	Version    string
	OnProgress func(Progress)
	Now        func() time.Time
	PublicKey  ed25519.PublicKey
}

var shaHexPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

// ApplyUpdateZip mirrors ccu-update.js applyUpdateZip.
func ApplyUpdateZip(opts ApplyZipOptions) (*ApplyResult, error) {
	sha := NormalizeSha(opts.Sha256)
	if !shaHexPattern.MatchString(sha) {
		return nil, errors.New("Expected SHA-256 is required")
	}
	emitProgress(opts.OnProgress, "verifying", 80)
	bytes, err := os.ReadFile(opts.ZipPath)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(bytes)
	actual := hex.EncodeToString(sum[:])
	if actual != sha {
		return nil, errors.New("Checksum mismatch")
	}
	if !pathExists(opts.ZipPath + ".sig") {
		return nil, errors.New("Release signature is required")
	}
	signature, err := os.ReadFile(opts.ZipPath + ".sig")
	if err != nil {
		return nil, err
	}
	publicKey := opts.PublicKey
	if publicKey == nil {
		publicKey, err = ParseReleasePublicKey()
		if err != nil {
			return nil, err
		}
	}
	if len(signature) != ed25519.SignatureSize || !ed25519.Verify(publicKey, bytes, signature) {
		return nil, errors.New("Invalid release signature")
	}
	work, err := os.MkdirTemp("", "ccu-update-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(work)
	if _, err := ExtractZipBuffer(bytes, work); err != nil {
		return nil, err
	}
	return ApplyUpdatePackage(ApplyOptions{
		PackageDir: work,
		Root:       opts.Root,
		Version:    opts.Version,
		OnProgress: opts.OnProgress,
		Now:        opts.Now,
	})
}

// ClearCacheOptions configures ClearServiceWorkerCache.
type ClearCacheOptions struct {
	Platform string
	Home     string
	Env      func(string) string
}

// ClearServiceWorkerCache mirrors ccu-update.js clearServiceWorkerCache.
func ClearServiceWorkerCache(opts ClearCacheOptions) []string {
	platform := opts.Platform
	if platform == "" {
		platform = locate.DefaultPlatform()
	}
	home := opts.Home
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	env := opts.Env
	if env == nil {
		env = os.Getenv
	}
	var userDataDir string
	switch platform {
	case "darwin":
		userDataDir = locate.JoinPosix(home, "Library", "Application Support", "Claude")
	case "win32":
		appData := env("APPDATA")
		if appData == "" {
			appData = locate.JoinWin(home, "AppData", "Roaming")
		}
		userDataDir = filepath.Join(appData, "Claude")
	default:
		userDataDir = locate.JoinPosix(home, ".config", "Claude")
	}
	cleared := []string{}
	if !pathExists(userDataDir) {
		return cleared
	}
	targets := []string{filepath.Join(userDataDir, "Service Worker")}
	partitions := filepath.Join(userDataDir, "Partitions")
	if entries, err := os.ReadDir(partitions); err == nil {
		for _, entry := range entries {
			targets = append(targets, filepath.Join(partitions, entry.Name(), "Service Worker"))
		}
	}
	for _, dir := range targets {
		if !pathExists(dir) {
			continue
		}
		if err := os.RemoveAll(dir); err == nil {
			cleared = append(cleared, dir)
		}
	}
	return cleared
}
