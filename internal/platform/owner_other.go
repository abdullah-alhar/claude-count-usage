//go:build !darwin

package platform

import "os"

func checkOwnerUID(info os.FileInfo, appPath string) error { return nil }

func checkWritableDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	return f.Close()
}
