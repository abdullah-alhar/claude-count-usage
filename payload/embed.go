package payload

import (
	"embed"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
)

// files is generated from the repository payload sources with:
//
//	go run ./cmd/genpayload . payload/files
//
// It mirrors buildInstallerEntries in scripts/build-package.js byte for byte.
//
//go:embed all:files
var embedded embed.FS

// FS returns the embedded installer payload rooted at its payload directory.
func FS() fs.FS {
	sub, err := fs.Sub(embedded, "files")
	if err != nil {
		panic(err)
	}
	return sub
}

// Names returns the embedded payload file names in sorted order.
func Names() []string {
	var names []string
	_ = fs.WalkDir(FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == "." || entry.IsDir() {
			return nil
		}
		names = append(names, name)
		return nil
	})
	sort.Strings(names)
	return names
}

// Read returns the bytes of one embedded payload file.
func Read(name string) ([]byte, error) {
	return fs.ReadFile(FS(), name)
}

// WriteTo materializes every embedded payload file under dir.
func WriteTo(dir string) error {
	for _, name := range Names() {
		data, err := Read(name)
		if err != nil {
			return err
		}
		out := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(out), 0o777); err != nil {
			return err
		}
		if err := os.WriteFile(out, data, 0o666); err != nil {
			return err
		}
	}
	return nil
}
