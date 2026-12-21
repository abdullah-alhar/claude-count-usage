package patch

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// ShouldIgnoreExtensionEntry mirrors desktop-injector.js shouldIgnoreExtensionEntry.
func ShouldIgnoreExtensionEntry(name string) bool {
	lower := strings.ToLower(name)
	if lower == ".ds_store" || lower == "desktop.ini" {
		return true
	}
	if lower == "thumbs.db" || strings.HasPrefix(lower, "thumbs.db") {
		return true
	}
	if strings.HasPrefix(lower, "ehthumbs") && strings.HasSuffix(lower, ".db") {
		return true
	}
	if strings.HasPrefix(name, "._") {
		return true
	}
	if lower == ".git" || lower == ".github" || lower == "node_modules" {
		return true
	}
	if lower == "tests" || lower == "scripts" || lower == "assets" {
		return true
	}
	if lower == "installer" || lower == "build" || lower == "dist" {
		return true
	}
	if strings.HasSuffix(lower, ".icns") || strings.HasSuffix(lower, ".ico") {
		return true
	}
	if strings.HasSuffix(lower, ".app") {
		return true
	}
	if strings.HasSuffix(lower, ".bat") || strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".command") ||
		strings.HasSuffix(lower, ".sh") || strings.HasSuffix(lower, ".ps1") {
		return true
	}
	if strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".zip") || strings.HasSuffix(lower, ".msix") ||
		strings.HasSuffix(lower, ".dmg") || strings.HasSuffix(lower, ".pkg") {
		return true
	}
	if lower == "desktop-injector.js" {
		return true
	}
	switch lower {
	case "readme.md", "privacy.md", "license.md", "security.md", "contributing.md":
		return true
	}
	if strings.HasSuffix(lower, ".bak") || strings.HasSuffix(lower, ".tmp") || strings.HasSuffix(lower, ".swp") {
		return true
	}
	for _, r := range name {
		switch r {
		case '\r', '\n', ':', '*', '?', '"', '<', '>', '|':
			return true
		}
	}
	return false
}

// CleanOsJunk mirrors desktop-injector.js cleanOsJunk.
func CleanOsJunk(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		full := filepath.Join(dir, entry.Name())
		lower := strings.ToLower(entry.Name())
		if lower == "thumbs.db" || strings.HasPrefix(lower, "thumbs.db") || lower == ".ds_store" || strings.HasPrefix(entry.Name(), "._") {
			_ = os.RemoveAll(full)
		} else if entry.IsDir() && entry.Name() != ".git" && entry.Name() != "node_modules" {
			CleanOsJunk(full)
		}
	}
}

func copyExtensionDirRecursive(srcDir, destDir string, logf func(string)) {
	if _, err := os.Stat(destDir); os.IsNotExist(err) {
		_ = os.MkdirAll(destDir, 0o755)
	}
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		logf(fmt.Sprintf("[Warning] Unable to read directory %s: %s", srcDir, err))
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if ShouldIgnoreExtensionEntry(name) {
			continue
		}
		srcPath := filepath.Join(srcDir, name)
		destPath := filepath.Join(destDir, name)
		info, err := os.Lstat(srcPath)
		if err != nil {
			logf(fmt.Sprintf("[Warning] Skipping non-essential file %q: %s", name, err))
			continue
		}
		if info.IsDir() {
			copyExtensionDirRecursive(srcPath, destPath, logf)
		} else {
			if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
				logf(fmt.Sprintf("[Warning] Skipping non-essential file %q: %s", name, err))
				continue
			}
			if err := copyFileFollow(srcPath, destPath); err != nil {
				logf(fmt.Sprintf("[Warning] Skipping non-essential file %q: %s", name, err))
			}
		}
	}
}

func copyFileFollow(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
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

// InstallExtensionFolder mirrors desktop-injector.js installExtensionFolder.
func InstallExtensionFolder(destExtDir, extensionDir string, preserveSource bool, logFn func(string)) error {
	log := logFn
	if log == nil {
		log = func(string) {}
	}
	log("Installing extension to: " + destExtDir)
	if !preserveSource {
		CleanOsJunk(extensionDir)
	}
	if _, err := os.Stat(destExtDir); err == nil {
		if err := os.RemoveAll(destExtDir); err != nil {
			log(fmt.Sprintf("[Warning] Could not fully remove old extension folder: %s", err))
		}
	}
	copyExtensionDirRecursive(extensionDir, destExtDir, log)
	manifestElectron := filepath.Join(destExtDir, "manifest_electron.json")
	if _, err := os.Stat(manifestElectron); err == nil {
		if err := copyFile(manifestElectron, filepath.Join(destExtDir, "manifest.json")); err != nil {
			log(fmt.Sprintf("[Warning] Could not copy manifest_electron.json to manifest.json: %s", err))
		}
	}
	manifestDest := filepath.Join(destExtDir, "manifest.json")
	if _, err := os.Stat(manifestDest); err != nil {
		return fmt.Errorf("Extension installation failed: manifest.json missing in %s", destExtDir)
	}
	return nil
}
