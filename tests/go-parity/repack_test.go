package parity

import (
	"bytes"
	"encoding/json"
	"strconv"
	"testing"
)

const chunkSize = 4 * 1024 * 1024

type repackResult struct {
	Archive       []byte `json:"archive"`
	Wrapper       []byte `json:"wrapper"`
	Digest        string `json:"digest"`
	Version       string `json:"version"`
	Rewrites      int    `json:"rewrites"`
	Stable        bool   `json:"stable"`
	BackupIntact  bool   `json:"backupIntact"`
	SidecarIntact bool   `json:"sidecarIntact"`
}

func patchedPackage() []byte {
	return []byte("{\n  \"name\": \"fixture\",\n  \"main\": \".vite/build/ccu_wrapper.js\",\n  \"version\": \"1.2.3\",\n  \"_originalMain\": \"index.js\"\n}")
}

func fixtureMarker(version string) []byte {
	return []byte("{\n  \"patchVersion\": \"" + version + "\",\n  \"payloadVersion\": \"2.0.1\",\n  \"patchedAt\": \"2026-01-02T03:04:05.000Z\",\n  \"claudeVersion\": \"1.2.3\",\n  \"tool\": \"claude-count-usage\"\n}")
}

func patternedBytes(size int) []byte {
	data := make([]byte, size)
	for i := range data {
		data[i] = byte((i*31 + (i >> 16)) & 255)
	}
	return data
}

func canonicalArchive(version string, wrapper []byte) []byte {
	pkg := patchedPackage()
	marker := fixtureMarker(version)
	asset, main := []byte{0, 128, 255}, []byte("fixture();")
	mainOffset := len(asset) + len(pkg)
	wrapperOffset := mainOffset + len(main)
	header := `{"files":{"package.json":` + replacement(pkg, len(asset)) +
		`,"nested":{"files":{"café.bin":{"size":3,"offset":"0"},"native.node":{"unpacked":true,"size":999}}},"index.js":{"size":` +
		strconv.Itoa(len(main)) + `,"offset":"` + strconv.Itoa(mainOffset) +
		`"},".vite":{"files":{"build":{"files":{"ccu_wrapper.js":` + replacement(wrapper, wrapperOffset) +
		`}}}},".ccu-marker.json":` + replacement(marker, wrapperOffset+len(wrapper)) + `}}`
	return archive(header, bytes.Join([][]byte{asset, pkg, main, wrapper, marker}, nil))
}

func edgeArchive(version string, wrapper []byte, size int) []byte {
	pkg := patchedPackage()
	marker := fixtureMarker(version)
	asset, main := []byte{0, 128, 255}, []byte("fixture();")
	binary := patternedBytes(size)
	keepOffset := len(asset) + len(pkg)
	mainOffset := keepOffset + size
	wrapperOffset := mainOffset + len(main)
	markerOffset := wrapperOffset + len(wrapper)
	header := `{"files":{"package.json":` + replacement(pkg, len(asset)) +
		`,"nested":{"files":{"café.bin":{"size":3,"offset":"0"},"native.node":{"unpacked":true,"size":999},"keep.bin":{"size":` +
		strconv.Itoa(size) + `,"offset":"` + strconv.Itoa(keepOffset) + `","executable":true}}},"index.js":{"size":` +
		strconv.Itoa(len(main)) + `,"offset":"` + strconv.Itoa(mainOffset) +
		`"},".vite":{"files":{"build":{"files":{"ccu_wrapper.js":` + replacement(wrapper, wrapperOffset) +
		`}}}},".ccu-marker.json":` + replacement(marker, markerOffset) + `}}`
	return archive(header, bytes.Join([][]byte{asset, pkg, binary, main, wrapper, marker}, nil))
}

func assertArchiveBytes(t *testing.T, got, want []byte) {
	t.Helper()
	if bytes.Equal(got, want) {
		return
	}
	i := 0
	for i < len(got) && i < len(want) && got[i] == want[i] {
		i++
	}
	t.Fatalf("archive differs at byte %d (got length %d, want length %d)", i, len(got), len(want))
}

func assertCanonicalLayout(t *testing.T, raw []byte, version string, wrapper []byte) {
	t.Helper()
	obs := inspect(raw)
	if !obs.Accepted {
		t.Fatal("archive header was rejected")
	}
	var root entry
	if err := json.Unmarshal(obs.Header, &root); err != nil {
		t.Fatal(err)
	}
	body := raw[obs.DataOffset:]
	asset, main := []byte{0, 128, 255}, []byte("fixture();")
	pkg, marker := patchedPackage(), fixtureMarker(version)
	mainOffset := len(asset) + len(pkg)
	wrapperOffset := mainOffset + len(main)
	markerOffset := wrapperOffset + len(wrapper)
	check := func(name string, node entry, offset int, want []byte) {
		t.Helper()
		if node.Offset != strconv.Itoa(offset) || node.Size != len(want) {
			t.Fatalf("%s offset/size = %s/%d, want %d/%d", name, node.Offset, node.Size, offset, len(want))
		}
		data, ok := node.packed(body)
		if !ok || !bytes.Equal(data, want) {
			t.Fatalf("%s body mismatch", name)
		}
	}
	nested := root.Files["nested"].Files
	check("package.json", root.Files["package.json"], len(asset), pkg)
	check("café.bin", nested["café.bin"], 0, asset)
	if !nested["native.node"].Unpacked {
		t.Fatal("unpacked entry flag lost")
	}
	if _, ok := nested["native.node"].packed(body); ok {
		t.Fatal("unpacked entry consumed payload bytes")
	}
	check("index.js", root.Files["index.js"], mainOffset, main)
	check("ccu_wrapper.js", root.Files[".vite"].Files["build"].Files["ccu_wrapper.js"], wrapperOffset, wrapper)
	check(".ccu-marker.json", root.Files[".ccu-marker.json"], markerOffset, marker)
}

