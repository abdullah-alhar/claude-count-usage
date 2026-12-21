package patch

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/integrity"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
)

const (
	WrapperRelPath = ".vite/build/ccu_wrapper.js"
	MarkerFilename = asar.MarkerFilename
	MarkerComment  = asar.MarkerComment
	PatchVersion   = asar.PatchVersion
	ChunkSize      = 4 * 1024 * 1024
)

// ClaudeRunningError mirrors the Node error with exitCode 75.
type ClaudeRunningError struct {
	Message string
}

func (e *ClaudeRunningError) Error() string {
	if e.Message == "" {
		return "Claude Desktop is running; aborting heal without making changes."
	}
	return e.Message
}

func (e *ClaudeRunningError) ExitCode() int { return 75 }

// Options controls PatchAsar and related operations.
type Options struct {
	RuntimeDir      string
	PatchVersion    string
	HealMode        bool
	SourceDir       string
	Platform        string
	Home            string
	Env             func(string) string
	BeforeRewrite   func()
	Log             func(string)
	Now             func() time.Time
	IsClaudeRunning func() bool
	// Replace is injectable for tests (non-darwin path).
	Replace func(tempPath, targetPath string) error
}

func (o Options) log(msg string) {
	if o.Log != nil {
		o.Log(msg)
	} else {
		fmt.Println(msg)
	}
}

func (o Options) now() time.Time {
	if o.Now != nil {
		return o.Now()
	}
	return time.Now()
}

func (o Options) platform() string {
	if o.Platform != "" {
		return o.Platform
	}
	return locate.DefaultPlatform()
}

// GenerateWrapperSource mirrors desktop-injector.js generateWrapperSource.
func GenerateWrapperSource(relativeMainPath string) string {
	return `'use strict';
` + MarkerComment + `
require('events').EventEmitter.defaultMaxListeners = 100;
const path = require('path');
const fs = require('fs');
const os = require('os');

function ccuRoot() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'ClaudeCountUsage');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ClaudeCountUsage');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ClaudeCountUsage');
}

const candidates = [
  path.join(ccuRoot(), 'runtime', 'wrapper-runtime.js'),
  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),
  path.join(process.resourcesPath || '', 'injected-extension', 'wrapper-runtime.js')
];
let loaded = false;
for (const file of candidates) {
  if (loaded) break;
  try {
    if (fs.existsSync(file)) { require(file); loaded = true; }
  } catch (err) {
    console.error('[CCU] Runtime failed to load from', file, err);
  }
}
if (!loaded) console.error('[CCU] Tracker runtime not found; Claude will start without usage tracking.');

require(` + jsQuote(relativeMainPath) + `);
`
}

func jsQuote(s string) string {
	return asar.StringifyJSON(asar.NewString(s))
}

// PosixRelative mirrors path.posix.relative(from, to).
func PosixRelative(from, to string) string {
	fr := splitPosixNorm(from)
	tr := splitPosixNorm(to)
	fromAbs := strings.HasPrefix(from, "/")
	toAbs := strings.HasPrefix(to, "/")
	if fromAbs != toAbs {
		return to
	}
	i := 0
	for i < len(fr) && i < len(tr) && fr[i] == tr[i] {
		i++
	}
	var out []string
	for j := i; j < len(fr); j++ {
		out = append(out, "..")
	}
	out = append(out, tr[i:]...)
	if len(out) == 0 {
		return ""
	}
	return strings.Join(out, "/")
}

