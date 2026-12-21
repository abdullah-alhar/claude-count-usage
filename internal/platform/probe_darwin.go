package platform

import (
	"bytes"
	"os/exec"
	"regexp"
	"syscall"
	"time"
)

var fatalLaunch = regexp.MustCompile(`FATAL|Integrity|Check failed|Trace/BPT|Assertion`)

// ProbeLaunch is only called during an interactive macOS installation.
// Limit cleanup to the probe's own process group.
func (ExecRunner) ProbeLaunch(executable string) LaunchSelfTestResult {
	return probeCommand(exec.Command(executable), 12*time.Second)
}

func probeCommand(cmd *exec.Cmd, interval time.Duration) LaunchSelfTestResult {
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		return LaunchSelfTestResult{Log: err.Error()}
	}
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	timer := time.NewTimer(interval)
	defer timer.Stop()
	var alive bool
	group := -cmd.Process.Pid
	select {
	case <-done:
	case <-timer.C:
		alive = cmd.Process.Signal(syscall.Signal(0)) == nil
		if syscall.Kill(group, syscall.SIGTERM) == nil {
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
		}
	}
	// Remove any helpers still attached to the isolated probe session.
	_ = syscall.Kill(group, syscall.SIGKILL)
	<-done
	code := cmd.ProcessState.ExitCode()
	return LaunchSelfTestResult{OK: alive && !fatalLaunch.Match(output.Bytes()), ExitCode: &code, Log: output.String()}
}
