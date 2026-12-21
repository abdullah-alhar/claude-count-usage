//go:build windows

package platform

import (
	"os/exec"
	"syscall"
)

// DETACHED_PROCESS is not exposed by the standard syscall package.
const detachedProcess = 0x00000008

// LaunchDetached starts executable detached from the current console with stdio
// ignored, mirroring Node's spawn(executable, [], { cwd, detached: true, stdio: 'ignore' }).
// Windows support is untested on real hardware.
func LaunchDetached(executable, cwd string) error {
	cmd := exec.Command(executable)
	cmd.Dir = cwd
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | detachedProcess,
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	if cmd.Process != nil {
		_ = cmd.Process.Release()
	}
	return nil
}
