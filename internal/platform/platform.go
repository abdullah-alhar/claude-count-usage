package platform

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/integrity"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
)

// RunResult mirrors Node spawnSync's fields used by the port.
type RunResult struct {
	Stdout string
	Stderr string
	Status int
	Error  error
}

// Runner abstracts command execution for tests.
type Runner interface {
	Run(command string, args []string, env []string) RunResult
}

// ExecRunner runs real commands.
type ExecRunner struct{}

func (ExecRunner) Run(command string, args []string, env []string) RunResult {
	cmd := exec.Command(command, args...)
	if len(env) > 0 {
		cmd.Env = env
	}
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	err := cmd.Run()
	status := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			status = exitErr.ExitCode()
		} else {
			return RunResult{Stdout: out.String(), Stderr: errBuf.String(), Status: -1, Error: err}
		}
	}
	return RunResult{Stdout: out.String(), Stderr: errBuf.String(), Status: status}
}

// StreamRunner is implemented by runners that can stream child output to writers.
type StreamRunner interface {
	RunStream(command string, args []string, env []string, stdout, stderr io.Writer) RunResult
}

// RunStream runs a command with stdout/stderr connected to the provided writers.
func (ExecRunner) RunStream(command string, args []string, env []string, stdout, stderr io.Writer) RunResult {
	cmd := exec.Command(command, args...)
	if len(env) > 0 {
		cmd.Env = env
	}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	err := cmd.Run()
	status := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			status = exitErr.ExitCode()
		} else {
			return RunResult{Status: -1, Error: err}
		}
	}
	return RunResult{Status: status}
}

// RunOptions carries optional process settings for commands that need a cwd or a replaced environment.
type RunOptions struct {
	Cwd        string
	Env        []string
	ReplaceEnv bool
}

// OptionRunner is implemented by runners that support cwd and environment replacement.
type OptionRunner interface {
	RunWithOptions(command string, args []string, opts RunOptions) RunResult
}

// RunWithOptions runs a command with cwd/environment options.
func (ExecRunner) RunWithOptions(command string, args []string, opts RunOptions) RunResult {
	cmd := exec.Command(command, args...)
	if opts.Cwd != "" {
		cmd.Dir = opts.Cwd
	}
	if opts.ReplaceEnv {
		cmd.Env = opts.Env
	} else if len(opts.Env) > 0 {
		cmd.Env = append(os.Environ(), opts.Env...)
	}
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	err := cmd.Run()
	status := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			status = exitErr.ExitCode()
		} else {
			return RunResult{Stdout: out.String(), Stderr: errBuf.String(), Status: -1, Error: err}
		}
	}
	return RunResult{Stdout: out.String(), Stderr: errBuf.String(), Status: status}
}

// DefaultRunner is the host command runner.
func DefaultRunner() Runner { return ExecRunner{} }

// DefaultPlatform returns Node's os.platform() spelling.
func DefaultPlatform() string { return locate.DefaultPlatform() }

// IsClaudeRunning mirrors desktop-injector.js isClaudeRunning.
// In healMode, any doubt about the process state returns true (fail closed).
func IsClaudeRunning(platform string, run Runner, healMode bool, logger func(string)) bool {
	logReason := func(reason string) {
		if healMode && logger != nil {
			logger(reason)
		}
	}
	if platform == "" {
		platform = DefaultPlatform()
	}
	if run == nil {
		run = DefaultRunner()
	}
	switch platform {
	case "darwin":
		res := run.Run("pgrep", []string{"-x", "Claude"}, nil)
		if healMode {
			if res.Error != nil {
				logReason("pgrep failed to execute; treating Claude as running")
				return true
			}
			if res.Status == 0 {
				return true
			}
			if res.Status == 1 {
				return false
			}
			logReason(fmt.Sprintf("pgrep exited with status %d; treating Claude as running", res.Status))
			return true
		}
		return res.Error == nil && res.Status == 0
	case "win32":
		res := run.Run("tasklist", []string{"/FI", "IMAGENAME eq Claude.exe", "/FO", "CSV", "/NH"}, nil)
		if res.Error != nil || res.Status != 0 {
			if healMode {
				reason := "tasklist returned no result; treating Claude as running"
				if res.Error != nil {
					reason = "tasklist failed to execute; treating Claude as running"
				} else if res.Status != 0 {
					reason = fmt.Sprintf("tasklist exited with status %d; treating Claude as running", res.Status)
				}
				logReason(reason)
				return true
			}
			return false
		}
		out := res.Stdout
		if strings.Contains(strings.ToLower(out), `"claude.exe"`) {
			return true
		}
		if regexp.MustCompile(`(?i)INFO:\s*No tasks`).MatchString(out) {
			return false
		}
		if healMode {
			logReason("tasklist returned unrecognized output; treating Claude as running")
			return true
		}
		return false
	}
	return false
}

// WaitForClaudeToExit mirrors waitForClaudeToExit(timeoutMs).
func WaitForClaudeToExit(timeoutMs int, platform string, run Runner, now func() time.Time, sleep func(time.Duration)) bool {
	if now == nil {
		now = time.Now
	}
	if sleep == nil {
		sleep = time.Sleep
	}
	end := now().Add(time.Duration(timeoutMs) * time.Millisecond)
	for now().Before(end) {
		if !IsClaudeRunning(platform, run, false, nil) {
			return true
		}
		sleep(100 * time.Millisecond)
	}
	return !IsClaudeRunning(platform, run, false, nil)
}

// Claude Code is also claude.exe on Windows, so never kill by image name. Only the
// desktop app has resources\app.asar beside its executable.
const winCloseClaude = "Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Test-Path -LiteralPath (Join-Path (Split-Path $_.Path) 'resources\\app.asar')) } | Stop-Process -Force"

// CloseRunningClaude mirrors the non-heal installer behavior. Never call in heal mode.
func CloseRunningClaude(platform string, run Runner, execRun Runner, sleep func(time.Duration)) {
	if platform == "" {
		platform = DefaultPlatform()
	}
	if sleep == nil {
		sleep = time.Sleep
	}
	if execRun == nil {
		execRun = DefaultRunner()
	}
	switch platform {
	case "win32":
		execRun.Run("powershell.exe", []string{"-NoProfile", "-NonInteractive", "-Command", winCloseClaude}, nil)
		sleep(800 * time.Millisecond)
	case "darwin":
		execRun.Run("pkill", []string{"-x", "Claude"}, nil)
		if WaitForClaudeToExit(5000, platform, run, nil, sleep) {
			return
		}
		execRun.Run("pkill", []string{"-9", "-x", "Claude"}, nil)
		for _, pattern := range []string{"Claude Helper", "Claude.app/Contents/MacOS/Claude"} {
			execRun.Run("pkill", []string{"-9", "-f", pattern}, nil)
		}
		WaitForClaudeToExit(5000, platform, run, nil, sleep)
	}
}

// SleepSync mirrors Node sleepSync.
func SleepSync(ms int) { time.Sleep(time.Duration(ms) * time.Millisecond) }

// ── Download URL validation ─────────────────────────────────

