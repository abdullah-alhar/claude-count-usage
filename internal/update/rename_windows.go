//go:build windows

package update

import (
	"errors"
	"io/fs"
	"syscall"
)

// Windows rename failures from held directory handles surface as
// ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION or ERROR_LOCK_VIOLATION.
// This path is untested on real Windows hardware.
func retryableRenameError(err error) bool {
	if errors.Is(err, fs.ErrPermission) {
		return true
	}
	for _, code := range []syscall.Errno{5, 32, 33} {
		if errors.Is(err, code) {
			return true
		}
	}
	return false
}
