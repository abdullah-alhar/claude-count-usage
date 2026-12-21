package integrity

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"unicode/utf16"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
)

// Sentinel is the 32-byte marker embedded in Claude's signed Electron framework.
var Sentinel = []byte("AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A")

// ComputeIntegrity returns Node's exact ordered integrity record.
func ComputeIntegrity(buf []byte) *asar.Value {
	hash := sha256.Sum256(buf)
	hexHash := hex.EncodeToString(hash[:])
	obj := asar.NewObject()
	obj.Set("algorithm", asar.NewString("SHA256"))
	obj.Set("hash", asar.NewString(hexHash))
	obj.Set("blockSize", asar.NewNumber(4194304))
	obj.Set("blocks", asar.NewArray(asar.NewString(hexHash)))
	return obj
}

// ComputeIntegrityHex returns just the SHA-256 hex string used by integrity.
func ComputeIntegrityHex(buf []byte) string {
	hash := sha256.Sum256(buf)
	return hex.EncodeToString(hash[:])
}

// TableDigest computes SHA-256 over UTF-16-sorted keys of an ElectronAsarIntegrity
// table, with optional per-key hash overrides. It returns nil,false for null or
// an empty table, matching integrityTableDigestFromTable.
func TableDigest(table *asar.Value, overrides *asar.Value) ([]byte, bool) {
	if table == nil || table.Kind != asar.Object || len(table.Obj) == 0 {
		return nil, false
	}
	keys := make([]string, 0, len(table.Obj))
	byKey := make(map[string]*asar.Value, len(table.Obj))
	for _, f := range table.Obj {
		keys = append(keys, f.Key)
		if _, exists := byKey[f.Key]; !exists {
			byKey[f.Key] = f.Value
		} else {
			byKey[f.Key] = f.Value
		}
	}
	slices.SortFunc(keys, func(a, b string) int {
		return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
	})
	h := sha256.New()
	for _, key := range keys {
		entry := byKey[key]
		hash := jsFieldString(entry, "hash")
		algorithm := jsFieldString(entry, "algorithm")
		if overrides != nil && overrides.Kind == asar.Object {
			if ov, ok := overrides.Get(key); ok && ov != nil {
				// JS truthiness for override values: non-empty string or nonzero
				// number / true is truthy; null, false, 0, "" are falsy.
				if truthy(ov) {
					hash = jsValueString(ov)
				}
			}
		}
		h.Write([]byte(key + algorithm + hash))
	}
	return h.Sum(nil), true
}

func jsFieldString(v *asar.Value, key string) string {
	if v == nil || v.Kind != asar.Object {
		return "undefined"
	}
	field, ok := v.Get(key)
	if !ok || field == nil {
		return "undefined"
	}
	return jsValueString(field)
}

func jsValueString(v *asar.Value) string {
	if v == nil {
		return "undefined"
	}
	switch v.Kind {
	case asar.String:
		return v.Str
	case asar.Number:
		return asar.StringifyJSON(v)
	case asar.Bool:
		if v.B {
			return "true"
		}
		return "false"
	case asar.Null:
		return "null"
	default:
		return asar.StringifyJSON(v)
	}
}

func truthy(v *asar.Value) bool {
	if v == nil {
		return false
	}
	switch v.Kind {
	case asar.Null:
		return false
	case asar.Bool:
		return v.B
	case asar.Number:
		return v.Num != 0
	case asar.String:
		return v.Str != ""
	default:
		return true
	}
}

// TableDigestFromJSON parses JSON table/overrides and computes the digest hex.
func TableDigestFromJSON(tableJSON, overridesJSON []byte) (string, error) {
	var table, overrides *asar.Value
	var err error
	if len(tableJSON) > 0 && string(tableJSON) != "null" {
		table, err = asar.ParseJSON(tableJSON)
		if err != nil {
			return "", err
		}
	}
	if len(overridesJSON) > 0 && string(overridesJSON) != "null" {
		overrides, err = asar.ParseJSON(overridesJSON)
		if err != nil {
			return "", err
		}
	}
	digest, ok := TableDigest(table, overrides)
	if !ok {
		return "", nil
	}
	return hex.EncodeToString(digest), nil
}

// FingerprintOptions controls ApplyEmbeddedIntegrityFingerprint.
type FingerprintOptions struct {
	Digest         []byte
	OldHash        string
	NewHeaderHash  string
	OldTableDigest []byte
}

// FingerprintResult mirrors applyEmbeddedIntegrityFingerprint.
type FingerprintResult struct {
	Binary   []byte
	Replaced bool
	Mode     string
}

// ReplaceIntegrityDigest overwrites the 32-byte digest after the sentinel. If the
// sentinel is absent the binary is returned unchanged. It errors when the
// sentinel's format bytes are not 1,1.
func ReplaceIntegrityDigest(binary, digest []byte) ([]byte, error) {
	slot := bytes.Index(binary, Sentinel)
	if slot < 0 {
		return binary, nil
	}
	if slot+33 >= len(binary) || binary[slot+32] != 1 || binary[slot+33] != 1 {
		return binary, errors.New("Unrecognized asar integrity fingerprint format in the Electron framework.")
	}
	if len(digest) != 32 {
		return binary, fmt.Errorf("Invalid integrity digest length %d", len(digest))
	}
	copy(binary[slot+34:slot+66], digest)
	return binary, nil
}

// ApplyEmbeddedIntegrityFingerprint rewrites a sentinel slot or legacy embedded
// 64-character header hash / raw 32-byte table digest in place.
func ApplyEmbeddedIntegrityFingerprint(binary []byte, opts FingerprintOptions) (FingerprintResult, error) {
	slot := bytes.Index(binary, Sentinel)
	if slot >= 0 {
		if slot+33 >= len(binary) || binary[slot+32] != 1 || binary[slot+33] != 1 {
			return FingerprintResult{}, errors.New("Unrecognized asar integrity fingerprint format in the Electron framework.")
		}
		if len(opts.Digest) > 0 && !bytes.Equal(binary[slot+34:slot+66], opts.Digest) {
			if len(opts.Digest) != 32 {
				return FingerprintResult{}, fmt.Errorf("Invalid integrity digest length %d", len(opts.Digest))
			}
			copy(binary[slot+34:slot+66], opts.Digest)
		}
		return FingerprintResult{Binary: binary, Replaced: true, Mode: "sentinel"}, nil
	}

	replaced := false
	if opts.OldHash != "" && opts.NewHeaderHash != "" && opts.OldHash != opts.NewHeaderHash {
		oldBuf := []byte(opts.OldHash)
		newBuf := []byte(opts.NewHeaderHash)
		if len(oldBuf) == len(newBuf) {
			pos := 0
			for {
				idx := bytes.Index(binary[pos:], oldBuf)
				if idx < 0 {
					break
				}
				at := pos + idx
				copy(binary[at:at+len(newBuf)], newBuf)
				replaced = true
				pos = at + len(oldBuf)
			}
		}
	}
	if len(opts.OldTableDigest) > 0 && len(opts.Digest) > 0 {
		pos := 0
		for {
			idx := bytes.Index(binary[pos:], opts.OldTableDigest)
			if idx < 0 {
				break
			}
			at := pos + idx
			copy(binary[at:at+len(opts.Digest)], opts.Digest)
			replaced = true
			pos = at + len(opts.OldTableDigest)
		}
	}
	mode := "none"
	if replaced {
		mode = "embedded"
	}
	return FingerprintResult{Binary: binary, Replaced: replaced, Mode: mode}, nil
}
