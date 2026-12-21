package patch

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/abdullah-alhar/claude-count-usage/internal/asar"
	"github.com/abdullah-alhar/claude-count-usage/internal/locate"
	"github.com/abdullah-alhar/claude-count-usage/internal/update"
)

// HealHelper is one runtime helper file copied for heal mode.
type HealHelper struct {
	Name  string
	Bytes []byte
}

// ReadHealRuntimeHelpers mirrors desktop-injector.js readHealRuntimeHelpers.
func ReadHealRuntimeHelpers(sourceDir string) ([]HealHelper, error) {
	helpers := make([]HealHelper, 0, len(update.RuntimeFiles))
	for _, name := range update.RuntimeFiles {
		bytes, err := os.ReadFile(filepath.Join(sourceDir, name))
		if err != nil {
			return nil, err
		}
		helpers = append(helpers, HealHelper{Name: name, Bytes: bytes})
	}
	return helpers, nil
}

// UserRuntimeOptions configures InstallUserRuntime.
type UserRuntimeOptions struct {
	Root        string
	HealHelpers []HealHelper
	Log         func(string)
}

// UserRuntimeResult mirrors the object returned by installUserRuntime.
type UserRuntimeResult struct {
	Root         string
	ExtensionDir string
	RuntimeDir   string
	Version      string
}

// InstallUserRuntime mirrors desktop-injector.js installUserRuntime.
func InstallUserRuntime(extensionDir string, options UserRuntimeOptions) (*UserRuntimeResult, error) {
	logf := options.Log
	if logf == nil {
		logf = func(string) {}
	}
	root := options.Root
	if root == "" {
		home, _ := os.UserHomeDir()
		root = locate.CcuRoot(locate.DefaultPlatform(), home, os.Getenv)
	}
	destExtension := locate.ExtensionDir(root)
	destRuntime := locate.RuntimeDir(root)

	samePayload := false
	if _, err := os.Stat(destExtension); err == nil {
		srcReal, err := filepath.EvalSymlinks(extensionDir)
		if err != nil {
			return nil, err
		}
		destReal, err := filepath.EvalSymlinks(destExtension)
		if err != nil {
			return nil, err
		}
		samePayload = srcReal == destReal
	}

	// A repair already has the live extension. Never stage or swap it onto itself.
	if samePayload {
		if options.HealHelpers != nil {
			if err := os.MkdirAll(destRuntime, 0o777); err != nil {
				return nil, err
			}
			for _, helper := range options.HealHelpers {
				if err := os.WriteFile(filepath.Join(destRuntime, helper.Name), helper.Bytes, 0o666); err != nil {
					return nil, err
				}
			}
		}
		version, _ := ReadExtensionVersion(destExtension)
		return &UserRuntimeResult{
			Root:         root,
			ExtensionDir: destExtension,
			RuntimeDir:   destRuntime,
			Version:      version,
		}, nil
	}

	for _, file := range update.RuntimeFiles {
		if _, err := os.Stat(filepath.Join(extensionDir, file)); err != nil {
			return nil, fmt.Errorf("Installer is missing %s; re-download the installer.", file)
		}
	}

	if err := os.MkdirAll(locate.TempDir(root), 0o777); err != nil {
		return nil, err
	}
	staging, err := os.MkdirTemp(locate.TempDir(root), "installer-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(staging)

	ext := locate.ExtensionDir(staging)
	runtime := locate.RuntimeDir(staging)
	if err := InstallExtensionFolder(ext, extensionDir, false, logf); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(runtime, 0o777); err != nil {
		return nil, err
	}
	for _, file := range update.RuntimeFiles {
		if err := copyFile(filepath.Join(extensionDir, file), filepath.Join(runtime, file)); err != nil {
			return nil, err
		}
	}
	version, ok := ReadExtensionVersion(ext)
	versionValue := asar.NewNull()
	if ok {
		versionValue = asar.NewString(version)
	}
	versionDoc := asar.NewObject()
	versionDoc.Set("version", versionValue)
	if err := os.WriteFile(filepath.Join(staging, "version.json"), []byte(asar.StringifyJSON(versionDoc)), 0o666); err != nil {
		return nil, err
	}
	if _, err := update.ApplyUpdatePackage(update.ApplyOptions{
		PackageDir: staging,
		Root:       root,
	}); err != nil {
		return nil, err
	}
	logf("Installed tracker files to: " + root)
	return &UserRuntimeResult{
		Root:         root,
		ExtensionDir: destExtension,
		RuntimeDir:   destRuntime,
		Version:      version,
	}, nil
}
