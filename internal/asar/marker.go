package asar

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// CheckResult is the checkPatch state machine result.
type CheckResult struct {
	State   string
	Details string
	Marker  *Value
}

// MarkerPayload builds the marker object with Node's field order.
func BuildMarkerPayload(patchVersion, payloadVersion, claudeVersion, patchedAt string) *Value {
	if patchVersion == "" {
		patchVersion = PatchVersion
	}
	if patchedAt == "" {
		patchedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	}
	obj := NewObject()
	obj.Set("patchVersion", NewString(patchVersion))
	obj.Set("payloadVersion", NewString(payloadVersion))
	obj.Set("patchedAt", NewString(patchedAt))
	obj.Set("claudeVersion", NewString(claudeVersion))
	obj.Set("tool", NewString(ToolName))
	return obj
}

// ReadExpectedPayloadVersion reads manifest_electron.json, manifest.json or
// package.json from baseDir and returns the trimmed version string.
func ReadExpectedPayloadVersion(baseDir string) string {
	for _, name := range []string{"manifest_electron.json", "manifest.json", "package.json"} {
		data, err := os.ReadFile(filepath.Join(baseDir, name))
		if err != nil {
			continue
		}
		root, err := ParseJSON(data)
		if err != nil || root == nil || root.Kind != Object {
			continue
		}
		ver, ok := root.Get("version")
		if ok && ver != nil && ver.Kind == String && strings.TrimSpace(ver.Str) != "" {
			return strings.TrimSpace(ver.Str)
		}
	}
	return ""
}

// CheckPatch inspects only the ASAR header and marker bytes.
func CheckPatch(asarPath, expectedPatchVersion string) CheckResult {
	if expectedPatchVersion == "" {
		expectedPatchVersion = PatchVersion
	}
	if asarPath == "" {
		return CheckResult{State: "error", Details: "No asarPath provided"}
	}
	if _, err := os.Stat(asarPath); err != nil {
		if os.IsNotExist(err) {
			return CheckResult{State: "missing", Details: "Archive not found: " + asarPath}
		}
	}
	info, err := ReadHeaderMinimal(asarPath)
	if err != nil {
		return CheckResult{State: "error", Details: fmt.Sprintf("Unreadable or corrupt ASAR: %s", err)}
	}
	markerNode := info.Header.Node(MarkerFilename)
	if markerNode == nil || markerNode.Kind != Object {
		return CheckResult{State: "unpatched", Details: fmt.Sprintf("Marker %s not found in ASAR header", MarkerFilename)}
	}
	if unpacked, ok := markerNode.Get("unpacked"); ok && unpacked != nil && unpacked.Kind == Bool && unpacked.B {
		return CheckResult{State: "error", Details: fmt.Sprintf("Marker %s is marked unpacked", MarkerFilename)}
	}
	size, offset, ok := NodeSizeOffset(markerNode)
	if !ok || size <= 0 || size > MaxMarkerBytes {
		return CheckResult{State: "error", Details: fmt.Sprintf("Marker %s has invalid offset or size", MarkerFilename)}
	}
	start := info.DataOffset + offset
	if start+size > info.FileSize {
		return CheckResult{State: "error", Details: fmt.Sprintf("Marker %s extends past end of ASAR", MarkerFilename)}
	}
	f, err := os.Open(asarPath)
	if err != nil {
		return CheckResult{State: "error", Details: fmt.Sprintf("Failed to read marker: %s", err)}
	}
	defer f.Close()
	markerBuf := make([]byte, size)
	if _, err := readFullAt(f, markerBuf, start); err != nil {
		return CheckResult{State: "error", Details: fmt.Sprintf("Failed to read marker: %s", err)}
	}
	marker, err := ParseJSON(markerBuf)
	if err != nil {
		return CheckResult{State: "error", Details: fmt.Sprintf("Marker %s contains invalid JSON: %s", MarkerFilename, err)}
	}
	if marker == nil || marker.Kind != Object {
		return CheckResult{State: "error", Details: fmt.Sprintf("Marker %s is not a JSON object", MarkerFilename)}
	}
	patchVer, ok := marker.Get("patchVersion")
	if !ok || patchVer == nil || patchVer.Kind != String || patchVer.Str == "" {
		return CheckResult{
			State:   "stale",
			Details: fmt.Sprintf("Legacy marker missing patchVersion (expected %s)", expectedPatchVersion),
			Marker:  marker,
		}
	}
	if expectedPatchVersion != "" && patchVer.Str != expectedPatchVersion {
		return CheckResult{
			State:   "stale",
			Details: fmt.Sprintf("Installed patchVersion %s differs from expected %s", patchVer.Str, expectedPatchVersion),
			Marker:  marker,
		}
	}
	return CheckResult{
		State:   "patched",
		Details: fmt.Sprintf("Marker matches patchVersion %s", patchVer.Str),
		Marker:  marker,
	}
}
