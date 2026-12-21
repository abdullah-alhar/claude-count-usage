package asar

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

const (
	MaxASARHeaderBytes = 64 * 1024 * 1024
	MaxMarkerBytes     = 64 * 1024
	MarkerFilename     = ".ccu-marker.json"
	ToolName           = "claude-count-usage"
	PatchVersion       = "1"
	MarkerComment      = "// __CLAUDE_COUNT_USAGE_WRAPPER__"
)

// Header is a parsed ASAR index backed by an ordered JSON object. Root is the
// top-level archive index containing a "files" object.
type Header struct {
	Root  *Value
	Files *Value
}

// HeaderInfo describes a bounded ASAR header read.
type HeaderInfo struct {
	Header        *Header
	HeaderBuf     []byte
	Root          *Value
	DataOffset    int64
	JSONLen       int
	PayloadSize   int64
	HeaderPayload uint32
	FileSize      int64
}

// OpenError values are returned for malformed bounded headers.
var (
	ErrShortPrefix = errors.New("Archive is smaller than ASAR header prefix")
	ErrInvalidJSON = errors.New("Invalid ASAR header JSON")
)

// SplitPath mirrors Node's relPath.split(/[/\\]/), including empty segments.
func SplitPath(relPath string) []string {
	var parts []string
	start := 0
	for i := 0; i < len(relPath); i++ {
		if relPath[i] == '/' || relPath[i] == '\\' {
			parts = append(parts, relPath[start:i])
			start = i + 1
		}
	}
	parts = append(parts, relPath[start:])
	return parts
}

func headerFromRoot(root *Value) (*Header, error) {
	if root == nil || root.Kind != Object {
		return nil, errors.New("ASAR header JSON is missing files index")
	}
	files, ok := root.Get("files")
	if !ok || files == nil || files.Kind != Object {
		return nil, errors.New("ASAR header JSON is missing files index")
	}
	return &Header{Root: root, Files: files}, nil
}

// Node resolves a relative path in the header. It returns nil when any segment
// is absent or the current node has no files index.
func (h *Header) Node(relPath string) *Value {
	if h == nil {
		return nil
	}
	parts := SplitPath(relPath)
	curr := h.Root
	for _, p := range parts {
		if curr == nil || curr.Kind != Object {
			return nil
		}
		files, ok := curr.Get("files")
		if !ok || files == nil || files.Kind != Object {
			return nil
		}
		next, ok := files.Get(p)
		if !ok || next == nil {
			return nil
		}
		curr = next
	}
	return curr
}

// SetNode sets relPath to fileInfo, creating intermediate {files:{}} objects
// like the Node installer's setNode helper.
func (h *Header) SetNode(relPath string, fileInfo *Value) {
	if h == nil || h.Root == nil {
		return
	}
	parts := SplitPath(relPath)
	if len(parts) == 0 {
		return
	}
	curr := h.Root
	for i := 0; i < len(parts)-1; i++ {
		files, ok := curr.Get("files")
		if !ok || files == nil || files.Kind != Object {
			files = NewObject()
			curr.Set("files", files)
		}
		next, ok := files.Get(parts[i])
		if !ok || next == nil || next.Kind != Object {
			next = NewObject()
			next.Set("files", NewObject())
			files.Set(parts[i], next)
		} else if !next.Has("files") {
			next.Set("files", NewObject())
		}
		curr = next
	}
	files, ok := curr.Get("files")
	if !ok || files == nil || files.Kind != Object {
		files = NewObject()
		curr.Set("files", files)
	}
	files.Set(parts[len(parts)-1], fileInfo)
}

