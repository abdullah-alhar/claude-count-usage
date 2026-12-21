package payloadgen

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMissingSourcePreservesDestination(t *testing.T) {
	root := t.TempDir()
	dest := t.TempDir()
	prev := filepath.Join(dest, "manifest.json")
	if err := os.WriteFile(prev, []byte("previous"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Generate(root, dest); err == nil || !strings.Contains(err.Error(), "manifest_electron.json") {
		t.Fatalf("missing manifest error: %v", err)
	}
	if data, err := os.ReadFile(prev); err != nil || string(data) != "previous" {
		t.Fatalf("existing payload changed: %q, %v", data, err)
	}
}
