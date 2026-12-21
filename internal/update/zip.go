package update

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	eocdSig    = 0x06054b50
	centralSig = 0x02014b50
	localSig   = 0x04034b50
)

// ZipEntry is one central-directory entry.
type ZipEntry struct {
	Name           string `json:"name"`
	Method         uint16 `json:"method"`
	CompressedSize uint32 `json:"compressedSize"`
	Size           uint32 `json:"size"`
	LocalOffset    uint32 `json:"localOffset"`
}

// EOCD is the located end-of-central-directory record.
type EOCD struct {
	EntryCount    uint16
	CentralOffset uint32
}

// FindEndOfCentralDirectory mirrors ccu-update.js findEndOfCentralDirectory.
// It returns nil when no signature is found.
func FindEndOfCentralDirectory(buffer []byte) *EOCD {
	if len(buffer) < 22 {
		return nil
	}
	min := len(buffer) - 0xffff - 22
	if min < 0 {
		min = 0
	}
	for i := len(buffer) - 22; i >= min; i-- {
		if binary.LittleEndian.Uint32(buffer[i:]) == eocdSig {
			return &EOCD{
				EntryCount:    binary.LittleEndian.Uint16(buffer[i+10:]),
				CentralOffset: binary.LittleEndian.Uint32(buffer[i+16:]),
			}
		}
	}
	return nil
}

func readU32(buffer []byte, offset int) uint32 {
	return binary.LittleEndian.Uint32(buffer[offset:])
}

func readU16(buffer []byte, offset int) uint16 {
	return binary.LittleEndian.Uint16(buffer[offset:])
}

// ReadZipEntries mirrors ccu-update.js readZipEntries.
func ReadZipEntries(buffer []byte) ([]ZipEntry, error) {
	eocd := FindEndOfCentralDirectory(buffer)
	if eocd == nil {
		return nil, errors.New("Not a ZIP archive (no end-of-central-directory record)")
	}
	if eocd.CentralOffset == 0xffffffff {
		return nil, errors.New("ZIP64 archives are not supported")
	}
	entries := make([]ZipEntry, 0, eocd.EntryCount)
	offset := int(eocd.CentralOffset)
	for i := 0; i < int(eocd.EntryCount); i++ {
		if offset < 0 || offset+46 > len(buffer) || readU32(buffer, offset) != centralSig {
			return nil, errors.New("Corrupt ZIP central directory")
		}
		flags := readU16(buffer, offset+8)
		method := readU16(buffer, offset+10)
		compressedSize := readU32(buffer, offset+20)
		size := readU32(buffer, offset+24)
		nameLen := int(readU16(buffer, offset+28))
		extraLen := int(readU16(buffer, offset+30))
		commentLen := int(readU16(buffer, offset+32))
		localOffset := readU32(buffer, offset+42)
		nameStart := offset + 46
		nameEnd := nameStart + nameLen
		if nameEnd > len(buffer) {
			nameEnd = len(buffer)
		}
		name := strings.ToValidUTF8(string(buffer[nameStart:nameEnd]), "\uFFFD")
		if flags&0x1 != 0 {
			return nil, fmt.Errorf("Encrypted ZIP entry is not supported: %s", name)
		}
		entries = append(entries, ZipEntry{
			Name:           name,
			Method:         method,
			CompressedSize: compressedSize,
			Size:           size,
			LocalOffset:    localOffset,
		})
		offset += 46 + nameLen + extraLen + commentLen
	}
	return entries, nil
}

var drivePrefix = regexp.MustCompile(`^[a-zA-Z]:`)

// SafeZipPath mirrors ccu-update.js safeZipPath.
func SafeZipPath(destDir, entryName string) (string, error) {
	name := strings.ReplaceAll(entryName, "\\", "/")
	if strings.HasPrefix(name, "/") || drivePrefix.MatchString(name) {
		return "", fmt.Errorf("Unsafe ZIP path: %s", entryName)
	}
	normalized := filepath.Clean(name)
	for _, segment := range strings.FieldsFunc(normalized, func(r rune) bool { return r == '/' || r == '\\' }) {
		if segment == ".." {
			return "", fmt.Errorf("Unsafe ZIP path: %s", entryName)
		}
	}
	resolvedDest, err := filepath.Abs(destDir)
	if err != nil {
		return "", err
	}
	var target string
	if filepath.IsAbs(normalized) {
		target = filepath.Clean(normalized)
	} else {
		target = filepath.Join(resolvedDest, normalized)
	}
	if target != resolvedDest && !strings.HasPrefix(target, resolvedDest+string(filepath.Separator)) {
		return "", fmt.Errorf("Unsafe ZIP path: %s", entryName)
	}
	return target, nil
}

// ExtractZipBuffer mirrors ccu-update.js extractZipBuffer.
func ExtractZipBuffer(buffer []byte, destDir string) (int, error) {
	entries, err := ReadZipEntries(buffer)
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(destDir, 0o777); err != nil {
		return 0, err
	}
	for _, entry := range entries {
		target, err := SafeZipPath(destDir, entry.Name)
		if err != nil {
			return 0, err
		}
		if strings.HasSuffix(entry.Name, "/") || strings.HasSuffix(entry.Name, "\\") {
			if err := os.MkdirAll(target, 0o777); err != nil {
				return 0, err
			}
			continue
		}
		localOffset := int(entry.LocalOffset)
		if localOffset < 0 || localOffset+30 > len(buffer) || readU32(buffer, localOffset) != localSig {
			return 0, fmt.Errorf("Corrupt ZIP entry: %s", entry.Name)
		}
		localNameLen := int(readU16(buffer, localOffset+26))
		localExtraLen := int(readU16(buffer, localOffset+28))
		dataStart := localOffset + 30 + localNameLen + localExtraLen
		dataEnd := dataStart + int(entry.CompressedSize)
		if dataStart < 0 || dataEnd < dataStart || dataEnd > len(buffer) {
			return 0, fmt.Errorf("Truncated ZIP entry: %s", entry.Name)
		}
		raw := buffer[dataStart:dataEnd]
		var data []byte
		switch entry.Method {
		case 0:
			data = raw
		case 8:
			reader := flate.NewReader(bytes.NewReader(raw))
			inflated, err := io.ReadAll(reader)
			closeErr := reader.Close()
			if err != nil {
				return 0, err
			}
			if closeErr != nil {
				return 0, closeErr
			}
			data = inflated
		default:
			return 0, fmt.Errorf("Unsupported ZIP compression method %d for %s", entry.Method, entry.Name)
		}
		if entry.Size != 0 && uint32(len(data)) != entry.Size {
			return 0, fmt.Errorf("Size mismatch while unpacking %s", entry.Name)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o777); err != nil {
			return 0, err
		}
		if err := os.WriteFile(target, data, 0o666); err != nil {
			return 0, err
		}
	}
	return len(entries), nil
}

// ExtractZipFile mirrors ccu-update.js extractZipFile.
func ExtractZipFile(zipPath, destDir string) (int, error) {
	data, err := os.ReadFile(zipPath)
	if err != nil {
		return 0, err
	}
	return ExtractZipBuffer(data, destDir)
}
