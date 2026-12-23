package main

import (
	"bytes"
	"io"
	"strings"
	"testing"
)

func TestRunArgsUsageAndPrintOnly(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("TMPDIR", t.TempDir())

	t.Run("no args prints usage", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		if code := runArgs(nil, &stdout, &stderr); code != 1 {
			t.Fatalf("expected exit 1, got %d (stderr=%q)", code, stderr.String())
		}
		if !strings.Contains(stdout.String(), "Usage:") {
			t.Fatalf("expected usage output, got %q", stdout.String())
		}
	})

	t.Run("print-only makes no changes", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		if code := runArgs([]string{"install", "--print-only"}, &stdout, &stderr); code != 0 {
			t.Fatalf("expected exit 0, got %d (stderr=%q)", code, stderr.String())
		}
		if !strings.Contains(stdout.String(), "--print-only makes no changes") {
			t.Fatalf("unexpected print-only output %q", stdout.String())
		}
		if stderr.Len() != 0 {
			t.Fatalf("unexpected stderr %q", stderr.String())
		}
	})
}

func TestGraphicalConsent(t *testing.T) {
	for _, allow := range []bool{false, true} {
		called := false
		code := graphicalInstall(func(message string, confirm bool) (bool, error) {
			if !confirm && !strings.Contains(message, "fixture error: give this installer App Management") {
				t.Fatal(message)
			}
			return allow, nil
		}, func(args []string, out, errOut io.Writer) int {
			called = true
			if strings.Join(args, " ") != "patch --launch" {
				t.Fatal(args)
			}
			io.WriteString(errOut, "fixture error: grant Terminal App Management")
			return 1
		})
		if called != allow || (code == 1) != allow {
			t.Fatal(allow, called, code)
		}
	}
}
