package platform

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
)

type fakeRunner struct {
	results map[string]RunResult
	calls   []string
}

func (f *fakeRunner) Run(command string, args []string, env []string) RunResult {
	f.calls = append(f.calls, command+" "+strings.Join(args, " "))
	if r, ok := f.results[command+" "+strings.Join(args, " ")]; ok {
		return r
	}
	if r, ok := f.results[command]; ok {
		return r
	}
	return RunResult{Status: 0}
}

func TestIsClaudeRunningFailClosed(t *testing.T) {
	// darwin pgrep status 0 -> running; 1 -> not running; other/error -> heal true, non-heal false.
	cases := []struct {
		name    string
		res     RunResult
		heal    bool
		running bool
	}{
		{"darwin-running", RunResult{Status: 0}, true, true},
		{"darwin-not-running", RunResult{Status: 1}, true, false},
		{"darwin-error-heal", RunResult{Status: -1, Error: fmt.Errorf("boom")}, true, true},
		{"darwin-error-normal", RunResult{Status: -1, Error: fmt.Errorf("boom")}, false, false},
		{"darwin-status2-heal", RunResult{Status: 2}, true, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := &fakeRunner{results: map[string]RunResult{"pgrep -x Claude": c.res}}
			if got := IsClaudeRunning("darwin", r, c.heal, func(string) {}); got != c.running {
				t.Fatalf("got %v want %v", got, c.running)
			}
		})
	}
	wrunner := &fakeRunner{results: map[string]RunResult{
		"tasklist": {Status: 1, Stdout: "INFO: No tasks are running which match the specified criteria."},
	}}
	if !IsClaudeRunning("win32", wrunner, true, nil) {
		t.Fatal("tasklist non-zero status must fail closed as running in heal mode")
	}
	if IsClaudeRunning("win32", wrunner, false, nil) {
		t.Fatal("tasklist non-zero status is not running in non-heal mode")
	}
	wrunner.results["tasklist"] = RunResult{Status: 0, Stdout: `"claude.exe","123","Console","1","10 K"`}
	if !IsClaudeRunning("win32", wrunner, false, nil) {
		t.Fatal("expected running")
	}
	wrunner.results["tasklist"] = RunResult{Status: 0, Stdout: "INFO: No tasks are running which match the specified criteria."}
	if IsClaudeRunning("win32", wrunner, true, nil) {
		t.Fatal("No tasks should be not running")
	}
	wrunner.results["tasklist"] = RunResult{Status: 0, Stdout: "weird"}
	if !IsClaudeRunning("win32", wrunner, true, nil) {
		t.Fatal("unrecognized output must fail closed in heal mode")
	}
}

func TestCheckedDownloadURL(t *testing.T) {
	ok := []string{
		"https://claude.ai/api/desktop/win32/x64/msix/latest/redirect",
		"https://downloads.claude.ai/releases/darwin/universal/RELEASES.json",
		"https://github.com/foo/bar.zip",
	}
	for _, u := range ok {
		if _, err := CheckedDownloadURL(u, ""); err != nil {
			t.Fatalf("expected allowed %s: %v", u, err)
		}
	}
	bad := []string{
		"http://github.com/asset", "https://example.invalid/asset", "https://claude.ai:444/x",
		"https://user:pass@claude.ai/x", "https://evil.claude.ai/x",
	}
	for _, u := range bad {
		if _, err := CheckedDownloadURL(u, ""); err == nil {
			t.Fatalf("expected rejection %s", u)
		}
	}
	if _, err := CheckedDownloadURL("/asset", "https://github.com/x"); err != nil {
		t.Fatalf("relative same-host redirect should pass: %v", err)
	}
	if _, err := CheckedDownloadURL("http://github.com/asset", "https://github.com/x"); err == nil {
		t.Fatal("expected scheme downgrade rejection")
	}
}