// ReadHeaderMinimal validates and reads only the bounded ASAR header from disk.
func ReadHeaderMinimal(asarPath string) (*HeaderInfo, error) {
	f, err := os.Open(asarPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return nil, err
	}
	fileSize := stat.Size()
	if fileSize < 16 {
		return nil, ErrShortPrefix
	}
	prefix := make([]byte, 16)
	if _, err := readFullAt(f, prefix, 0); err != nil {
		return nil, err
	}
	sizeType := binary.LittleEndian.Uint32(prefix[0:4])
	payloadSize := binary.LittleEndian.Uint32(prefix[4:8])
	headerPayloadSize := binary.LittleEndian.Uint32(prefix[8:12])
	jsonLen := binary.LittleEndian.Uint32(prefix[12:16])
	if sizeType != 4 {
		return nil, fmt.Errorf("Invalid ASAR pickle size field (%d)", sizeType)
	}
	if payloadSize < 8 || headerPayloadSize < 4 || jsonLen == 0 || jsonLen > MaxASARHeaderBytes {
		return nil, errors.New("Invalid ASAR header sizes")
	}
	if 16+int64(jsonLen) > fileSize || 8+int64(payloadSize) > fileSize {
		return nil, errors.New("ASAR header exceeds file size")
	}
	headerBuf := make([]byte, jsonLen)
	if _, err := readFullAt(f, headerBuf, 16); err != nil {
		return nil, err
	}
	root, err := ParseJSON(headerBuf)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidJSON, err)
	}
	header, err := headerFromRoot(root)
	if err != nil {
		return nil, err
	}
	return &HeaderInfo{
		Header:        header,
		HeaderBuf:     headerBuf,
		Root:          root,
		DataOffset:    8 + int64(payloadSize),
		JSONLen:       int(jsonLen),
		PayloadSize:   int64(payloadSize),
		HeaderPayload: headerPayloadSize,
		FileSize:      fileSize,
	}, nil
}

func readFullAt(r io.ReaderAt, buf []byte, off int64) (int, error) {
	total := 0
	for total < len(buf) {
		n, err := r.ReadAt(buf[total:], off+int64(total))
		if n > 0 {
			total += n
		}
		if err != nil {
			if err == io.EOF && total == len(buf) {
				return total, nil
			}
			if total != len(buf) {
				return total, fmt.Errorf("Short read: expected %d bytes, got %d", len(buf), total)
			}
			return total, nil
		}
	}
	return total, nil
}

