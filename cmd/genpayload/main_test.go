package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestGenerateFromExplicitRoot(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "new payload")
	cmd := exec.Command("go", "run", ".", root, dest)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	want, err := os.ReadFile(filepath.Join(root, "manifest_electron.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"manifest.json", "manifest_electron.json"} {
		if data, err := os.ReadFile(filepath.Join(dest, name)); err != nil || !bytes.Equal(data, want) {
			t.Fatalf("incorrect %s: %v", name, err)
		}
	}
}