func TestHTTPGetRedirectsLimit(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/next", http.StatusFound)
	}))
	defer server.Close()
	// Host is not allowlisted, so rewrite URL host check through a custom transport is not possible;
	// verify that CheckedDownloadURL rejects the httptest host before network use.
	_, err := HTTPGet(server.Client(), server.URL, 5, 100)
	if err == nil || !strings.Contains(err.Error(), "Unexpected installer download origin") {
		t.Fatalf("expected origin rejection, got %v", err)
	}
}

func TestPatchWindowsExeBytes(t *testing.T) {
	oldHash := strings.Repeat("a", 64)
	newHash := strings.Repeat("b", 64)
	buf := []byte("xx" + oldHash + `{"value":"` + oldHash + `"} app.asar ` + oldHash + " tail")
	sentinel := "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
	fuses := append([]byte(sentinel), 1, 6, 0, 0, 0, 0, '1', '1')
	buf = append(buf, fuses...)
	out, changed, err := PatchWindowsExeBytes(buf, oldHash, newHash, nil)
	if err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	if strings.Contains(string(out), oldHash) {
		t.Fatal("old hash remains")
	}
	sidx := bytes.Index(out, []byte(sentinel))
	if out[sidx+len(sentinel)+2+4] != '0' || out[sidx+len(sentinel)+2+5] != '0' {
		t.Fatal("fuses not disabled")
	}
	// No match leaves buffer unchanged.
	same, changed, _ := PatchWindowsExeBytes([]byte("hello"), "", newHash, nil)
	if changed || string(same) != "hello" {
		t.Fatal("unexpected change")
	}
}

func TestMacInstallAction(t *testing.T) {
	if a, err := MacInstallAction("", "1.0.0", false); err != nil || a != "download" {
		t.Fatalf("empty install: %v %v", a, err)
	}
	if a, _ := MacInstallAction("1.0.0", "1.1.0", true); a != "download" {
		t.Fatalf("older should download: %s", a)
	}
	if a, _ := MacInstallAction("1.1.0", "1.1.0", true); a != "reuse" {
		t.Fatalf("same healthy should reuse: %s", a)
	}
	if a, _ := MacInstallAction("1.1.0", "1.1.0", false); a != "download" {
		t.Fatalf("same unhealthy should download: %s", a)
	}
	if _, err := MacInstallAction("2.0.0", "1.0.0", false); err == nil {
		t.Fatal("expected no-downgrade error")
	}
	if _, err := MacInstallAction("bad", "1.0.0", true); err == nil {
		t.Fatal("expected unrecognized version error")
	}
}

func TestResolveHealOverridesRefusals(t *testing.T) {
	home := t.TempDir()
	env := map[string]string{}
	got := ResolveHealOverrides("", false, env, home, nil, "darwin")
	if !got.OK || got.Enabled {
		t.Fatalf("empty app path should be disabled ok: %+v", got)
	}
	realApp := filepath.Join(home, "Applications", "Claude.app")
	got = ResolveHealOverrides(realApp, false, env, home, nil, "darwin")
	if got.OK || !strings.Contains(got.Error, "against real Claude.app") {
		t.Fatalf("expected real app refusal, got %+v", got)
	}
	got = ResolveHealOverrides("/tmp/fixture.app", false, env, home, nil, "darwin")
	if got.OK || !strings.Contains(got.Error, "without CCU_RUNTIME_DIR") {
		t.Fatalf("expected runtime dir refusal, got %+v", got)
	}
	env["CCU_RUNTIME_DIR"] = filepath.Join(home, "Library", "Application Support", "ClaudeCountUsage")
	got = ResolveHealOverrides("/tmp/fixture.app", false, env, home, nil, "darwin")
	if got.OK || !strings.Contains(got.Error, "real ClaudeCountUsage") {
		t.Fatalf("expected real runtime refusal, got %+v", got)
	}
	env["CCU_RUNTIME_DIR"] = filepath.Join(home, "iso")
	env["CCU_ASSUME_NOT_RUNNING"] = "1"
	env["CCU_FORCE_VERIFY_FAIL"] = " marker "
	got = ResolveHealOverrides("/tmp/fixture.app", false, env, home, nil, "darwin")
	if !got.OK || !got.Enabled || got.RuntimeDir != filepath.Join(home, "iso") || !got.AssumeNotRunning || got.ForceVerifyFail != "marker" {
		t.Fatalf("unexpected override result %+v", got)
	}
	// allowReal permits real target without runtime dir.
	got = ResolveHealOverrides(realApp, true, map[string]string{}, home, nil, "darwin")
	if !got.OK || !got.Enabled {
		t.Fatalf("expected allowReal ok, got %+v", got)
	}
}

