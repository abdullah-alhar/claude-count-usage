package app

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sync"
)

var macPermissionPattern = regexp.MustCompile(`(?i)\b(?:EPERM|EACCES)\b|permission denied|operation not permitted|access denied`)

type teeWriter struct {
	record func([]byte)
	out    io.Writer
}

func (t *teeWriter) Write(p []byte) (int, error) {
	t.record(p)
	if t.out == nil {
		return len(p), nil
	}
	_, err := t.out.Write(p)
	return len(p), err
}

func (a *App) runMacInstaller(cmd, extensionDir string, extraArgs []string) (int, error) {
	logPath := filepath.Join(a.Home, "ccu-install.log")
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	defer logFile.Close()

	workerArgs := append([]string{cmd, extensionDir, "--mac-install-worker"}, extraArgs...)
	var logMu sync.Mutex
	var logErr error
	record := func(chunk []byte) {
		logMu.Lock()
		defer logMu.Unlock()
		if logErr != nil {
			return
		}
		if _, err := logFile.Write(chunk); err != nil {
			logErr = err
		}
	}

	runWorker := a.WorkerRunFn
	if runWorker == nil {
		runWorker = func(args []string, stdout, stderr io.Writer) (int, error) {
			self, err := os.Executable()
			if err != nil {
				return 0, err
			}
			child := exec.Command(self, args...)
			child.Stdin = os.Stdin
			outPipe, err := child.StdoutPipe()
			if err != nil {
				return 0, err
			}
			errPipe, err := child.StderrPipe()
			if err != nil {
				return 0, err
			}
			if err := child.Start(); err != nil {
				return 0, err
			}
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, _ = io.Copy(stdout, outPipe)
			}()
			go func() {
				defer wg.Done()
				_, _ = io.Copy(stderr, errPipe)
			}()
			waitErr := child.Wait()
			wg.Wait()
			if waitErr == nil {
				return 0, nil
			}
			var exitErr *exec.ExitError
			if errors.As(waitErr, &exitErr) {
				return exitErr.ExitCode(), nil
			}
			return 0, waitErr
		}
	}

	status, err := runWorker(workerArgs, &teeWriter{record: record, out: a.out()}, &teeWriter{record: record, out: a.errOut()})
	if err != nil {
		return 0, err
	}
	if logErr != nil {
		return 0, logErr
	}
	if status != 0 {
		details, err := os.ReadFile(logPath)
		if err != nil {
			return 0, err
		}
		if macPermissionPattern.Match(details) {
			message := "macOS blocked a write. In System Settings → Privacy & Security, grant Terminal App Management or Full Disk Access, then run the installer again as the app owner.\n"
			record([]byte(message))
			_, _ = io.WriteString(a.errOut(), message)
		}
	}
	word := "failed"
	exitCode := 1
	if status == 0 {
		word = "succeeded"
		exitCode = 0
	}
	result := fmt.Sprintf("Claude Count Usage %s %s. Log: %s\n", cmd, word, logPath)
	record([]byte(result))
	if logErr != nil {
		return 0, logErr
	}
	if status == 0 {
		_, _ = io.WriteString(a.out(), result)
	} else {
		_, _ = io.WriteString(a.errOut(), result)
	}
	return exitCode, nil
}