var DownloadHosts = []string{
	"claude.ai", "downloads.claude.ai", "github.com", "api.github.com",
	"objects.githubusercontent.com", "release-assets.githubusercontent.com", "raw.githubusercontent.com",
}

// CheckedDownloadURL mirrors checkedDownloadUrl(value, base).
func CheckedDownloadURL(value, base string) (*url.URL, error) {
	var u *url.URL
	var err error
	if base != "" {
		bu, berr := url.Parse(base)
		if berr != nil {
			return nil, errors.New("Unexpected installer download origin")
		}
		vu, verr := url.Parse(value)
		if verr != nil {
			return nil, errors.New("Unexpected installer download origin")
		}
		u = bu.ResolveReference(vu)
		err = nil
	} else {
		u, err = url.Parse(value)
	}
	if err != nil || u.Scheme != "https" {
		return nil, errors.New("Unexpected installer download origin")
	}
	hostOK := false
	for _, h := range DownloadHosts {
		if u.Hostname() == h {
			hostOK = true
			break
		}
	}
	if !hostOK || u.Port() != "" || u.User != nil {
		return nil, errors.New("Unexpected installer download origin")
	}
	return u, nil
}

// HTTPGet performs the installer's HTTPS GET with redirect/host checks.
func HTTPGet(client *http.Client, rawURL string, maxRedirects int, maxBytes int64) ([]byte, error) {
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := openDownload(context.Background(), client, rawURL, maxRedirects)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if maxBytes > 0 {
		return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	}
	return io.ReadAll(resp.Body)
}