func TestWithoutRestrictedEntitlements(t *testing.T) {
	in := map[string]any{
		"com.apple.security.virtualization":     true,
		"keychain-access-groups":                []any{"x"},
		"application-identifier":                "TEAM.id",
		"com.apple.application-identifier":      "TEAM.id",
		"com.apple.security.application-groups": []any{"g"},
		"com.apple.developer.team-identifier":   "TEAM",
	}
	out := WithoutRestricted(in)
	if len(out) != 1 || out["com.apple.security.virtualization"] != true {
		t.Fatalf("unexpected restricted filtering: %#v", out)
	}
}

func TestIsZipComplete(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "pkg.msix")
	_ = os.WriteFile(file, append(bytes.Repeat([]byte{'x'}, 1024), []byte("PK\x05\x06")...), 0o600)
	if !IsZipComplete(file) {
		t.Fatal("expected complete zip")
	}
	_ = os.WriteFile(file, bytes.Repeat([]byte{'x'}, 1024), 0o600)
	if IsZipComplete(file) {
		t.Fatal("expected incomplete zip")
	}
	_ = os.WriteFile(file, []byte("PK\x05\x06"), 0o600)
	if IsZipComplete(file) {
		t.Fatal("too small")
	}
}

func TestVerifyWindowsPublisher(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "pkg.msix")
	_ = os.WriteFile(file, []byte("data"), 0o600)
	good := &fakeRunner{results: map[string]RunResult{"powershell.exe": {Stdout: `{"status":"Valid","publisher":"Anthropic, PBC"}`}}}
	if err := VerifyWindowsPublisher(file, good, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatal("valid package was removed")
	}
	bad := &fakeRunner{results: map[string]RunResult{"powershell.exe": {Stdout: `{"status":"NotSigned","publisher":"Evil"}`}}}
	if err := VerifyWindowsPublisher(file, bad, nil); err == nil {
		t.Fatal("expected bad publisher rejection")
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("bad package should be discarded")
	}
}

func TestVerifyMacHealStatic(t *testing.T) {
	notPatched := VerifyMacHealStatic("/tmp/app", "/tmp/asar", "1",
		func(string, string) asar.CheckResult {
			return asar.CheckResult{State: "unpatched", Details: "no marker"}
		},
		func(string) string { return "" }, func(string) (string, error) { return "abc", nil }, nil)
	if notPatched.OK || notPatched.FailedCheck != "marker" {
		t.Fatalf("unexpected marker failure %+v", notPatched)
	}
	patched := VerifyMacHealStatic("/tmp/app", "/tmp/asar", "1",
		func(string, string) asar.CheckResult { return asar.CheckResult{State: "patched"} },
		func(string) string { return "ABC" }, func(string) (string, error) { return "abc", nil },
		func(string) RunResult { return RunResult{Status: 0} })
	if !patched.OK {
		t.Fatalf("expected ok, got %+v", patched)
	}
	mismatch := VerifyMacHealStatic("/tmp/app", "/tmp/asar", "1",
		func(string, string) asar.CheckResult { return asar.CheckResult{State: "patched"} },
		func(string) string { return "fff" }, func(string) (string, error) { return "abc", nil },
		func(string) RunResult { return RunResult{Status: 0} })
	if mismatch.OK || mismatch.FailedCheck != "plist-integrity" {
		t.Fatalf("expected plist mismatch %+v", mismatch)
	}
}
