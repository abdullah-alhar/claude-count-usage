//go:build ccu_gui

package main

import (
	"syscall"
	"unsafe"
)

func init() {
	installerDialog = func(message string, confirm bool) (bool, error) {
		text, err := syscall.UTF16PtrFromString(message)
		if err != nil {
			return false, err
		}
		title, _ := syscall.UTF16PtrFromString("Claude Count Usage")
		var flags uintptr
		if confirm {
			flags = 0x101
		} // OK/Cancel, default Cancel
		result, _, err := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(title)), flags)
		if result == 0 {
			return false, err
		}
		return result == 1, nil
	}
}
