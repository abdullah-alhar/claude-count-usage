package parity

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"
)

type entry struct {
	Files      map[string]entry `json:"files"`
	Size       int              `json:"size"`
	Offset     string           `json:"offset"`
	Unpacked   bool             `json:"unpacked"`
	Executable bool             `json:"executable"`
}

func (e entry) packed(body []byte) ([]byte, bool) {
	offset, err := strconv.Atoi(e.Offset)
	if err != nil || e.Unpacked || offset < 0 || offset > len(body) || e.Size < 0 || e.Size > len(body)-offset {
		return nil, false
	}
	return body[offset : offset+e.Size], true
}

func markerState(raw []byte) string {
	obs := inspect(raw)
	var root entry
	if !obs.Accepted || json.Unmarshal(obs.Header, &root) != nil {
		return "error"
	}
	marker, ok := root.Files[".ccu-marker.json"]
	if !ok {
		return "unpatched"
	}
	data, ok := marker.packed(raw[obs.DataOffset:])
	if !ok || len(data) == 0 || len(data) > 64*1024 {
		return "error"
	}
	var fields map[string]any
	if json.Unmarshal(data, &fields) != nil || fields == nil {
		return "error"
	}
	if fields["patchVersion"] != "fixture-v1" {
		return "stale"
	}
	return "patched"
}

func TestMarkerParity(t *testing.T) {
	marker := func(value string) []byte {
		header := fmt.Sprintf(`{"files":{".ccu-marker.json":{"size":%d,"offset":"3"}}}`, len(value))
		return archive(header, []byte("abc"+value))
	}
	cases := []struct {
		name  string
		raw   []byte
		state string
	}{
		{"absent", archive(`{"files":{}}`, nil), "unpatched"},
		{"current-at-nonzero-offset", marker(`{"payloadVersion":"old","patchVersion":"fixture-v1"}`), "patched"},
		{"stale", marker(`{"patchVersion":"fixture-v0"}`), "stale"},
		{"legacy", marker(`{"payloadVersion":"fixture-v1"}`), "stale"},
		{"numeric-version", marker(`{"patchVersion":1}`), "stale"},
		{"invalid-json", marker("{"), "error"},
		{"empty", marker(""), "error"},
		{"unpacked", archive(`{"files":{".ccu-marker.json":{"size":2,"offset":"0","unpacked":true}}}`, []byte("{}")), "error"},
		{"negative-offset", archive(`{"files":{".ccu-marker.json":{"size":2,"offset":"-1"}}}`, []byte("{}")), "error"},
		{"truncated-body", archive(`{"files":{".ccu-marker.json":{"size":3,"offset":"0"}}}`, []byte("{}")), "error"},
		{"at-size-limit", marker("{}" + strings.Repeat(" ", 65534)), "stale"},
		{"over-size-limit", marker("{}" + strings.Repeat(" ", 65535)), "error"},
	}
	inputs := make([][]byte, len(cases))
	for i, c := range cases {
		inputs[i] = c.raw
	}
	var refs []string
	nodeReference(t, "markers", inputs, &refs)
	if len(refs) != len(cases) {
		t.Fatal("incomplete marker results")
	}
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := markerState(c.raw); got != c.state || refs[i] != c.state {
				t.Fatalf("Go=%s Node=%s expected=%s", got, refs[i], c.state)
			}
		})
	}
}

// Match the field order of newly written Node entries, including the per-file hashes.
func replacement(data []byte, offset int) string {
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	return fmt.Sprintf(`{"size":%d,"offset":"%d","integrity":{"algorithm":"SHA256","hash":"%s","blockSize":4194304,"blocks":["%s"]}}`, len(data), offset, digest, digest)
}

func TestSyntheticRepack(t *testing.T) {
	var ref struct {
		Archive, Wrapper []byte
		Digest, Version  string
		Stable           bool
	}
	nodeReference(t, "repack", nil, &ref)
	if len(ref.Wrapper) == 0 || ref.Version == "" {
		t.Fatal("incomplete repack reference")
	}
	// Treat the existing JavaScript bootstrap as opaque input until the patch port.
	pkg := []byte(`{
  "name": "fixture",
  "main": ".vite/build/ccu_wrapper.js",
  "version": "1.2.3",
  "_originalMain": "index.js"
}`)
	marker := []byte(fmt.Sprintf(`{
  "patchVersion": "%s",
  "payloadVersion": "2.0.1",
  "patchedAt": "2026-01-02T03:04:05.000Z",
  "claudeVersion": "1.2.3",
  "tool": "claude-count-usage"
}`, ref.Version))
	asset, main := []byte{0, 128, 255}, []byte("fixture();")
	mainOffset := len(asset) + len(pkg)
	wrapperOffset := mainOffset + len(main)
	header := fmt.Sprintf(`{"files":{"package.json":%s,"nested":{"files":{"café.bin":{"size":3,"offset":"0"},"native.node":{"unpacked":true,"size":999}}},"index.js":{"size":%d,"offset":"%d"},".vite":{"files":{"build":{"files":{"ccu_wrapper.js":%s}}}},".ccu-marker.json":%s}}`,
		replacement(pkg, len(asset)), len(main), mainOffset, replacement(ref.Wrapper, wrapperOffset), replacement(marker, wrapperOffset+len(ref.Wrapper)))
	want := archive(header, bytes.Join([][]byte{asset, pkg, main, ref.Wrapper, marker}, nil))
	t.Run("full-archive", func(t *testing.T) {
		if !bytes.Equal(want, ref.Archive) {
			i := 0
			for i < len(want) && i < len(ref.Archive) && want[i] == ref.Archive[i] {
				i++
			}
			t.Fatalf("first difference at byte %d (Go length %d, Node length %d)", i, len(want), len(ref.Archive))
		}
	})
	t.Run("header-integrity", func(t *testing.T) {
		if got := inspect(want).Digest; got == "" || got != ref.Digest {
			t.Fatalf("Go=%s Node=%s", got, ref.Digest)
		}
	})
	t.Run("nested-and-unpacked", func(t *testing.T) {
		obs := inspect(ref.Archive)
		var root entry
		if err := json.Unmarshal(obs.Header, &root); err != nil {
			t.Fatal(err)
		}
		body := ref.Archive[obs.DataOffset:]
		nested := root.Files["nested"].Files
		if data, ok := nested["café.bin"].packed(body); !ok || !bytes.Equal(data, asset) {
			t.Fatal("nested asset changed")
		}
		if _, ok := nested["native.node"].packed(body); ok || !nested["native.node"].Unpacked {
			t.Fatal("unpacked entry consumed payload bytes")
		}
		if data, ok := root.Files["index.js"].packed(body); !ok || !bytes.Equal(data, main) {
			t.Fatal("entry after resized package has incorrect offset")
		}
	})
	t.Run("second-node-pass", func(t *testing.T) {
		if !ref.Stable {
			t.Fatal("second patch changed the synthetic archive")
		}
	})
}
