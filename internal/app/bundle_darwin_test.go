package app

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/abdullah-alhar/claude-count-usage/internal/patch"
	"github.com/abdullah-alhar/claude-count-usage/internal/platform"
)

// Exercise the host's plist and signing tools without locating or launching Claude.
func TestMacBundleRoundTrip(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	app := filepath.Join(home, "Fixture.app")
	contents := filepath.Join(app, "Contents")
	archive := filepath.Join(contents, "Resources", "app.asar")
	original := writeFixtureAsar(t, archive, false)
	executable, err := os.ReadFile("/usr/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(contents, "MacOS", "Fixture"), executable, 0755)
	writeTestFile(t, filepath.Join(contents, "Info.plist"), []byte(`<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.example.ccu.fixture</string>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict>
<key>hash</key><string>pending</string></dict></dict></dict></plist>`), 0644)
	signAndVerify := func() {
		t.Helper()
		if _, err := platform.UpdateInfoPlistHash(app, archive, nil, nil); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("/usr/bin/codesign", "--force", "--sign", "-", app).CombinedOutput(); err != nil {
			t.Fatalf("sign fixture: %v: %s", err, out)
		}
		if err := platform.VerifyMacSignature(app, archive, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	signAndVerify()
	opts := patch.Options{Home: home, SourceDir: materializePayload(t), RuntimeDir: filepath.Join(home, "runtime")}
	if _, err := patch.PatchAsar(archive, opts.SourceDir, opts); err != nil {
		t.Fatal(err)
	}
	if err := platform.VerifyInfoPlistHash(app, archive, nil, nil); err == nil {
		t.Fatal("accepted stale integrity hash")
	}
	signAndVerify()
	if result := platform.VerifyMacHealStatic(app, archive, "", nil, nil, nil, nil); !result.OK {
		t.Fatalf("heal verification: %+v", result)
	}
	if err := patch.UnpatchAsar(archive, opts); err != nil {
		t.Fatal(err)
	}
	if restored, err := os.ReadFile(archive); err != nil || !bytes.Equal(restored, original) {
		t.Fatalf("archive not restored byte for byte: %v", err)
	}
	signAndVerify()
}
