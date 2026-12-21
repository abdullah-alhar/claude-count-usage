package payload

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"testing"

	"github.com/abdullah-alhar/claude-count-usage/internal/payloadgen"
)

type oracleEntry struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
	Size   int    `json:"size"`
}

func TestEmbeddedPayloadMatchesBuildPackageEntries(t *testing.T) {
	repo, err := filepath.Abs("..")
	if err != nil {
		t.Fatal(err)
	}
	tmpHome := t.TempDir()
	generated := filepath.Join(tmpHome, "generated")
	if err := payloadgen.Generate(repo, generated); err != nil {
		t.Fatal(err)
	}
	script := `
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const repo = process.argv[1];
const { buildInstallerEntries } = require(path.join(repo, 'scripts/build-package.js'));
const EXTENSION_ENTRIES = [
  'manifest_electron.json', 'background.js', 'bg-components', 'content-components',
  'lib', 'shared', 'injections', 'tracker-styles.css', 'icon128.png'
];
const RUNTIME_ENTRIES = ['wrapper-runtime.js', 'ccu-update.js'];
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-payload-oracle-'));
try {
  const ext = path.join(staging, 'extension');
  const runtime = path.join(staging, 'runtime');
  fs.mkdirSync(ext, { recursive: true });
  fs.mkdirSync(runtime, { recursive: true });
  for (const name of EXTENSION_ENTRIES) {
    const src = path.join(repo, name);
    if (!fs.existsSync(src)) throw new Error('Missing ' + name);
    fs.cpSync(src, path.join(ext, name), { recursive: true });
  }
  for (const name of RUNTIME_ENTRIES) {
    fs.cpSync(path.join(repo, name), path.join(runtime, name), { recursive: true });
  }
  fs.copyFileSync(path.join(repo, 'manifest_electron.json'), path.join(ext, 'manifest.json'));
  const entries = buildInstallerEntries(repo, ext, runtime);
  const out = entries.map(entry => ({
    name: entry.name,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(entry.file)).digest('hex'),
    size: fs.statSync(entry.file).size
  }));
  process.stdout.write(JSON.stringify(out));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
`
	cmd := exec.Command("node", "-e", script, repo)
	cmd.Env = append(os.Environ(), "HOME="+tmpHome, "TMPDIR="+tmpHome, "TMP="+tmpHome, "TEMP="+tmpHome)
	raw, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node oracle failed: %v\n%s", err, raw)
	}
	var oracle []oracleEntry
	if err := json.Unmarshal(raw, &oracle); err != nil {
		t.Fatalf("parse oracle: %v\n%s", err, raw)
	}
	expected := map[string]oracleEntry{}
	for _, entry := range oracle {
		expected[entry.Name] = entry
	}
	gotNames := Names()
	var wantNames []string
	for name := range expected {
		wantNames = append(wantNames, name)
	}
	sort.Strings(wantNames)
	if len(gotNames) != len(wantNames) {
		t.Fatalf("embedded payload has %d files, want %d\ngot=%v\nwant=%v", len(gotNames), len(wantNames), gotNames, wantNames)
	}
	for i := range wantNames {
		if gotNames[i] != wantNames[i] {
			t.Fatalf("name mismatch at %d: got %q want %q", i, gotNames[i], wantNames[i])
		}
	}
	for _, name := range wantNames {
		data, err := Read(name)
		if err != nil {
			t.Fatalf("read embedded %s: %v", name, err)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != expected[name].SHA256 {
			t.Fatalf("sha mismatch for %s", name)
		}
		if len(data) != expected[name].Size {
			t.Fatalf("size mismatch for %s: got %d want %d", name, len(data), expected[name].Size)
		}
		genData, err := os.ReadFile(filepath.Join(generated, filepath.FromSlash(name)))
		if err != nil {
			t.Fatalf("read generated %s: %v", name, err)
		}
		if !bytes.Equal(data, genData) {
			t.Fatalf("embedded != generated for %s", name)
		}
	}
	writeDir := filepath.Join(tmpHome, "written")
	if err := WriteTo(writeDir); err != nil {
		t.Fatal(err)
	}
	for _, name := range wantNames {
		data, err := Read(name)
		if err != nil {
			t.Fatal(err)
		}
		written, err := os.ReadFile(filepath.Join(writeDir, filepath.FromSlash(name)))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(data, written) {
			t.Fatalf("WriteTo mismatch for %s", name)
		}
	}
}