func splitPosixNorm(p string) []string {
	var out []string
	for _, seg := range strings.Split(p, "/") {
		switch seg {
		case "", ".":
		case "..":
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
		default:
			out = append(out, seg)
		}
	}
	return out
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

func valueToString(v *asar.Value) string {
	if v == nil {
		return ""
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

func nodeInt(v *asar.Value) int64 {
	if v == nil {
		return 0
	}
	switch v.Kind {
	case asar.Number:
		return int64(v.Num)
	case asar.String:
		s := strings.TrimSpace(v.Str)
		neg := false
		i := 0
		if i < len(s) && (s[i] == '+' || s[i] == '-') {
			neg = s[i] == '-'
			i++
		}
		start := i
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
		if i == start {
			return 0
		}
		n, err := strconv.ParseInt(s[:i], 10, 64)
		if err != nil {
			return 0
		}
		if neg {
			n = -n
		}
		return n
	}
	return 0
}

func nodeInt64(v *asar.Value) int64 { return nodeInt(v) }

// TryLoad mirrors desktop-injector.js tryLoadAsar.
func TryLoad(asarPath string) *asar.Loaded {
	if _, err := os.Stat(asarPath); err != nil {
		return nil
	}
	info, err := asar.ReadHeaderRaw(asarPath)
	if err != nil {
		return nil
	}
	pkgNode := info.Header.Node("package.json")
	if pkgNode == nil {
		return nil
	}
	pkgBuf, err := asar.ReadFile(asarPath, info.DataOffset, pkgNode)
	if err != nil || pkgBuf == nil {
		return nil
	}
	pkg, err := asar.ParseJSON(pkgBuf)
	if err != nil || pkg == nil || pkg.Kind != asar.Object {
		return nil
	}
	name, ok := pkg.Get("name")
	if !ok || !truthy(name) {
		return nil
	}
	return &asar.Loaded{
		Header:     info.Header,
		HeaderInfo: info,
		DataOffset: info.DataOffset,
		PkgNode:    pkgNode,
		PkgBuf:     pkgBuf,
		Pkg:        pkg,
	}
}

func readFileFromAsar(asarPath string, dataOffset int64, node *asar.Value) []byte {
	if node == nil || !truthyField(node, "unpacked") {
		// proceed
	} else {
		return nil
	}
	data, err := asar.ReadFile(asarPath, dataOffset, node)
	if err != nil {
		return nil
	}
	return data
}

func truthyField(node *asar.Value, key string) bool {
	if node == nil || node.Kind != asar.Object {
		return false
	}
	v, ok := node.Get(key)
	return ok && truthy(v)
}

func computeIntegrityValue(buf []byte) *asar.Value {
	return integrity.ComputeIntegrity(buf)
}

// ReadExtensionVersion mirrors desktop-injector.js readExtensionVersion.
func ReadExtensionVersion(extensionDir string) (string, bool) {
	for _, name := range []string{"manifest.json", "manifest_electron.json"} {
		data, err := os.ReadFile(filepath.Join(extensionDir, name))
		if err != nil {
			continue
		}
		parsed, err := asar.ParseJSON(data)
		if err != nil || parsed == nil || parsed.Kind != asar.Object {
			continue
		}
		ver, ok := parsed.Get("version")
		if ok && truthy(ver) {
			return valueToString(ver), true
		}
	}
	return "", false
}

// PatchResult is the result of PatchAsar.
type PatchResult struct {
	AsarPath       string
	BackupAsar     string
	AlreadyPatched bool
}

// PatchAsar mirrors desktop-injector.js patchAsar.
func PatchAsar(asarPath, extensionDir string, options Options) (*PatchResult, error) {
	return PatchAsarWithHook(asarPath, extensionDir, nil, options)
}

// PatchAsarWithHook mirrors patchAsar(asarPath, extensionDir, beforeRewrite, options).
func PatchAsarWithHook(asarPath, extensionDir string, beforeRewrite func(), options Options) (*PatchResult, error) {
	if beforeRewrite != nil {
		options.BeforeRewrite = beforeRewrite
	}
	if _, err := os.Stat(asarPath); err != nil {
		return nil, fmt.Errorf("No app.asar at %s", asarPath)
	}
	if _, err := os.Stat(extensionDir); err != nil {
		return nil, fmt.Errorf("Extension dir not found at %s", extensionDir)
	}
	resourcesDir := filepath.Dir(asarPath)
	if options.Env == nil {
		options.Env = os.Getenv
	}
	if options.Home == "" {
		options.Home, _ = os.UserHomeDir()
	}

	// 1. Load archive, recovering from healthy backups when needed.
	info := TryLoad(asarPath)
	if info == nil {
		candidateBackups := []string{
			asarPath + ".original",
			asarPath + ".bak",
			asarPath + ".backup",
			locate.BackupPath(options.platform(), asarPath, options.RuntimeDir, options.Home, options.Env),
		}
		for _, backupFile := range candidateBackups {
			if _, err := os.Stat(backupFile); err != nil {
				continue
			}
			backupInfo := TryLoad(backupFile)
			if backupInfo == nil {
				continue
			}
			if options.BeforeRewrite != nil {
				options.BeforeRewrite()
			}
			options.log(fmt.Sprintf("Notice: Existing %s was corrupted. Automatically restored from healthy backup (%s)...", filepath.Base(asarPath), filepath.Base(backupFile)))
			if err := copyFile(backupFile, asarPath); err != nil {
				return nil, err
			}
			info = backupInfo
			break
		}
		if info == nil {
			return nil, fmt.Errorf("The Claude Desktop archive (%s) is corrupted and contains invalid JSON.\nPlease reinstall Claude Desktop from https://claude.ai/download to restore a clean copy, then run this installer again.", asarPath)
		}
	}

	header := info.Header
	dataOffset := info.DataOffset
	pkg := info.Pkg

	// Determine current and original main.
	mainVal, hasMain := pkg.Get("main")
	currentMain := "index.js"
	if hasMain && truthy(mainVal) {
		currentMain = valueToString(mainVal)
	}
	originalMain := ""
	if origVal, ok := pkg.Get("_originalMain"); ok && truthy(origVal) {
		originalMain = valueToString(origVal)
	}

	var currentMainBuf []byte
	currentMainNode := header.Node(currentMain)
	if currentMainNode != nil {
		currentMainBuf = readFileFromAsar(asarPath, dataOffset, currentMainNode)
		if currentMainBuf != nil && strings.Contains(string(currentMainBuf), MarkerComment) {
			options.log("app.asar already has the Claude Count Usage bootstrap; checking for changes...")
			if originalMain == "" {
				if header.Node(".vite/build/index.pre.js") != nil {
					originalMain = ".vite/build/index.pre.js"
				} else {
					originalMain = "index.js"
				}
			}
		}
	}
	if originalMain == "" {
		if strings.Contains(currentMain, "wrapper") && header.Node(".vite/build/index.pre.js") != nil {
			originalMain = ".vite/build/index.pre.js"
		} else {
			originalMain = currentMain
		}
	}

	relativeRequire := "./" + strings.ReplaceAll(PosixRelative(".vite/build", originalMain), "\\", "/")
	wrapperSource := GenerateWrapperSource(relativeRequire)
	wrapperBuf := []byte(wrapperSource)

	payloadVersion, ok := ReadExtensionVersion(extensionDir)
	if !ok {
		payloadVersion = asar.ReadExpectedPayloadVersion(options.SourceDir)
	}
	patchVersion := options.PatchVersion
	if patchVersion == "" {
		patchVersion = PatchVersion
	}

	existingMarkerMatches := false
	if existingMarkerNode := header.Node(MarkerFilename); existingMarkerNode != nil {
		markerBufExisting := readFileFromAsar(asarPath, dataOffset, existingMarkerNode)
		if markerBufExisting != nil {
			if parsedMarker, err := asar.ParseJSON(markerBufExisting); err == nil && parsedMarker != nil && parsedMarker.Kind == asar.Object {
				if pv, ok := parsedMarker.Get("patchVersion"); ok && pv != nil && pv.Kind == asar.String && pv.Str == patchVersion {
					existingMarkerMatches = true
				}
			}
		}
	}

	earlierBootstrap := strings.Replace(wrapperSource, "  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),\n", "", 1)
	currentSource := ""
	if currentMainBuf != nil {
		currentSource = string(currentMainBuf)
	}
	pkgMain, _ := pkg.Get("main")
	if hasMain && pkgMain != nil && pkgMain.Kind == asar.String && pkgMain.Str == WrapperRelPath &&
		currentMainBuf != nil && (currentSource == wrapperSource || currentSource == earlierBootstrap) &&
		existingMarkerMatches {
		options.log("app.asar already loads the user runtime; keeping the signed bundle intact.")
		return &PatchResult{AsarPath: asarPath, BackupAsar: "", AlreadyPatched: true}, nil
	}

	if options.BeforeRewrite != nil {
		options.BeforeRewrite()
	}

	// Update package.json.
	pkg.Set("_originalMain", asar.NewString(originalMain))
	pkg.Set("main", asar.NewString(WrapperRelPath))
	newPkgBuf := asar.MarshalIndent2(pkg)

	claudeVersion := ""
	if cv, ok := pkg.Get("version"); ok && truthy(cv) {
		claudeVersion = valueToString(cv)
	}
	patchedAt := formatISO(options.now().UTC())
	markerObj := asar.NewObject()
	markerObj.Set("patchVersion", asar.NewString(patchVersion))
	markerObj.Set("payloadVersion", asar.NewString(payloadVersion))
	markerObj.Set("patchedAt", asar.NewString(patchedAt))
	markerObj.Set("claudeVersion", asar.NewString(claudeVersion))
	markerObj.Set("tool", asar.NewString(asar.ToolName))
	markerBuf := asar.MarshalIndent2(markerObj)

	type fileEntry struct {
		rel        string
		node       *asar.Value
		origOffset int64
		size       int64
	}
	var fileEntries []fileEntry
	var collect func(node *asar.Value, prefix string)
	collect = func(node *asar.Value, prefix string) {
		files, ok := node.Get("files")
		if !ok || files == nil || files.Kind != asar.Object {
			return
		}
		for _, f := range files.Obj {
			child := f.Value
			rel := f.Key
			if prefix != "" {
				rel = prefix + "/" + f.Key
			}
			hasChildFiles := false
			if child != nil && child.Kind == asar.Object {
				if childVal, ok := child.Get("files"); ok && truthy(childVal) {
					collect(child, rel)
					hasChildFiles = true
				}
			}
			if hasChildFiles {
				continue
			}
			if truthyField(child, "unpacked") {
				continue
			}
			offVal, _ := child.Get("offset")
			sizeVal, _ := child.Get("size")
			fileEntries = append(fileEntries, fileEntry{
				rel:        rel,
				node:       child,
				origOffset: nodeInt(offVal),
				size:       nodeInt(sizeVal),
			})
		}
	}
	collect(header.Root, "")
	sort.SliceStable(fileEntries, func(i, j int) bool {
		return fileEntries[i].origOffset < fileEntries[j].origOffset
	})

	// Replacements preserve insertion order like a JS Map.
	type replacement struct {
		rel string
		buf []byte
	}
	replacements := []replacement{
		{"package.json", newPkgBuf},
		{WrapperRelPath, wrapperBuf},
		{MarkerFilename, markerBuf},
	}
	replacementsMap := map[string][]byte{
		"package.json": newPkgBuf,
		WrapperRelPath: wrapperBuf,
		MarkerFilename: markerBuf,
	}
	replaceOrder := []string{"package.json", WrapperRelPath, MarkerFilename}

	setPatchedNode := func(rel string, buf []byte) {
		node := asar.NewObject()
		node.Set("size", asar.NewNumber(float64(len(buf))))
		node.Set("offset", asar.NewString("0"))
		node.Set("integrity", computeIntegrityValue(buf))
		header.SetNode(rel, node)
	}
	setPatchedNode(WrapperRelPath, wrapperBuf)
	setPatchedNode("package.json", newPkgBuf)
	setPatchedNode(MarkerFilename, markerBuf)

	type writeItem struct {
		isBuffer  bool
		buf       []byte
		origStart int64
		size      int64
		rel       string
	}
	var currentOffset int64
	var filesToWrite []writeItem

	for _, entry := range fileEntries {
		if buf, ok := replacementsMap[entry.rel]; ok {
			node := header.Node(entry.rel)
			if node != nil && node.Kind == asar.Object {
				node.Set("offset", asar.NewString(strconv.FormatInt(currentOffset, 10)))
				node.Set("size", asar.NewNumber(float64(len(buf))))
				node.Set("integrity", computeIntegrityValue(buf))
			}
			filesToWrite = append(filesToWrite, writeItem{isBuffer: true, buf: buf, rel: entry.rel})
			currentOffset += int64(len(buf))
			delete(replacementsMap, entry.rel)
		} else {
			if entry.node != nil && entry.node.Kind == asar.Object {
				entry.node.Set("offset", asar.NewString(strconv.FormatInt(currentOffset, 10)))
			}
			filesToWrite = append(filesToWrite, writeItem{
				isBuffer:  false,
				origStart: dataOffset + entry.origOffset,
				size:      entry.size,
				rel:       entry.rel,
			})
			currentOffset += entry.size
		}
	}
	for _, rel := range replaceOrder {
		if buf, ok := replacementsMap[rel]; ok {
			node := header.Node(rel)
			if node != nil && node.Kind == asar.Object {
				node.Set("offset", asar.NewString(strconv.FormatInt(currentOffset, 10)))
				node.Set("size", asar.NewNumber(float64(len(buf))))
				node.Set("integrity", computeIntegrityValue(buf))
			}
			filesToWrite = append(filesToWrite, writeItem{isBuffer: true, buf: buf, rel: rel})
			currentOffset += int64(len(buf))
			delete(replacementsMap, rel)
		}
	}
	_ = replacements

	newHeaderJSON := asar.StringifyJSON(header.Root)
	newHeaderBuf := []byte(newHeaderJSON)
	padding := (4 - (len(newHeaderBuf) % 4)) % 4
	payloadSize := 8 + len(newHeaderBuf) + padding
	prefix := make([]byte, 16)
	putU32LE(prefix[0:], 4)
	putU32LE(prefix[4:], uint32(payloadSize))
	putU32LE(prefix[8:], uint32(payloadSize-4))
	putU32LE(prefix[12:], uint32(len(newHeaderBuf)))

	tempAsarPath := asarPath + ".tmp-" + strconv.FormatInt(options.now().UnixMilli(), 10)
	out, err := os.OpenFile(tempAsarPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o666)
	if err != nil {
		return nil, err
	}
	in, err := os.Open(asarPath)
	if err != nil {
		out.Close()
		os.Remove(tempAsarPath)
		return nil, err
	}
	writeErr := func() error {
		if _, err := out.Write(prefix); err != nil {
			return err
		}
		if _, err := out.Write(newHeaderBuf); err != nil {
			return err
		}
		if padding > 0 {
			if _, err := out.Write(make([]byte, padding)); err != nil {
				return err
			}
		}
		chunk := make([]byte, ChunkSize)
		for _, item := range filesToWrite {
			if item.isBuffer {
				if _, err := out.Write(item.buf); err != nil {
					return err
				}
			} else {
				remaining := item.size
				pos := item.origStart
				for remaining > 0 {
					toRead := remaining
					if toRead > ChunkSize {
						toRead = ChunkSize
					}
					n, rerr := in.ReadAt(chunk[:toRead], pos)
					if n > 0 {
						if _, werr := out.Write(chunk[:n]); werr != nil {
							return werr
						}
					}
					if rerr != nil && !(rerr == io.EOF && int64(n) == toRead) {
						// Node readSync returns fewer bytes; mirror by writing what was read.
						if n == 0 {
							break
						}
					}
					pos += toRead
					remaining -= toRead
				}
			}
		}
		return nil
	}()
	in.Close()
	closeErr := out.Close()
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		os.Remove(tempAsarPath)
		return nil, writeErr
	}

	// Backup original asar once.
	backupAsar := locate.BackupPath(options.platform(), asarPath, options.RuntimeDir, options.Home, options.Env)
	if _, err := os.Stat(backupAsar); err != nil {
		if err := os.MkdirAll(filepath.Dir(backupAsar), 0o755); err != nil {
			os.Remove(tempAsarPath)
			return nil, err
		}
		origCandidate := asarPath + ".original"
		if _, err := os.Stat(origCandidate); err == nil && TryLoad(origCandidate) != nil {
			options.log("Creating safety backup from clean original: " + backupAsar)
			if err := copyFile(origCandidate, backupAsar); err != nil {
				os.Remove(tempAsarPath)
				return nil, err
			}
		} else {
			options.log("Creating safety backup: " + backupAsar)
			if err := copyFile(asarPath, backupAsar); err != nil {
				os.Remove(tempAsarPath)
				return nil, err
			}
		}
	}

	// Replace the archive safely.
	replaceErr := func() error {
		if options.HealMode {
			running := false
			if options.IsClaudeRunning != nil {
				running = options.IsClaudeRunning()
			}
			if running {
				return &ClaudeRunningError{}
			}
		}
		if options.platform() == "darwin" {
			return os.Rename(tempAsarPath, asarPath)
		}
		if options.Replace != nil {
			return options.Replace(tempAsarPath, asarPath)
		}
		return SafeReplaceAsar(tempAsarPath, asarPath, options)
	}()
	if replaceErr != nil {
		if _, err := os.Stat(tempAsarPath); err == nil {
			_ = os.Remove(tempAsarPath)
		}
		return nil, replaceErr
	}
	options.log("Patched app.asar successfully.")

	// Seed copy next to asar.
	destExt := filepath.Join(resourcesDir, "injected-extension")
	if err := InstallExtensionFolder(destExt, extensionDir, options.HealMode, options.log); err != nil {
		return nil, err
	}
	return &PatchResult{AsarPath: asarPath, BackupAsar: backupAsar, AlreadyPatched: false}, nil
}

func putU32LE(b []byte, v uint32) {
	b[0] = byte(v)
	b[1] = byte(v >> 8)
	b[2] = byte(v >> 16)
	b[3] = byte(v >> 24)
}

func formatISO(t time.Time) string {
	return t.Format("2006-01-02T15:04:05.000Z")
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func sleepMS(ms int) {
	time.Sleep(time.Duration(ms) * time.Millisecond)
}

// SafeReplaceAsar mirrors desktop-injector.js safeReplaceAsar.
func SafeReplaceAsar(tempAsarPath, asarPath string, options Options) error {
	checkRunning := options.IsClaudeRunning
	if options.HealMode {
		if checkRunning != nil && checkRunning() {
			return &ClaudeRunningError{}
		}
	}
	attempts := 0
	maxAttempts := 6
	for {
		err := func() error {
			if options.HealMode && checkRunning != nil && checkRunning() {
				return &ClaudeRunningError{}
			}
			if options.platform() == "win32" {
				if _, statErr := os.Stat(asarPath); statErr == nil {
					oldTemp := asarPath + ".old-" + strconv.FormatInt(options.now().UnixMilli(), 10)
					if err := os.Rename(asarPath, oldTemp); err != nil {
						_ = os.Remove(asarPath)
					} else {
						_ = os.Remove(oldTemp)
					}
				}
			}
			return os.Rename(tempAsarPath, asarPath)
		}()
		if err == nil {
			return nil
		}
		var runningErr *ClaudeRunningError
		if errors.As(err, &runningErr) {
			return err
		}
		attempts++
		if attempts >= maxAttempts {
			if options.HealMode && checkRunning != nil && checkRunning() {
				return &ClaudeRunningError{}
			}
			if copyErr := copyFile(tempAsarPath, asarPath); copyErr == nil {
				_ = os.Remove(tempAsarPath)
				return nil
			}
			return err
		}
		if options.HealMode {
			if checkRunning != nil && checkRunning() {
				return &ClaudeRunningError{}
			}
		}
		sleepMS(attempts * 300)
	}
}

// IsAsarPatched mirrors desktop-injector.js isAsarPatched.
func IsAsarPatched(asarPath string) bool {
	info := TryLoad(asarPath)
	if info == nil {
		return false
	}
	main := "index.js"
	if mv, ok := info.Pkg.Get("main"); ok && truthy(mv) {
		main = valueToString(mv)
	}
	mainNode := info.Header.Node(main)
	if mainNode == nil {
		return false
	}
	content := readFileFromAsar(asarPath, info.DataOffset, mainNode)
	return content != nil && strings.Contains(string(content), MarkerComment)
}

// UnpatchAsar mirrors desktop-injector.js unpatchAsar.
func UnpatchAsar(asarPath string, options Options) error {
	if options.Env == nil {
		options.Env = os.Getenv
	}
	if options.Home == "" {
		options.Home, _ = os.UserHomeDir()
	}
	candidateBackups := []string{
		asarPath + ".original",
		asarPath + ".bak",
		asarPath + ".backup",
		locate.BackupPath(options.platform(), asarPath, options.RuntimeDir, options.Home, options.Env),
	}
	backupToRestore := ""
	for _, candidate := range candidateBackups {
		if _, err := os.Stat(candidate); err != nil {
			continue
		}
		info := TryLoad(candidate)
		if info == nil {
			continue
		}
		backupToRestore = candidate
		main := "index.js"
		if mv, ok := info.Pkg.Get("main"); ok && truthy(mv) {
			main = valueToString(mv)
		}
		mainNode := info.Header.Node(main)
		isPatched := false
		if mainNode != nil {
			mainContent := readFileFromAsar(candidate, info.DataOffset, mainNode)
			if mainContent != nil && strings.Contains(string(mainContent), MarkerComment) {
				isPatched = true
			}
		}
		if !isPatched {
			break
		}
	}
	if backupToRestore == "" {
		return fmt.Errorf("No valid backup file found for %s (.original or .bak).", asarPath)
	}
	if err := copyFile(backupToRestore, asarPath); err != nil {
		return err
	}
	resourcesDir := filepath.Dir(asarPath)
	extDir := filepath.Join(resourcesDir, "injected-extension")
	if _, err := os.Stat(extDir); err == nil {
		_ = os.RemoveAll(extDir)
	}
	if options.platform() == "win32" {
		parentDir := filepath.Dir(resourcesDir)
		candidates := []string{
			filepath.Join(parentDir, "Claude.exe"),
			filepath.Join(filepath.Dir(parentDir), "Claude.exe"),
		}
		for _, exe := range candidates {
			if _, err := os.Stat(exe + ".bak"); err == nil {
				_ = copyFile(exe+".bak", exe)
			}
		}
	}
	options.log("Restored original app.asar from backup.")
	return nil
}

// ComputeAsarHeaderHash is exposed for callers needing the raw header digest.
func ComputeAsarHeaderHash(asarPath string) (string, error) {
	return asar.HeaderHash(asarPath)
}