// ReadHeaderRaw mirrors desktop-injector.js readAsarHeader: it reads the prefix,
// payloadSize and header length without the bounded validation and parses JSON.
func ReadHeaderRaw(asarPath string) (*HeaderInfo, error) {
	f, err := os.Open(asarPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	prefix := make([]byte, 16)
	if _, err := readFullAt(f, prefix, 0); err != nil {
		return nil, err
	}
	payloadSize := binary.LittleEndian.Uint32(prefix[4:8])
	jsonLen := binary.LittleEndian.Uint32(prefix[12:16])
	headerBuf := make([]byte, jsonLen)
	if _, err := readFullAt(f, headerBuf, 16); err != nil {
		return nil, err
	}
	root, err := ParseJSON(headerBuf)
	if err != nil {
		return nil, err
	}
	header, err := headerFromRoot(root)
	if err != nil {
		// Node readAsarHeader allows a header without files; callers then fail
		// naturally. Keep a header backed by the parsed root in that case.
		header = &Header{Root: root}
		if root != nil && root.Kind == Object {
			if files, ok := root.Get("files"); ok && files != nil && files.Kind == Object {
				header.Files = files
			}
		}
	}
	stat, _ := f.Stat()
	var fileSize int64
	if stat != nil {
		fileSize = stat.Size()
	}
	return &HeaderInfo{
		Header:      header,
		HeaderBuf:   headerBuf,
		Root:        root,
		DataOffset:  8 + int64(payloadSize),
		JSONLen:     int(jsonLen),
		PayloadSize: int64(payloadSize),
		FileSize:    fileSize,
	}, nil
}

// HeaderHash returns the SHA-256 of the raw header JSON bytes exactly as stored.
func HeaderHash(asarPath string) (string, error) {
	f, err := os.Open(asarPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	prefix := make([]byte, 16)
	if _, err := readFullAt(f, prefix, 0); err != nil {
		return "", err
	}
	jsonLen := binary.LittleEndian.Uint32(prefix[12:16])
	headerBuf := make([]byte, jsonLen)
	if _, err := readFullAt(f, headerBuf, 16); err != nil {
		return "", err
	}
	digest := sha256.Sum256(headerBuf)
	return hex.EncodeToString(digest[:]), nil
}

// NodeSizeOffset extracts numeric size and integer offset from a file node.
func NodeSizeOffset(node *Value) (int64, int64, bool) {
	if node == nil || node.Kind != Object {
		return 0, 0, false
	}
	sizeVal, ok := node.Get("size")
	if !ok {
		return 0, 0, false
	}
	size, ok := numberValue(sizeVal)
	if !ok || size < 0 {
		return 0, 0, false
	}
	offVal, ok := node.Get("offset")
	if !ok {
		return 0, 0, false
	}
	offset, ok := parseInt10(offVal)
	if !ok || offset < 0 {
		return 0, 0, false
	}
	return size, offset, true
}

func numberValue(v *Value) (int64, bool) {
	if v == nil {
		return 0, false
	}
	switch v.Kind {
	case Number:
		return int64(v.Num), true
	case String:
		return parseInt10(v)
	}
	return 0, false
}

func parseInt10(v *Value) (int64, bool) {
	if v == nil {
		return 0, false
	}
	var s string
	switch v.Kind {
	case String:
		s = v.Str
	case Number:
		return int64(v.Num), true
	default:
		return 0, false
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return n, true
	}
	// JavaScript Number.parseInt stops at the first non-digit.
	neg := false
	i := 0
	if i < len(s) && (s[i] == '-' || s[i] == '+') {
		neg = s[i] == '-'
		i++
	}
	start := i
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i == start {
		return 0, false
	}
	n, err := strconv.ParseInt(s[:i], 10, 64)
	if err != nil {
		return 0, false
	}
	if neg && n > 0 {
		n = -n
	}
	return n, true
}

// ReadFile reads a packed file's bytes from the ASAR body. Unpacked entries
// return nil, matching readFileFromAsar.
func ReadFile(asarPath string, dataOffset int64, node *Value) ([]byte, error) {
	if node == nil || node.Kind != Object {
		return nil, nil
	}
	if unpacked, _ := node.Get("unpacked"); unpacked != nil && unpacked.Kind == Bool && unpacked.B {
		return nil, nil
	}
	size, offset, ok := NodeSizeOffset(node)
	if !ok {
		return nil, errors.New("Invalid ASAR file node")
	}
	if size == 0 {
		return []byte{}, nil
	}
	buf := make([]byte, size)
	f, err := os.Open(asarPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	n, err := f.ReadAt(buf, dataOffset+offset)
	if err != nil && !(err == io.EOF && int64(n) == size) {
		// Node readSync returns the partial read count; caller decides.
		if n == 0 {
			return buf, nil
		}
	}
	return buf, nil
}

// Loaded is the result of tryLoadAsar.
type Loaded struct {
	Header     *Header
	HeaderInfo *HeaderInfo
	DataOffset int64
	PkgNode    *Value
	PkgBuf     []byte
	Pkg        *Value
}

// TryLoad reads and validates package.json from an ASAR archive. It returns nil
// when the archive is missing, malformed, or lacks a valid package.json name.
func TryLoad(asarPath string) *Loaded {
	if _, err := os.Stat(asarPath); err != nil {
		return nil
	}
	info, err := ReadHeaderRaw(asarPath)
	if err != nil {
		return nil
	}
	pkgNode := info.Header.Node("package.json")
	if pkgNode == nil {
		return nil
	}
	pkgBuf, err := ReadFile(asarPath, info.DataOffset, pkgNode)
	if err != nil || pkgBuf == nil {
		return nil
	}
	pkg, err := ParseJSON(pkgBuf)
	if err != nil || pkg == nil || pkg.Kind != Object {
		return nil
	}
	name, ok := pkg.Get("name")
	if !ok || name == nil || name.Kind != String || name.Str == "" {
		return nil
	}
	return &Loaded{
		Header:     info.Header,
		HeaderInfo: info,
		DataOffset: info.DataOffset,
		PkgNode:    pkgNode,
		PkgBuf:     pkgBuf,
		Pkg:        pkg,
	}
}
