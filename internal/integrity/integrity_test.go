package integrity

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
)

func TestComputeIntegrityExactBytes(t *testing.T) {
	data := []byte("hello")
	obj := ComputeIntegrity(data)
	wantHash := sha256.Sum256(data)
	hexHash := hex.EncodeToString(wantHash[:])
	want := `{"algorithm":"SHA256","hash":"` + hexHash + `","blockSize":4194304,"blocks":["` + hexHash + `"]}`
	if got := asar.StringifyJSON(obj); got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func nodeTables(t *testing.T, inputs []json.RawMessage) []string {
	t.Helper()
	ref := filepath.Join("..", "..", "tests", "go-parity", "reference.js")
	data, err := json.Marshal(inputs)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", ref, "tables")
	home := t.TempDir()
	cmd.Env = append(os.Environ(), "HOME="+home, "TMPDIR="+home, "USERPROFILE="+home, "TEMP="+home, "TMP="+home)
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Node reference failed: %v %s", err, out)
	}
	var refs []string
	if err := json.Unmarshal(out, &refs); err != nil {
		t.Fatal(err)
	}
	return refs
}

func TestTableDigestParityWithNode(t *testing.T) {
	const ab = `{"A":{"algorithm":"SHA256","hash":"abc"},"B":{"algorithm":"SHA256","hash":"def"}}`
	const ba = `{"B":{"algorithm":"SHA256","hash":"def"},"A":{"algorithm":"SHA256","hash":"abc"}}`
	joined := "ASHA256abcBSHA256def"
	cases := []struct{ name, input, expectedText string }{
		{"absent", `{"table":null}`, ""},
		{"empty", `{"table":{}}`, ""},
		{"single", `{"table":{"Resources/app.asar":{"algorithm":"SHA256","hash":"abc"}}}`, "Resources/app.asarSHA256abc"},
		{"ordered", `{"table":` + ab + `}`, joined},
		{"reversed", `{"table":` + ba + `}`, joined},
		{"one-override", `{"table":` + ba + `,"overrides":{"B":"old"}}`, "ASHA256abcBSHA256old"},
		{"multiple-overrides", `{"table":` + ab + `,"overrides":{"A":"1","B":"2"}}`, "ASHA2561BSHA2562"},
		{"ignored-overrides", `{"table":` + ab + `,"overrides":{"A":"","C":"unused"}}`, joined},
		{"utf16-order", `{"table":{"\ue000":{"algorithm":"SHA256","hash":"b"},"🚀":{"algorithm":"SHA256","hash":"a"}}}`, "🚀SHA256a\ue000SHA256b"},
	}
	inputs := make([]json.RawMessage, len(cases))
	for i, c := range cases {
		inputs[i] = json.RawMessage(c.input)
	}
	refs := nodeTables(t, inputs)
	if len(refs) != len(cases) {
		t.Fatalf("incomplete reference results: %d", len(refs))
	}
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var parsed struct {
				Table     json.RawMessage `json:"table"`
				Overrides json.RawMessage `json:"overrides"`
			}
			if err := json.Unmarshal(inputs[i], &parsed); err != nil {
				t.Fatal(err)
			}
			got, err := TableDigestFromJSON(parsed.Table, parsed.Overrides)
			if err != nil {
				t.Fatal(err)
			}
			want := ""
			if c.expectedText != "" {
				h := sha256.Sum256([]byte(c.expectedText))
				want = hex.EncodeToString(h[:])
			}
			if got != want || refs[i] != want {
				t.Fatalf("Go=%q Node=%q expected=%q", got, refs[i], want)
			}
		})
	}
}

func TestEmbeddedFingerprint(t *testing.T) {
	digest := bytes.Repeat([]byte{0x11}, 32)
	old := bytes.Repeat([]byte{0x22}, 32)
	prefix := []byte("header")
	sentinel := append(append([]byte{}, Sentinel...), 1, 1)
	sentinel = append(sentinel, old...)
	sentinel = append(sentinel, []byte("tail")...)
	binary := append(append([]byte{}, prefix...), sentinel...)
	res, err := ApplyEmbeddedIntegrityFingerprint(binary, FingerprintOptions{Digest: digest})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Replaced || res.Mode != "sentinel" {
		t.Fatalf("unexpected result %+v", res)
	}
	slot := bytes.Index(res.Binary, Sentinel)
	if !bytes.Equal(res.Binary[slot+34:slot+66], digest) {
		t.Fatal("digest not replaced")
	}

	// Legacy embedded 64-char hash replacement.
	oldHash := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	newHash := "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	legacy := []byte("xx" + oldHash + "yy" + oldHash + "zz")
	res2, err := ApplyEmbeddedIntegrityFingerprint(legacy, FingerprintOptions{
		Digest: digest, OldHash: oldHash, NewHeaderHash: newHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	if res2.Mode != "embedded" || string(res2.Binary) != "xx"+newHash+"yy"+newHash+"zz" {
		t.Fatalf("legacy replacement failed: %s", res2.Binary)
	}

	// Raw old table digest replacement.
	raw := append(append([]byte("a"), old...), []byte("b")...)
	res3, err := ApplyEmbeddedIntegrityFingerprint(raw, FingerprintOptions{
		Digest: digest, OldTableDigest: old,
	})
	if err != nil {
		t.Fatal(err)
	}
	want := append(append([]byte("a"), digest...), []byte("b")...)
	if res3.Mode != "embedded" || !bytes.Equal(res3.Binary, want) {
		t.Fatalf("raw digest replacement failed")
	}

	// Bad sentinel format errors.
	bad := append(append([]byte{}, Sentinel...), 2, 2)
	bad = append(bad, make([]byte, 32)...)
	if _, err := ApplyEmbeddedIntegrityFingerprint(bad, FingerprintOptions{Digest: digest}); err == nil {
		t.Fatal("expected format error")
	}
}
