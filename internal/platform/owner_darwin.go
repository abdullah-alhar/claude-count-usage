//go:build darwin

package platform

import (
	"fmt"
	"os"
	"syscall"
)

func checkOwnerUID(info os.FileInfo, appPath string) error {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	owner := int(stat.Uid)
	euid := os.Geteuid()
	if owner != euid {
		return fmt.Errorf("Claude.app is owned by UID %d, but the installer is running as UID %d. Run the installer as the app's owner, without sudo.", owner, euid)
	}
	return nil
}

func checkWritableDir(dir string) error {
	if err := syscall.Access(dir, 2); err != nil {
		return fmt.Errorf("Directory is not writable: %s", dir)
	}
	return nil
}
