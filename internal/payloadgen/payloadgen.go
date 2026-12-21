package payloadgen

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
)

// ExtensionEntries mirrors EXTENSION_ENTRIES in scripts/build-package.js.
var ExtensionEntries = []string{
	"manifest_electron.json",
	"background.js",
	"bg-components",
	"content-components",
	"lib",
	"shared",
	"injections",
	"tracker-styles.css",
	"icon128.png",
}

// RuntimeEntries mirrors RUNTIME_ENTRIES in scripts/build-package.js.
var RuntimeEntries = []string{"wrapper-runtime.js", "ccu-update.js"}

type entry struct {
	name string
	file string
}

func copyCp(src, dest string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := os.MkdirAll(dest, 0o777); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, child := range entries {
			if err := copyCp(filepath.Join(src, child.Name()), filepath.Join(dest, child.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dest), 0o777); err != nil {
		return err
	}
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o666)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func walkFiles(dir, prefix string, out *[]entry) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	names := make([]string, 0, len(entries))
	byName := make(map[string]fs.DirEntry, len(entries))
	for _, item := range entries {
		names = append(names, item.Name())
		byName[item.Name()] = item
	}
	sort.Strings(names)
	for _, name := range names {
		item := byName[name]
		rel := name
		if prefix != "" {
			rel = prefix + "/" + name
		}
		full := filepath.Join(dir, name)
		if item.IsDir() {
			if err := walkFiles(full, rel, out); err != nil {
				return err
			}
		} else if item.Type().IsRegular() {
			*out = append(*out, entry{name: rel, file: full})
		}
	}
	return nil
}

// Generate assembles the embedded installer payload in dest using the same
// staging steps and entry list as scripts/build-package.js.
func Generate(repoRoot, dest string) error {
	repoRoot, err := filepath.Abs(repoRoot)
	if err != nil {
		return err
	}
	staging, err := os.MkdirTemp("", "ccu-payloadgen-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	ext := filepath.Join(staging, "extension")
	runtime := filepath.Join(staging, "runtime")
	if err := os.MkdirAll(ext, 0o777); err != nil {
		return err
	}
	if err := os.MkdirAll(runtime, 0o777); err != nil {
		return err
	}
	for _, name := range ExtensionEntries {
		src := filepath.Join(repoRoot, name)
		if _, err := os.Stat(src); err != nil {
			return fmt.Errorf("Missing %s; run from the repository root.", name)
		}
		if err := copyCp(src, filepath.Join(ext, name)); err != nil {
			return err
		}
	}
	for _, name := range RuntimeEntries {
		src := filepath.Join(repoRoot, name)
		if _, err := os.Stat(src); err != nil {
			return fmt.Errorf("Missing %s; run from the repository root.", name)
		}
		if err := copyCp(src, filepath.Join(runtime, name)); err != nil {
			return err
		}
	}
	// Electron loads manifest.json; keep the browser manifest out of the package.
	if err := copyCp(filepath.Join(repoRoot, "manifest_electron.json"), filepath.Join(ext, "manifest.json")); err != nil {
		return err
	}
	var entries []entry
	if err := walkFiles(ext, "", &entries); err != nil {
		return err
	}
	if err := walkFiles(runtime, "", &entries); err != nil {
		return err
	}
	healDir := filepath.Join(repoRoot, "heal")
	if info, err := os.Stat(healDir); err == nil && info.IsDir() {
		if err := walkFiles(healDir, "heal", &entries); err != nil {
			return err
		}
	}
	entries = append(entries, entry{name: "desktop-injector.js", file: filepath.Join(repoRoot, "desktop-injector.js")})

	if err := os.RemoveAll(dest); err != nil {
		return err
	}
	for _, item := range entries {
		data, err := os.ReadFile(item.file)
		if err != nil {
			return err
		}
		out := filepath.Join(dest, filepath.FromSlash(item.name))
		if err := os.MkdirAll(filepath.Dir(out), 0o777); err != nil {
			return err
		}
		if err := os.WriteFile(out, data, 0o666); err != nil {
			return err
		}
	}
	return nil
}
