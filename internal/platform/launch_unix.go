//go:build !windows

package platform

import (
	"os/exec"
	"syscall"
)

// LaunchDetached starts executable in a new session with stdio ignored, mirroring
// Node's spawn(executable, [], { cwd, detached: true, stdio: 'ignore' }) + unref().
func LaunchDetached(executable, cwd string) error {
	cmd := exec.Command(executable)
	cmd.Dir = cwd
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	if cmd.Process != nil {
		_ = cmd.Process.Release()
	}
	return nil
}