func TestRepackEntryLayouts(t *testing.T) {
	asset, main := []byte{0, 128, 255}, []byte("fixture();")
	cases := []struct {
		name string
		size int
	}{
		{"empty-file", 0},
		{"below-chunk", chunkSize - 1},
		{"exact-chunk", chunkSize},
		{"above-chunk", chunkSize + 1},
		{"two-chunks", chunkSize * 2},
		{"third-chunk", chunkSize*2 + 37},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			var ref repackResult
			nodeReference(t, "repack", c.name, &ref)
			if len(ref.Wrapper) == 0 || ref.Version == "" {
				t.Fatal("incomplete repack reference")
			}
			if ref.Rewrites != 0 || !ref.Stable || !ref.BackupIntact || !ref.SidecarIntact {
				t.Fatalf("rewrites=%d stable=%v backupIntact=%v sidecarIntact=%v",
					ref.Rewrites, ref.Stable, ref.BackupIntact, ref.SidecarIntact)
			}
			want := edgeArchive(ref.Version, ref.Wrapper, c.size)
			assertArchiveBytes(t, ref.Archive, want)
			obs := inspect(ref.Archive)
			if !obs.Accepted || obs.Digest != ref.Digest || obs.Digest != inspect(want).Digest {
				t.Fatalf("expected=%s Node=%s observed=%s", inspect(want).Digest, ref.Digest, obs.Digest)
			}
			var root entry
			if err := json.Unmarshal(obs.Header, &root); err != nil {
				t.Fatal(err)
			}
			body := ref.Archive[obs.DataOffset:]
			nested := root.Files["nested"].Files
			keep := nested["keep.bin"]
			keepOffset := len(asset) + len(patchedPackage())
			if !keep.Executable || keep.Size != c.size || keep.Offset != strconv.Itoa(keepOffset) {
				t.Fatalf("keep.bin executable=%v size=%d offset=%s, want true/%d/%d",
					keep.Executable, keep.Size, keep.Offset, c.size, keepOffset)
			}
			data, ok := keep.packed(body)
			if !ok || len(data) != c.size {
				t.Fatalf("keep.bin packed length %d, want %d", len(data), c.size)
			}
			binary := patternedBytes(c.size)
			if !bytes.Equal(data, binary) {
				t.Fatal("keep.bin patterned payload changed")
			}
			for _, boundary := range []int{chunkSize, chunkSize * 2} {
				for delta := -2; delta <= 2; delta++ {
					i := boundary + delta
					if i < 0 || i >= len(data) {
						continue
					}
					wantByte := byte((i*31 + (i >> 16)) & 255)
					if data[i] != wantByte {
						t.Fatalf("keep.bin byte %d = %d, want %d at boundary %d", i, data[i], wantByte, boundary)
					}
				}
			}
			index := root.Files["index.js"]
			indexOffset, err := strconv.Atoi(index.Offset)
			if err != nil || indexOffset != keepOffset+c.size || index.Size != len(main) {
				t.Fatalf("index.js offset/size = %s/%d, want %d/%d",
					index.Offset, index.Size, keepOffset+c.size, len(main))
			}
			if got, ok := index.packed(body); !ok || !bytes.Equal(got, main) {
				t.Fatal("entry following keep.bin changed")
			}
		})
	}
}

func TestRepackExistingArchive(t *testing.T) {
	var base repackResult
	nodeReference(t, "repack", nil, &base)
	if len(base.Wrapper) == 0 || base.Version == "" {
		t.Fatal("incomplete baseline repack reference")
	}
	latest := base.Wrapper
	assertArchiveBytes(t, base.Archive, canonicalArchive(base.Version, latest))
	line := []byte("  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),\n")
	if bytes.Count(latest, line) != 1 {
		t.Fatal("latest bootstrap must contain one runtime.old fallback line")
	}
	earlier := bytes.Replace(latest, line, nil, 1)
	cases := []struct {
		name     string
		rewrites int
		wrapper  []byte
	}{
		{"payload-only", 0, latest},
		{"earlier-bootstrap", 0, earlier},
		{"legacy-main", 1, latest},
		{"changed-wrapper", 1, latest},
		{"stale-marker", 1, latest},
		{"invalid-marker", 1, latest},
		{"missing-marker", 1, latest},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			var ref repackResult
			nodeReference(t, "repack", c.name, &ref)
			if ref.Version == "" {
				t.Fatal("incomplete repack reference")
			}
			if ref.Rewrites != c.rewrites || !ref.Stable || !ref.BackupIntact || !ref.SidecarIntact {
				t.Fatalf("rewrites=%d stable=%v backupIntact=%v sidecarIntact=%v",
					ref.Rewrites, ref.Stable, ref.BackupIntact, ref.SidecarIntact)
			}
			if !bytes.Equal(ref.Wrapper, c.wrapper) {
				t.Fatal("final wrapper bytes differ from expected bootstrap")
			}
			want := canonicalArchive(ref.Version, c.wrapper)
			assertArchiveBytes(t, ref.Archive, want)
			obs := inspect(ref.Archive)
			if !obs.Accepted || obs.Digest != ref.Digest || obs.Digest != inspect(want).Digest {
				t.Fatalf("expected=%s Node=%s observed=%s", inspect(want).Digest, ref.Digest, obs.Digest)
			}
			assertCanonicalLayout(t, ref.Archive, ref.Version, c.wrapper)
		})
	}
}