// openDownload follows checked redirects and returns the final 200 response.
func openDownload(ctx context.Context, client *http.Client, rawURL string, maxRedirects int) (*http.Response, error) {
	current := rawURL
	redirects := 0
	for {
		u, err := CheckedDownloadURL(current, "")
		if err != nil {
			return nil, err
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		req.Header.Set("User-Agent", "ClaudeCountUsage-Installer")
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode >= 300 && resp.StatusCode < 400 && resp.Header.Get("Location") != "" {
			loc := resp.Header.Get("Location")
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if redirects >= maxRedirects {
				return nil, errors.New("Too many redirects")
			}
			next, err := CheckedDownloadURL(loc, u.String())
			if err != nil {
				return nil, err
			}
			current = next.String()
			redirects++
			continue
		}
		if resp.StatusCode != 200 {
			resp.Body.Close()
			return nil, fmt.Errorf("Installer download failed with HTTP %d", resp.StatusCode)
		}
		return resp, nil
	}
}

// HTTPGetText mirrors httpGet(url).
func HTTPGetText(client *http.Client, rawURL string) (string, error) {
	b, err := HTTPGet(client, rawURL, 5, 0)
	return string(b), err
}

// DownloadFile mirrors downloadFile(url, dest, onProgress).
func DownloadFile(client *http.Client, rawURL, dest string, onProgress func(float64)) error {
	// Claude is hundreds of megabytes, so there is no limit on the total time,
	// only on silence. This matches the Node installer's socket timeout.
	var streaming http.Client
	if client != nil {
		streaming = *client
	}
	streaming.Timeout = 0
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	idle := time.AfterFunc(downloadIdleTimeout, cancel)
	defer idle.Stop()
	timedOut := func(err error) error {
		if ctx.Err() != nil {
			return errors.New("Installer download timed out")
		}
		return err
	}

	resp, err := openDownload(ctx, &streaming, rawURL, 5)
	if err != nil {
		return timedOut(err)
	}
	defer resp.Body.Close()
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	work, err := os.MkdirTemp(filepath.Dir(dest), "incoming-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	incoming := filepath.Join(work, "package")
	out, err := os.OpenFile(incoming, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	var received int64
	buffer := make([]byte, 256*1024)
	for {
		n, readErr := resp.Body.Read(buffer)
		if n > 0 {
			idle.Reset(downloadIdleTimeout)
			if _, err := out.Write(buffer[:n]); err != nil {
				return err
			}
			received += int64(n)
			if onProgress != nil && resp.ContentLength > 0 {
				onProgress(float64(received) / float64(resp.ContentLength))
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return timedOut(readErr)
		}
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(incoming, dest)
}

var downloadIdleTimeout = 30 * time.Second

// InstallerCache creates the cache directory with restrictive permissions.
func InstallerCache(root string, platform string, run Runner) (string, error) {
	dir := filepath.Join(root, "downloads")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("Unsafe installer cache")
	}
	if platform == "win32" {
		if run == nil {
			run = DefaultRunner()
		}
		env := append(os.Environ(), "CCU_CACHE="+dir)
		run.Run("powershell.exe", []string{"-NoProfile", "-NonInteractive", "-Command",
			"$ErrorActionPreference='Stop'; $acl=New-Object System.Security.AccessControl.DirectorySecurity; " +
				"$acl.SetAccessRuleProtection($true,$false); $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; " +
				"$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); " +
				"$acl.AddAccessRule($rule); Set-Acl -LiteralPath $env:CCU_CACHE -AclObject $acl"}, env)
	} else {
		_ = os.Chmod(dir, 0o700)
	}
	return dir, nil
}

// VerifyWindowsPublisher mirrors verifyWindowsPublisher(file, run).
func VerifyWindowsPublisher(file string, run Runner, env []string) error {
	if run == nil {
		run = DefaultRunner()
	}
	script := "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:CCU_MSIX; " +
		"[pscustomobject]@{status=$s.Status.ToString();publisher=$s.SignerCertificate.GetNameInfo('SimpleName',$false)} | ConvertTo-Json -Compress"
	res := run.Run("powershell.exe", []string{"-NoProfile", "-NonInteractive", "-Command", script}, append(append([]string{}, env...), "CCU_MSIX="+file))
	if res.Error == nil && res.Status == 0 {
		var parsed struct {
			Status    string `json:"status"`
			Publisher string `json:"publisher"`
		}
		if err := json.Unmarshal([]byte(res.Stdout), &parsed); err == nil && parsed.Status == "Valid" {
			if regexp.MustCompile(`(?i)^(Anthropic|Anthropic,? PBC)$`).MatchString(parsed.Publisher) {
				return nil
			}
		}
	}
	_ = os.Remove(file)
	return errors.New("Claude MSIX failed Anthropic publisher or signature verification. Package discarded.")
}

// GetMacDownloadURL mirrors getMacDownloadUrl.
func GetMacDownloadURL(client *http.Client) (string, string, error) {
	const feed = "https://downloads.claude.ai/releases/darwin/universal/RELEASES.json"
	text, err := HTTPGetText(client, feed)
	if err != nil {
		return "", "", err
	}
	var parsed struct {
		CurrentRelease string `json:"currentRelease"`
		Releases       []struct {
			UpdateTo *struct {
				Version string `json:"version"`
				URL     string `json:"url"`
			} `json:"updateTo"`
		} `json:"releases"`
	}
	if err := json.Unmarshal([]byte(text), &parsed); err != nil {
		return "", "", errors.New("Cannot determine the current official Claude Desktop release.")
	}
	if len(parsed.Releases) == 0 {
		return "", "", errors.New("Releases feed was empty")
	}
	version := parsed.CurrentRelease
	releaseURL := ""
	for _, r := range parsed.Releases {
		if r.UpdateTo != nil && r.UpdateTo.Version == version {
			releaseURL = r.UpdateTo.URL
			break
		}
	}
	validVersion := regexp.MustCompile(`^\d+(?:\.\d+)+$`).MatchString(version)
	originOK := false
	if u, err := url.Parse(releaseURL); err == nil && releaseURL != "" {
		originOK = u.Scheme == "https" && u.Host == "downloads.claude.ai"
	}
	if !validVersion || !originOK {
		return "", "", errors.New("Cannot determine the current official Claude Desktop release.")
	}
	return releaseURL, version, nil
}

// GetWindowsDownloadURL mirrors getWindowsDownloadUrl(arch).
func GetWindowsDownloadURL(client *http.Client, arch string) (string, string, error) {
	if arch == "" {
		arch = "x64"
	}
	raw := fmt.Sprintf("https://claude.ai/api/desktop/win32/%s/msix/latest/redirect", arch)
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	noRedirect := *client
	noRedirect.CheckRedirect = func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }
	req, _ := http.NewRequest(http.MethodGet, raw, nil)
	req.Header.Set("User-Agent", "ClaudeCountUsage-Installer")
	resp, err := noRedirect.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	loc := resp.Header.Get("Location")
	if loc == "" {
		return "", "", fmt.Errorf("Expected redirect from MSIX endpoint, got HTTP %d", resp.StatusCode)
	}
	match := regexp.MustCompile(`/([\d.]+)/Claude-[^/]+\.msix$`).FindStringSubmatch(loc)
	if _, err := CheckedDownloadURL(loc, raw); err != nil {
		return "", "", err
	}
	version := "latest"
	if match != nil {
		version = match[1]
	}
	return loc, version, nil
}

// MacVersion mirrors macVersion(appPath).
func MacVersion(appPath string, run Runner) string {
	if run == nil {
		run = DefaultRunner()
	}
	res := run.Run("/usr/bin/plutil", []string{"-extract", "CFBundleShortVersionString", "raw", filepath.Join(appPath, "Contents/Info.plist")}, nil)
	if res.Status == 0 && res.Error == nil {
		return strings.TrimSpace(res.Stdout)
	}
	return ""
}

// IsZipComplete mirrors isZipComplete(filePath).
func IsZipComplete(filePath string) bool {
	info, err := os.Stat(filePath)
	if err != nil || info.Size() < 1024 {
		return false
	}
	f, err := os.Open(filePath)
	if err != nil {
		return false
	}
	defer f.Close()
	readLen := info.Size()
	if readLen > 65557 {
		readLen = 65557
	}
	buf := make([]byte, readLen)
	n, err := f.ReadAt(buf, info.Size()-readLen)
	if err != nil && int64(n) != readLen {
		return false
	}
	return bytes.Contains(buf[:n], []byte{0x50, 0x4b, 0x05, 0x06})
}

// MacInstallAction mirrors macInstallAction.
func MacInstallAction(installed, latest string, healthy bool) (string, error) {
	if installed == "" {
		return "download", nil
	}
	if !regexp.MustCompile(`^\d+(?:\.\d+)+$`).MatchString(installed) {
		return "", fmt.Errorf("Unrecognized installed Claude version: %s", installed)
	}
	order := compareNumericVersion(installed, latest)
	if order > 0 && !healthy {
		return "", fmt.Errorf("Cannot repair %s from older release %s. No downgrade performed.", installed, latest)
	}
	if order < 0 || !healthy {
		return "download", nil
	}
	return "reuse", nil
}

func compareNumericVersion(a, b string) int {
	as := strings.Split(a, ".")
	bs := strings.Split(b, ".")
	n := len(as)
	if len(bs) > n {
		n = len(bs)
	}
	for i := 0; i < n; i++ {
		av, bv := 0, 0
		if i < len(as) {
			fmt.Sscanf(as[i], "%d", &av)
		}
		if i < len(bs) {
			fmt.Sscanf(bs[i], "%d", &bv)
		}
		if av != bv {
			if av < bv {
				return -1
			}
			return 1
		}
	}
	return 0
}

// CaptureCommand mirrors captureCommand(command, args).
func CaptureCommand(command string, args []string, run Runner) string {
	if run == nil {
		run = DefaultRunner()
	}
	res := run.Run(command, args, nil)
	if res.Error != nil {
		return "Could not run " + command + ": " + res.Error.Error()
	}
	return strings.TrimSpace(res.Stdout + res.Stderr)
}

// ComputeAsarHeaderHash returns the header digest.
func ComputeAsarHeaderHash(asarPath string) (string, error) {
	return asar.HeaderHash(asarPath)
}

// Integrity helpers.

var ElectronSentinel = []byte("AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A")
var Sentinel = integrity.Sentinel

// ReadIntegrityTable mirrors readIntegrityTable(appPath, run).
func ReadIntegrityTable(appPath string, run Runner) *asar.Value {
	if run == nil {
		run = DefaultRunner()
	}
	plist := filepath.Join(appPath, "Contents", "Info.plist")
	res := run.Run("/usr/bin/plutil", []string{"-extract", "ElectronAsarIntegrity", "json", "-o", "-", plist}, nil)
	if res.Status != 0 || res.Error != nil || res.Stdout == "" {
		return nil
	}
	v, err := asar.ParseJSON([]byte(res.Stdout))
	if err != nil || v == nil || v.Kind != asar.Object {
		return nil
	}
	return v
}

// IntegrityTableDigest mirrors integrityTableDigestFromTable.
func IntegrityTableDigest(table, overrides *asar.Value) ([]byte, bool) {
	return integrity.TableDigest(table, overrides)
}

// IntegrityTableDigestJSON parses JSON table and returns digest.
func IntegrityTableDigestJSON(data []byte) ([]byte, bool) {
	v, err := asar.ParseJSON(data)
	if err != nil {
		return nil, false
	}
	return integrity.TableDigest(v, nil)
}

// PatchElectronIntegrityDigestUnchecked mirrors the Node function using a runner for reading plist
// and direct file writes for the framework binary.
func PatchElectronIntegrityDigestUnchecked(appPath, oldHash string, tableOverride *asar.Value, run Runner, logf func(string)) error {
	table := tableOverride
	if table == nil {
		table = ReadIntegrityTable(appPath, run)
	}
	digest, ok := IntegrityTableDigest(table, nil)
	if !ok {
		return errors.New("Cannot read ElectronAsarIntegrity from Info.plist")
	}
	binaryPath := ElectronFrameworkBinary(appPath)
	binaryBytes, err := os.ReadFile(binaryPath)
	if err != nil {
		return err
	}
	const appAsarKey = "Resources/app.asar"
	newHeaderHash := ""
	var oldTableDigest []byte
	if table != nil {
		if entry, ok := table.Get(appAsarKey); ok && entry != nil {
			if hv, ok := entry.Get("hash"); ok && hv != nil && hv.Kind == asar.String {
				newHeaderHash = hv.Str
			}
		}
	}
	if oldHash != "" && table != nil {
		if _, ok := table.Get(appAsarKey); ok {
			ov := asar.NewObject()
			ov.Set(appAsarKey, asar.NewString(oldHash))
			oldTableDigest, _ = integrity.TableDigest(table, ov)
		}
	}
	res, err := integrity.ApplyEmbeddedIntegrityFingerprint(binaryBytes, integrity.FingerprintOptions{
		Digest: digest, OldHash: oldHash, NewHeaderHash: newHeaderHash, OldTableDigest: oldTableDigest,
	})
	if err != nil {
		return err
	}
	if !res.Replaced {
		if logf != nil {
			logf("No embedded integrity fingerprint in this Claude build")
		}
		return nil
	}
	if err := os.WriteFile(binaryPath, res.Binary, 0o644); err != nil {
		return err
	}
	if logf != nil {
		if res.Mode == "sentinel" {
			logf("Updated the asar integrity fingerprint in Electron Framework.")
		} else {
			logf("Updated the embedded asar integrity fingerprint in Electron Framework.")
		}
	}
	return nil
}

func ElectronFrameworkBinary(appPath string) string {
	return filepath.Join(appPath, "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework")
}

// AsarIntegrityEnforced mirrors asarIntegrityEnforced.
func AsarIntegrityEnforced(appPath string) bool {
	data, err := os.ReadFile(ElectronFrameworkBinary(appPath))
	if err != nil {
		return false
	}
	return bytes.Index(data, ElectronSentinel) >= 0
}

// SignedByAnthropic mirrors signedByAnthropic.
func SignedByAnthropic(file string, run Runner, requirement string) bool {
	if run == nil {
		run = DefaultRunner()
	}
	if requirement == "" {
		requirement = AnthropicSignature
	}
	res := run.Run("/usr/bin/codesign", []string{"--verify", "--deep", "--strict", "-R=" + requirement, file}, nil)
	return res.Error == nil && res.Status == 0
}

const AnthropicSignature = `anchor apple generic and certificate leaf[subject.OU] = "Q6L2SF6YDW"`

// HasSignedMacUpdater mirrors hasSignedMacUpdater.
func HasSignedMacUpdater(appPath string, run Runner) bool {
	frameworks := filepath.Join(appPath, "Contents", "Frameworks")
	for _, name := range []string{
		"Squirrel.framework/Resources/ShipIt", "Mantle.framework", "ReactiveObjC.framework", "Squirrel.framework",
	} {
		if !SignedByAnthropic(filepath.Join(frameworks, name), run, "") {
			return false
		}
	}
	return true
}

// ReadInfoPlistHash mirrors readInfoPlistHash.
func ReadInfoPlistHash(appPath string, run Runner) string {
	if run == nil {
		run = DefaultRunner()
	}
	plist := filepath.Join(appPath, "Contents", "Info.plist")
	res := run.Run("/usr/libexec/PlistBuddy", []string{"-c", "Print :ElectronAsarIntegrity:Resources/app.asar:hash", plist}, nil)
	if res.Error != nil || res.Status != 0 {
		return ""
	}
	return strings.TrimSpace(res.Stdout)
}

// UpdateInfoPlistHash mirrors updateInfoPlistHash.
func UpdateInfoPlistHash(appPath, asarPath string, run Runner, logf func(string)) (string, error) {
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	infoPlist := filepath.Join(appPath, "Contents", "Info.plist")
	if _, err := os.Stat(infoPlist); err != nil {
		return "", fmt.Errorf("Info.plist not found at %s", infoPlist)
	}
	oldHash := ReadInfoPlistHash(appPath, run)
	hash, err := ComputeAsarHeaderHash(asarPath)
	if err != nil {
		return "", err
	}
	logf("Updating ElectronAsarIntegrity in Info.plist to: " + hash)
	res := run.Run("/usr/libexec/PlistBuddy", []string{"-c", "Set :ElectronAsarIntegrity:Resources/app.asar:hash " + hash, "-c", "Save", infoPlist}, nil)
	if res.Error != nil || res.Status != 0 {
		res2 := run.Run("/usr/libexec/PlistBuddy", []string{"-c", "Add :ElectronAsarIntegrity:Resources/app.asar:hash string " + hash, "-c", "Save", infoPlist}, nil)
		if res2.Error != nil || res2.Status != 0 {
			msg := res2.Stderr
			if msg == "" && res2.Error != nil {
				msg = res2.Error.Error()
			}
			return "", fmt.Errorf("Failed to write ElectronAsarIntegrity to Info.plist: %s", msg)
		}
	}
	if err := VerifyInfoPlistHash(appPath, asarPath, run, logf); err != nil {
		return "", err
	}
	return oldHash, nil
}

// VerifyInfoPlistHash mirrors verifyInfoPlistHash.
func VerifyInfoPlistHash(appPath, asarPath string, run Runner, logf func(string)) error {
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	infoPlist := filepath.Join(appPath, "Contents", "Info.plist")
	res := run.Run("/usr/libexec/PlistBuddy", []string{"-c", "Print :ElectronAsarIntegrity:Resources/app.asar:hash", infoPlist}, nil)
	readBack := ""
	if res.Error == nil && res.Status == 0 {
		readBack = strings.TrimSpace(res.Stdout)
	}
	hash, err := ComputeAsarHeaderHash(asarPath)
	if err != nil {
		return err
	}
	logf("ASAR header SHA256: " + hash + "\nInfo.plist SHA256:  " + readBack)
	if readBack != hash {
		return fmt.Errorf("ElectronAsarIntegrity verification mismatch in Info.plist: expected %q, read back %q", hash, readBack)
	}
	logf("Verified ElectronAsarIntegrity in Info.plist matches asar header hash.")
	return nil
}

// Entitlements helpers.

var deviceEntitlements = map[string]any{
	"com.apple.security.virtualization":                      true,
	"com.apple.security.cs.allow-jit":                        true,
	"com.apple.security.automation.apple-events":             true,
	"com.apple.security.device.audio-input":                  true,
	"com.apple.security.device.camera":                       true,
	"com.apple.security.device.bluetooth":                    true,
	"com.apple.security.device.usb":                          true,
	"com.apple.security.device.print":                        true,
	"com.apple.security.personal-information.location":       true,
	"com.apple.security.personal-information.photos-library": true,
}

// DefaultEntitlements returns a copy of the fallback entitlement map for a code path.
func DefaultEntitlements(name string) map[string]any {
	out := map[string]any{}
	switch name {
	case "", "Claude Helper.app":
		for k, v := range deviceEntitlements {
			out[k] = v
		}
	case "Claude Helper (GPU).app", "Claude Helper (Renderer).app":
		out["com.apple.security.cs.allow-jit"] = true
	case "Claude Helper (Plugin).app":
		out["com.apple.security.cs.allow-jit"] = true
		out["com.apple.security.cs.allow-unsigned-executable-memory"] = true
		out["com.apple.security.cs.disable-library-validation"] = true
	}
	return out
}

// RestrictedEntitlement mirrors RESTRICTED_ENTITLEMENT.
func RestrictedEntitlement(key string) bool {
	return key == "keychain-access-groups" || key == "application-identifier" ||
		key == "com.apple.application-identifier" || key == "com.apple.security.application-groups" ||
		strings.HasPrefix(key, "com.apple.developer.")
}

// WithoutRestricted mirrors withoutRestricted.
func WithoutRestricted(entitlements map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range entitlements {
		if !RestrictedEntitlement(k) {
			out[k] = v
		}
	}
	return out
}

// ReadEntitlements mirrors readEntitlements(codePath) via injected runner.
func ReadEntitlements(codePath string, run Runner) map[string]any {
	if run == nil {
		run = DefaultRunner()
	}
	res := run.Run("codesign", []string{"-d", "--entitlements", "-", "--xml", codePath}, nil)
	if res.Error != nil || res.Status != 0 || res.Stdout == "" {
		return nil
	}
	// plutil -convert json -o - - reads XML from stdin; runner interface lacks stdin, so use
	// a temp file for conversion when the injected runner supports it.
	tmp, err := os.CreateTemp("", "ccu-ent-")
	if err != nil {
		return nil
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	_, _ = tmp.WriteString(res.Stdout)
	tmp.Close()
	res2 := run.Run("plutil", []string{"-convert", "json", "-o", "-", tmpPath}, nil)
	if res2.Error != nil || res2.Status != 0 {
		return nil
	}
	v, err := asar.ParseJSON([]byte(res2.Stdout))
	if err != nil || v == nil || v.Kind != asar.Object || len(v.Obj) == 0 {
		return nil
	}
	out := map[string]any{}
	for _, f := range v.Obj {
		out[f.Key] = jsonValueToAny(f.Value)
	}
	return out
}

func jsonValueToAny(v *asar.Value) any {
	if v == nil {
		return nil
	}
	switch v.Kind {
	case asar.Bool:
		return v.B
	case asar.String:
		return v.Str
	case asar.Number:
		return v.Num
	case asar.Array:
		out := make([]any, len(v.Arr))
		for i, item := range v.Arr {
			out[i] = jsonValueToAny(item)
		}
		return out
	case asar.Object:
		out := map[string]any{}
		for _, f := range v.Obj {
			out[f.Key] = jsonValueToAny(f.Value)
		}
		return out
	default:
		return nil
	}
}

// SignWithEntitlements mirrors signWithEntitlements.
func SignWithEntitlements(codePath string, entitlements map[string]any, requirement string, run Runner, now func() time.Time) error {
	if run == nil {
		run = DefaultRunner()
	}
	if now == nil {
		now = time.Now
	}
	tmp, err := os.CreateTemp("", fmt.Sprintf("ccu-ent-%d-%d-*.json", os.Getpid(), now().UnixMilli()))
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	enc, _ := json.Marshal(entitlements)
	_, _ = tmp.Write(enc)
	tmp.Close()
	res := run.Run("plutil", []string{"-convert", "xml1", tmpPath}, nil)
	if res.Error != nil || res.Status != 0 {
		return errors.New("plutil failed to convert entitlements")
	}
	args := []string{"--force", "--sign", "-"}
	if requirement != "" {
		args = append(args, "-r", requirement)
	}
	args = append(args, "--entitlements", tmpPath, codePath)
	res = run.Run("codesign", args, nil)
	if res.Error != nil {
		return res.Error
	}
	if res.Status != 0 {
		return fmt.Errorf("codesign failed with status %d", res.Status)
	}
	return nil
}

// StableDesignatedRequirement mirrors stableDesignatedRequirement.
func StableDesignatedRequirement(appPath string, run Runner) string {
	if run == nil {
		run = DefaultRunner()
	}
	res := run.Run("/usr/libexec/PlistBuddy", []string{"-c", "Print :CFBundleIdentifier", filepath.Join(appPath, "Contents", "Info.plist")}, nil)
	if res.Error != nil || res.Status != 0 {
		return ""
	}
	id := strings.TrimSpace(res.Stdout)
	if regexp.MustCompile(`^[A-Za-z0-9.-]+$`).MatchString(id) {
		return `=designated => identifier "` + id + `"`
	}
	return ""
}

// SignMacNative mirrors signMacNative.
func SignMacNative(appPath string, run Runner, logf func(string)) error {
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	frameworksDir := filepath.Join(appPath, "Contents", "Frameworks")
	entries, err := os.ReadDir(frameworksDir)
	if err != nil {
		return err
	}
	logf("Removing quarantine from modified code...")
	run.Run("xattr", []string{"-dr", "com.apple.quarantine", appPath}, nil)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".app") {
			continue
		}
		codePath := filepath.Join(frameworksDir, name)
		ents := ReadEntitlements(codePath, run)
		if ents == nil {
			ents = DefaultEntitlements(name)
		}
		ents = WithoutRestricted(ents)
		if err := SignWithEntitlements(codePath, ents, "", run, nil); err != nil {
			return err
		}
		logf("Re-signed " + name)
	}
	framework := filepath.Join(frameworksDir, "Electron Framework.framework")
	res := run.Run("codesign", []string{"--force", "--sign", "-", framework}, nil)
	if res.Error != nil || res.Status != 0 {
		return errors.New("codesign Electron Framework.framework failed")
	}
	logf("Re-signed Electron Framework.framework")
	ents := ReadEntitlements(appPath, run)
	if ents == nil {
		ents = DefaultEntitlements("")
	}
	ents = WithoutRestricted(ents)
	if err := SignWithEntitlements(appPath, ents, StableDesignatedRequirement(appPath, run), run, nil); err != nil {
		return err
	}
	res = run.Run("codesign", []string{"--verify", "--deep", "--strict", appPath}, nil)
	if res.Error != nil || res.Status != 0 {
		return errors.New("codesign verify failed")
	}
	if !HasSignedMacUpdater(appPath, run) {
		return errors.New("Claude updater components did not retain their Anthropic signatures.")
	}
	return VerifyInfoPlistHash(appPath, filepath.Join(appPath, "Contents", "Resources", "app.asar"), run, logf)
}

// VerifyMacSignature mirrors verifyMacSignature.
func VerifyMacSignature(appPath, asarPath string, run Runner, logf func(string)) error {
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	logf("Verifying macOS signature...")
	res := run.Run("codesign", []string{"--verify", "--deep", "--strict", "--verbose=2", appPath}, nil)
	if res.Error != nil || res.Status != 0 {
		return errors.New("codesign verification failed")
	}
	details := run.Run("codesign", []string{"-dv", appPath}, nil)
	signature := details.Stdout + details.Stderr
	if details.Error != nil {
		return details.Error
	}
	if details.Status != 0 || !regexp.MustCompile(`(?m)^Signature=adhoc$`).MatchString(signature) ||
		regexp.MustCompile(`(?m)^TeamIdentifier=Q6L2SF6YDW$`).MatchString(signature) {
		return errors.New("Expected an ad-hoc signature without the original Anthropic TeamIdentifier.")
	}
	if err := VerifyInfoPlistHash(appPath, asarPath, run, logf); err != nil {
		return err
	}
	attrs := run.Run("xattr", []string{"-lr", appPath}, nil)
	var quarantine []string
	for _, line := range strings.Split(attrs.Stdout, "\n") {
		if strings.Contains(line, "quarantine") {
			quarantine = append(quarantine, line)
		}
	}
	if len(quarantine) > 0 {
		return fmt.Errorf("Quarantine attributes remain:\n%s", strings.Join(quarantine, "\n"))
	}
	logf("xattr -lr | grep quarantine: no matches")
	return nil
}

// SignMac mirrors signMac.
func SignMac(appPath string, run Runner, logf func(string)) error {
	if DefaultPlatform() != "darwin" {
		return nil
	}
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	ents := ReadEntitlements(appPath, run)
	if ents == nil {
		ents = DefaultEntitlements("")
	}
	ents = WithoutRestricted(ents)
	run.Run("xattr", []string{"-dr", "com.apple.quarantine", appPath}, nil)
	if err := SignWithEntitlements(appPath, ents, StableDesignatedRequirement(appPath, run), run, nil); err != nil {
		return err
	}
	if !HasSignedMacUpdater(appPath, run) {
		return errors.New("Claude updater components did not retain their Anthropic signatures.")
	}
	if err := VerifyMacSignature(appPath, filepath.Join(appPath, "Contents", "Resources", "app.asar"), run, logf); err != nil {
		return err
	}
	dr := run.Run("codesign", []string{"-d", "-r-", appPath}, nil)
	if regexp.MustCompile(`designated => identifier `).MatchString(dr.Stderr) {
		logf("Verified: stable signing requirement set (keychain access survives future updates).")
	} else {
		logf("[Warning] Signing requirement is not stable - macOS may ask for keychain access after each update.")
	}
	final := ReadEntitlements(appPath, run)
	if final != nil {
		if v, ok := final["com.apple.security.virtualization"]; ok && v == true {
			logf("Verified: virtualization entitlement present (Cowork can start its VM).")
			return nil
		}
	}
	logf("[Warning] Virtualization entitlement missing after re-signing - Cowork file access will be unavailable.")
	return nil
}

// CleanupMacLeftovers mirrors cleanupMacLeftovers.
func CleanupMacLeftovers(appPath, home string, run Runner, logf func(string)) {
	if DefaultPlatform() != "darwin" {
		return
	}
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	shipIt := filepath.Join(home, "Library", "Caches", "com.anthropic.claudefordesktop.ShipIt")
	if entries, err := os.ReadDir(shipIt); err == nil {
		for _, e := range entries {
			_ = os.RemoveAll(filepath.Join(shipIt, e.Name()))
		}
	}
	launchAgents := filepath.Join(home, "Library", "LaunchAgents")
	for _, plistName := range []string{"com.abdullah.claude-count-usage.plist", "com.local.claude-desktop-injector.watcher.plist"} {
		plistFile := filepath.Join(launchAgents, plistName)
		if _, err := os.Stat(plistFile); err == nil {
			run.Run("launchctl", []string{"unload", plistFile}, nil)
			_ = os.Remove(plistFile)
			logf("Cleaned up obsolete launch agent: " + plistName)
		}
	}
}

// SaveCrashEvidence writes the crash evidence file. It intentionally redacts nothing extra from
// the sectioned command outputs; the Node implementation is preserved verbatim.
func SaveCrashEvidence(appPath string, selfTestLog string, home string, run Runner, now func() time.Time) string {
	if run == nil {
		run = DefaultRunner()
	}
	if now == nil {
		now = time.Now
	}
	evidencePath := filepath.Join(home, "ccu-install-crash.log")
	var sections []string
	sections = append(sections, "=== macOS version ===\n"+CaptureCommand("sw_vers", nil, run))
	sections = append(sections, "=== Architecture ===\n"+CaptureCommand("uname", []string{"-m"}, run))
	ver := MacVersion(appPath, run)
	if ver == "" {
		ver = "unknown"
	}
	sections = append(sections, "=== Claude version ===\n"+ver)
	sections = append(sections, "=== codesign details ===\n"+CaptureCommand("codesign", []string{"-dvvv", "--entitlements", "-", appPath}, run))
	sections = append(sections, "=== codesign verify ===\n"+CaptureCommand("codesign", []string{"--verify", "--deep", "--strict", "--verbose=4", appPath}, run))
	sections = append(sections, "=== Launch self-test log ===\n"+selfTestLog)
	report := ""
	reportsDir := filepath.Join(home, "Library", "Logs", "DiagnosticReports")
	if entries, err := os.ReadDir(reportsDir); err == nil {
		cutoff := now().Add(-5 * time.Minute)
		bestName := ""
		var bestTime time.Time
		for _, entry := range entries {
			if !regexp.MustCompile(`(?i)^Claude.*\.(ips|crash)$`).MatchString(entry.Name()) {
				continue
			}
			info, err := entry.Info()
			if err != nil || info.ModTime().Before(cutoff) {
				continue
			}
			if bestName == "" || info.ModTime().After(bestTime) {
				bestName = entry.Name()
				bestTime = info.ModTime()
			}
		}
		if bestName != "" {
			if data, err := os.ReadFile(filepath.Join(reportsDir, bestName)); err == nil {
				lines := regexp.MustCompile(`\r?\n`).Split(string(data), -1)
				if len(lines) > 200 {
					lines = lines[:200]
				}
				report = strings.Join(lines, "\n")
			}
		}
	}
	if report == "" {
		report = "No recent Claude crash report found"
	}
	sections = append(sections, "=== Latest crash report ===\n"+report)
	_ = os.WriteFile(evidencePath, []byte(strings.Join(sections, "\n\n")+"\n"), 0o600)
	return evidencePath
}

// VerifyMacHealStatic mirrors verifyMacHealStatic.
type VerifyResult struct {
	OK          bool
	FailedCheck string
	Reason      string
}

func VerifyMacHealStatic(appPath, asarPath, expectedPatchVersion string, checkPatchFn func(string, string) asar.CheckResult,
	readPlistHashFn func(string) string, computeHashFn func(string) (string, error), codesignFn func(string) RunResult) VerifyResult {
	if expectedPatchVersion == "" {
		expectedPatchVersion = asar.PatchVersion
	}
	if checkPatchFn == nil {
		checkPatchFn = asar.CheckPatch
	}
	if readPlistHashFn == nil {
		readPlistHashFn = func(p string) string { return ReadInfoPlistHash(p, DefaultRunner()) }
	}
	if computeHashFn == nil {
		computeHashFn = ComputeAsarHeaderHash
	}
	if codesignFn == nil {
		codesignFn = func(target string) RunResult {
			return DefaultRunner().Run("codesign", []string{"--verify", "--deep", "--strict", target}, nil)
		}
	}
	markerCheck := checkPatchFn(asarPath, expectedPatchVersion)
	if markerCheck.State != "patched" {
		state := markerCheck.State
		if state == "" {
			state = "unknown"
		}
		details := markerCheck.Details
		if details == "" {
			details = "no result"
		}
		return VerifyResult{OK: false, FailedCheck: "marker", Reason: fmt.Sprintf("checkPatch returned %s: %s", state, details)}
	}
	var plistHash, headerHash, integrityErr string
	func() {
		defer func() {
			if r := recover(); r != nil {
				integrityErr = fmt.Sprint(r)
			}
		}()
		plistHash = readPlistHashFn(appPath)
		var err error
		headerHash, err = computeHashFn(asarPath)
		if err != nil {
			integrityErr = err.Error()
		}
	}()
	if integrityErr != "" {
		return VerifyResult{OK: false, FailedCheck: "plist-integrity", Reason: "Integrity hash check failed: " + integrityErr}
	}
	if plistHash == "" || headerHash == "" || strings.ToLower(plistHash) != strings.ToLower(headerHash) {
		missing := func(s string) string {
			if s == "" {
				return "missing"
			}
			return s
		}
		return VerifyResult{OK: false, FailedCheck: "plist-integrity",
			Reason: fmt.Sprintf("Info.plist ElectronAsarIntegrity (%s) does not match ASAR header hash (%s)", missing(plistHash), missing(headerHash))}
	}
	var cr RunResult
	var codesignErr string
	func() {
		defer func() {
			if r := recover(); r != nil {
				codesignErr = fmt.Sprint(r)
			}
		}()
		cr = codesignFn(appPath)
	}()
	if codesignErr != "" {
		return VerifyResult{OK: false, FailedCheck: "codesign", Reason: "codesign verify threw: " + codesignErr}
	}
	if cr.Error != nil {
		return VerifyResult{OK: false, FailedCheck: "codesign", Reason: "codesign verify threw: " + cr.Error.Error()}
	}
	if cr.Status != 0 {
		return VerifyResult{OK: false, FailedCheck: "codesign", Reason: fmt.Sprintf("codesign --verify --deep --strict exited with status %d", cr.Status)}
	}
	return VerifyResult{OK: true}
}

// SafeRealpath mirrors safeRealpath.
func SafeRealpath(targetPath string, realpath func(string) (string, error)) string {
	resolved, err := filepath.Abs(targetPath)
	if err != nil {
		resolved = targetPath
	}
	if realpath == nil {
		realpath = filepath.EvalSymlinks
	}
	if r, err := realpath(resolved); err == nil {
		return r
	}
	return resolved
}

// IsSameOrNestedPath mirrors isSameOrNestedPath.
func IsSameOrNestedPath(a, b string) bool {
	ra, _ := filepath.Abs(a)
	rb, _ := filepath.Abs(b)
	sa := strings.Split(strings.ToLower(ra), string(filepath.Separator))
	sb := strings.Split(strings.ToLower(rb), string(filepath.Separator))
	var fa, fb []string
	for _, s := range sa {
		if s != "" {
			fa = append(fa, s)
		}
	}
	for _, s := range sb {
		if s != "" {
			fb = append(fb, s)
		}
	}
	n := len(fa)
	if len(fb) < n {
		n = len(fb)
	}
	for i := 0; i < n; i++ {
		if fa[i] != fb[i] {
			return false
		}
	}
	return true
}

// HealOverrides mirrors resolveHealOverrides.
type HealOverrides struct {
	OK               bool
	Enabled          bool
	AppPath          string
	RuntimeDir       string
	AssumeNotRunning bool
	ForceVerifyFail  string
	Error            string
}

func ResolveHealOverrides(appPath string, allowReal bool, env map[string]string, home string, realpath func(string) (string, error), platform string) HealOverrides {
	if appPath == "" {
		return HealOverrides{OK: true, Enabled: false}
	}
	if platform == "" {
		platform = DefaultPlatform()
	}
	resolvedAppPath, _ := filepath.Abs(appPath)
	canonicalAppPath := SafeRealpath(resolvedAppPath, realpath)
	realTargets := []string{"/Applications/Claude.app", filepath.Join(home, "Applications", "Claude.app")}
	forbidden := map[string]bool{}
	for _, target := range realTargets {
		res, _ := filepath.Abs(target)
		forbidden[strings.ToLower(res)] = true
		forbidden[strings.ToLower(SafeRealpath(res, realpath))] = true
	}
	isRealTarget := forbidden[strings.ToLower(resolvedAppPath)] || forbidden[strings.ToLower(canonicalAppPath)]
	if isRealTarget && !allowReal {
		return HealOverrides{OK: false, Enabled: true, AppPath: resolvedAppPath,
			Error: fmt.Sprintf("Refusing to run --heal --app-path against real Claude.app (%s). Pass --i-know-this-is-real to override.", resolvedAppPath)}
	}
	rawRuntimeDir := strings.TrimSpace(env["CCU_RUNTIME_DIR"])
	runtimeDir := ""
	if rawRuntimeDir == "" {
		if !allowReal {
			return HealOverrides{OK: false, Enabled: true, AppPath: resolvedAppPath,
				Error: "Refusing to run --heal --app-path without CCU_RUNTIME_DIR. Set CCU_RUNTIME_DIR to an isolated temporary folder, or pass --i-know-this-is-real to override."}
		}
	} else {
		resolvedRuntime, _ := filepath.Abs(rawRuntimeDir)
		canonicalRuntime := SafeRealpath(resolvedRuntime, realpath)
		realRuntime, _ := filepath.Abs(filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage"))
		canonicalRealRuntime := SafeRealpath(realRuntime, realpath)
		isRealRuntime := false
		for _, cand := range []string{resolvedRuntime, canonicalRuntime} {
			for _, forb := range []string{realRuntime, canonicalRealRuntime} {
				if IsSameOrNestedPath(cand, forb) {
					isRealRuntime = true
				}
			}
		}
		if isRealRuntime && !allowReal {
			return HealOverrides{OK: false, Enabled: true, AppPath: resolvedAppPath,
				Error: fmt.Sprintf("Refusing to run --heal --app-path with CCU_RUNTIME_DIR equal to, inside, or containing real ClaudeCountUsage (%s). Pass --i-know-this-is-real to override.", resolvedRuntime)}
		}
		runtimeDir = resolvedRuntime
	}
	forceFail := ""
	if v := env["CCU_FORCE_VERIFY_FAIL"]; v != "" {
		forceFail = strings.TrimSpace(v)
	}
	return HealOverrides{
		OK: true, Enabled: true, AppPath: resolvedAppPath, RuntimeDir: runtimeDir,
		AssumeNotRunning: env["CCU_ASSUME_NOT_RUNNING"] == "1",
		ForceVerifyFail:  forceFail,
	}
}

// CheckMacBundleOwner mirrors checkMacBundleOwner.
func CheckMacBundleOwner(appPath string) error {
	info, err := os.Stat(appPath)
	if err != nil {
		return err
	}
	// Owner UID is not exposed portably by os.FileInfo; use syscall on unix via helper.
	return checkOwnerUID(info, appPath)
}

// CheckMacBundleAccess mirrors checkMacBundleAccess.
func CheckMacBundleAccess(appPath, asarPath string) error {
	if err := CheckMacBundleOwner(appPath); err != nil {
		return err
	}
	dir := filepath.Dir(asarPath)
	if err := checkWritableDir(dir); err != nil {
		return err
	}
	for _, file := range []string{asarPath, filepath.Join(appPath, "Contents", "Info.plist")} {
		f, err := os.OpenFile(file, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		f.Close()
	}
	return nil
}

// DownloadClaudeResult is the result of DownloadClaude.
type DownloadClaudeResult struct {
	FilePath string
	Version  string
	Platform string
}

// DownloadClaude mirrors downloadClaude with injectable HTTP client/runner.
func DownloadClaude(platform, arch, root string, macReleaseURL, macReleaseVersion string, client *http.Client, run Runner, logf func(string)) (*DownloadClaudeResult, error) {
	if logf == nil {
		logf = func(string) {}
	}
	destDir, err := InstallerCache(root, platform, run)
	if err != nil {
		return nil, err
	}
	if arch != "arm64" {
		arch = "x64"
	}
	if platform == "darwin" {
		logf("Fetching latest Claude Desktop release info from Anthropic CDN...")
		urlStr, version := macReleaseURL, macReleaseVersion
		if urlStr == "" {
			var gerr error
			urlStr, version, gerr = GetMacDownloadURL(client)
			if gerr != nil {
				return nil, gerr
			}
		}
		dest := filepath.Join(destDir, "Claude-"+version+".zip")
		if IsZipComplete(dest) {
			logf("Using verified cached package: " + dest)
			return &DownloadClaudeResult{FilePath: dest, Version: version, Platform: "darwin"}, nil
		}
		if _, err := os.Stat(dest); err == nil {
			info, _ := os.Stat(dest)
			logf(fmt.Sprintf("Found partial download (%.1f MB). Resuming download...", float64(info.Size())/(1024*1024)))
		} else {
			logf(fmt.Sprintf("Downloading Claude Desktop %s (%s)...", version, arch))
		}
		if err := DownloadFile(client, urlStr, dest, nil); err != nil {
			return nil, err
		}
		if !IsZipComplete(dest) {
			logf("Downloaded archive appears incomplete. Retrying clean download...")
			_ = os.Remove(dest)
			if err := DownloadFile(client, urlStr, dest, nil); err != nil {
				return nil, err
			}
		}
		return &DownloadClaudeResult{FilePath: dest, Version: version, Platform: "darwin"}, nil
	}
	if platform == "win32" {
		logf("Fetching latest Claude Desktop MSIX info from Anthropic CDN...")
		urlStr, version, err := GetWindowsDownloadURL(client, arch)
		if err != nil {
			return nil, err
		}
		dest := filepath.Join(destDir, "Claude-"+version+"-"+arch+".msix")
		zipAlias := regexp.MustCompile(`(?i)\.msix$`).ReplaceAllString(dest, ".zip")
		if _, err := os.Stat(dest); err == nil {
			if !IsZipComplete(dest) {
				logf("Clearing corrupted or incomplete cached package: " + dest)
				_ = os.Remove(dest)
				_ = os.Remove(zipAlias)
			} else {
				logf("Using verified cached package: " + dest)
				if err := VerifyWindowsPublisher(dest, run, nil); err != nil {
					return nil, err
				}
				return &DownloadClaudeResult{FilePath: dest, Version: version, Platform: "win32"}, nil
			}
		}
		logf(fmt.Sprintf("Downloading fresh Claude Desktop %s (%s)...", version, arch))
		if err := DownloadFile(client, urlStr, dest, nil); err != nil {
			return nil, err
		}
		if !IsZipComplete(dest) {
			logf("Downloaded package appears incomplete or corrupt. Retrying clean download...")
			_ = os.Remove(dest)
			_ = os.Remove(zipAlias)
			if err := DownloadFile(client, urlStr, dest, nil); err != nil {
				return nil, err
			}
		}
		if err := VerifyWindowsPublisher(dest, run, nil); err != nil {
			return nil, err
		}
		return &DownloadClaudeResult{FilePath: dest, Version: version, Platform: "win32"}, nil
	}
	return nil, fmt.Errorf("Unsupported platform: %s", platform)
}

// InstallDownloadedClaude extracts the downloaded package. Runner/exec abstraction keeps the
// destructive steps confined to fixture temp dirs in tests.
func InstallDownloadedClaude(filePath, platform, home string, run Runner, logf func(string)) (string, error) {
	if run == nil {
		run = DefaultRunner()
	}
	if logf == nil {
		logf = func(string) {}
	}
	if platform == "darwin" {
		destDir := "/Applications"
		if !canWrite(destDir) {
			destDir = filepath.Join(home, "Applications")
			_ = os.MkdirAll(destDir, 0o755)
		}
		appDest := filepath.Join(destDir, "Claude.app")
		if _, err := os.Stat(appDest); err == nil {
			logf("Removing previous broken/outdated app bundle at " + appDest)
			_ = os.RemoveAll(appDest)
		}
		logf(fmt.Sprintf("Extracting Claude.app directly to %s with ditto...", destDir))
		if res := run.Run("ditto", []string{"-xk", filePath, destDir}, nil); res.Error != nil || res.Status != 0 {
			return "", errors.New("ditto extraction failed")
		}
		if _, err := os.Stat(appDest); err != nil {
			return "", fmt.Errorf("Claude.app not found at %s after extraction", appDest)
		}
		return appDest, nil
	}
	if platform == "win32" {
		destDir := filepath.Join(home, "AppData", "Local", "ClaudeDesktopInjector", "Claude")
		_ = os.RemoveAll(destDir)
		_ = os.MkdirAll(destDir, 0o755)
		if !IsZipComplete(filePath) {
			_ = os.Remove(filePath)
			return "", fmt.Errorf("The installer package at %s was incomplete or corrupted. It has been removed. Please run the installer again to complete the download.", filePath)
		}
		zipAlias := regexp.MustCompile(`(?i)\.msix$`).ReplaceAllString(filePath, ".zip")
		if err := copyFile(filePath, zipAlias); err != nil {
			return "", err
		}
		logf("Extracting portable Claude package...")
		extracted := false
		res := run.Run("tar.exe", []string{"-xf", zipAlias, "-C", destDir}, nil)
		if res.Error == nil && res.Status == 0 {
			extracted = true
		}
		if !extracted {
			res = run.Run("powershell.exe", []string{"-NoProfile", "-Command",
				fmt.Sprintf(`Expand-Archive -Path "%s" -DestinationPath "%s" -Force`, zipAlias, destDir)}, nil)
			if res.Error != nil || res.Status != 0 {
				return "", errors.New("Expand-Archive failed")
			}
		}
		return destDir, nil
	}
	return "", fmt.Errorf("Unsupported platform: %s", platform)
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

func canWrite(dir string) bool {
	f, err := os.CreateTemp(dir, ".ccu-write-check-")
	if err != nil {
		return false
	}
	name := f.Name()
	f.Close()
	_ = os.Remove(name)
	return true
}

// SHA256Hex helper.
func SHA256Hex(data []byte) string {
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}

// Re-export patch error for callers.
var ErrClaudeRunning = &patch.ClaudeRunningError{}

// RuntimeOS reports the host GOOS, kept for diagnostics.
func RuntimeOS() string { return runtime.GOOS }
