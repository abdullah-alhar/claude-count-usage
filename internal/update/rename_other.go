//go:build !windows

package update

import (
	"errors"
	"io/fs"
	"syscall"
)

func retryableRenameError(err error) bool {
	return errors.Is(err, fs.ErrPermission) ||
		errors.Is(err, syscall.EPERM) ||
		errors.Is(err, syscall.EBUSY) ||
		errors.Is(err, syscall.EACCES)
}
