//go:build darwin

package heal

import "syscall"

func accessExecutable(path string) bool {
	return syscall.Access(path, 1) == nil
}
