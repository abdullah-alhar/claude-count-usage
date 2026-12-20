package parity

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"unicode/utf16"
)

type tableInput struct {
	Table     map[string]struct{ Algorithm, Hash string }
	Overrides map[string]string
}

func tableDigest(input tableInput) string {
	if len(input.Table) == 0 {
		return ""
	}
	keys := make([]string, 0, len(input.Table))
	for k := range input.Table {
		keys = append(keys, k)
	}
	// Node's Array.sort compares UTF-16 code units, unlike Go's UTF-8 string order.
	slices.SortFunc(keys, func(a, b string) int {
		return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
	})
	hash := sha256.New()
	for _, key := range keys {
		entry := input.Table[key]
		if override := input.Overrides[key]; override != "" {
			entry.Hash = override
		}
		hash.Write([]byte(key + entry.Algorithm + entry.Hash))
	}
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func TestIntegrityTableParity(t *testing.T) {
	// Send raw JSON so the Go encoder cannot sort the keys before Node sees them.
	const ab = `{"A":{"algorithm":"SHA256","hash":"abc"},"B":{"algorithm":"SHA256","hash":"def"}}`
	const ba = `{"B":{"algorithm":"SHA256","hash":"def"},"A":{"algorithm":"SHA256","hash":"abc"}}`
	const joined = "ASHA256abcBSHA256def"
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
	var refs []string
	nodeReference(t, "tables", inputs, &refs)
	if len(refs) != len(cases) {
		t.Fatal("incomplete integrity table results")
	}
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var input tableInput
			if err := json.Unmarshal(inputs[i], &input); err != nil {
				t.Fatal(err)
			}
			want := ""
			if c.expectedText != "" {
				want = fmt.Sprintf("%x", sha256.Sum256([]byte(c.expectedText)))
			}
			if got := tableDigest(input); got != want || refs[i] != want {
				t.Fatalf("Go=%q Node=%q expected=%q", got, refs[i], want)
			}
		})
	}
}

// Keep the ASAR header digest distinct from per-file content integrity.
func TestHeaderHashScope(t *testing.T) {
	const header = `{"files":{"x":{"size":1,"offset":"0"}}}`
	raw := archive(header, []byte{1})
	changed := archive(header, []byte{2})
	spaced := archive(header+" ", []byte{1})
	var refs []observation
	nodeReference(t, "headers", [][]byte{raw, changed, spaced}, &refs)
	if len(refs) != 3 {
		t.Fatal("incomplete header results")
	}
	for i, data := range [][]byte{raw, changed, spaced} {
		if !refs[i].Accepted || inspect(data).Digest != refs[i].Digest {
			t.Fatalf("digest mismatch for input %d", i)
		}
	}
	t.Run("body-only", func(t *testing.T) {
		if refs[0].Digest != refs[1].Digest {
			t.Fatal("body bytes included in header digest")
		}
	})
	t.Run("raw-json-whitespace", func(t *testing.T) {
		if refs[0].Digest == refs[2].Digest {
			t.Fatal("header whitespace was discarded")
		}
	})
}
