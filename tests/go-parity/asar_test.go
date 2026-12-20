// This package is a test harness only. The Node installer stays in production.
package parity

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os/exec"
	"testing"
)

type observation struct {
	Accepted   bool
	Header     []byte
	DataOffset int
	Digest     string
}

// Replace this test adapter with internal/asar and internal/integrity once the port starts.
func inspect(raw []byte) observation {
	if len(raw) < 16 {
		return observation{}
	}
	word := binary.LittleEndian.Uint32
	end := 16 + int(word(raw[12:16]))
	offset := 8 + int(word(raw[4:8]))
	if word(raw[:4]) != 4 || word(raw[8:12]) < 4 || end <= 16 ||
		end > 16+64*1024*1024 || offset < end || offset > len(raw) {
		return observation{}
	}
	header := raw[16:end]
	var index struct{ Files map[string]json.RawMessage }
	if json.Unmarshal(header, &index) != nil || index.Files == nil {
		return observation{}
	}
	return observation{true, header, offset, fmt.Sprintf("%x", sha256.Sum256(header))}
}

func archive(header string, body []byte) []byte {
	offset := (16 + len(header) + 3) &^ 3
	raw := make([]byte, offset)
	for i, v := range []int{4, offset - 8, offset - 12, len(header)} {
		binary.LittleEndian.PutUint32(raw[4*i:], uint32(v))
	}
	copy(raw[16:], header)
	return append(raw, body...)
}

func TestNodeParity(t *testing.T) {
	type fixture struct {
		name  string
		raw   []byte
		valid bool
	}
	var cases []fixture
	for pad := 0; pad < 4; pad++ {
		// Trailing whitespace changes the hash even when parsed JSON is identical.
		header := `{"files":{"nested":{"files":{"café.js":{"offset":"0","size":3}}}}}` + string(bytes.Repeat([]byte{' '}, pad))
		cases = append(cases, fixture{fmt.Sprintf("alignment-%d", pad), archive(header, []byte{0, 128, 255}), true})
	}
	huge := archive(`{"files":{}}`, nil)
	binary.LittleEndian.PutUint32(huge[12:], 0xffffffff)
	cases = append(cases,
		fixture{"empty-index", archive(`{"files":{}}`, nil), true},
		fixture{"unpacked", archive(`{"files":{"native.node":{"unpacked":true,"size":16}}}`, nil), true},
		fixture{"short-prefix", []byte{4, 0, 0}, false},
		fixture{"oversized-length", huge, false},
		fixture{"invalid-json", archive("{", nil), false},
		fixture{"missing-index", archive("{}", nil), false},
		fixture{"truncated-header", archive(`{"files":{}}`, nil)[:18], false},
	)
	inputs := make([][]byte, len(cases))
	for i, c := range cases {
		inputs[i] = c.raw
	}
	var refs []observation
	nodeReference(t, "headers", inputs, &refs)
	if len(refs) != len(cases) {
		t.Fatalf("expected %d observations, got %d", len(cases), len(refs))
	}
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, want := inspect(c.raw), refs[i]
			if got.Accepted != c.valid || want.Accepted != c.valid {
				t.Fatalf("accepted: Go=%v Node=%v expected=%v", got.Accepted, want.Accepted, c.valid)
			}
			if !c.valid {
				return
			}
			if !bytes.Equal(got.Header, want.Header) || got.DataOffset != want.DataOffset || got.Digest != want.Digest {
				t.Fatalf("Go=%+v Node=%+v", got, want)
			}
		})
	}
}

func nodeReference(t *testing.T, mode string, inputs, result any) {
	t.Helper()
	data, err := json.Marshal(inputs)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", "reference.js", mode)
	home := t.TempDir()
	cmd.Env = append(cmd.Environ(), "HOME="+home, "TMPDIR="+home, "USERPROFILE="+home, "TEMP="+home, "TMP="+home)
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Node reference failed: %v %s", err, out)
	}
	if err := json.Unmarshal(out, result); err != nil {
		t.Fatal(err)
	}
}
