//go:build ccu_gui

package main

import (
	"os/exec"
	"strings"
)

func init() {
	installerDialog = func(message string, confirm bool) (bool, error) {
		buttons := `buttons {"OK"} default button "OK"`
		if confirm {
			buttons = `buttons {"Cancel","Install"} default button "Install"`
		}
		script := `on run argv
 try
 set choice to display dialog (item 1 of argv) with title "Claude Count Usage" ` + buttons + `
 return button returned of choice
 on error number -128
 return "Cancel"
 end try
 end run`
		out, err := exec.Command("/usr/bin/osascript", "-e", script, message).Output()
		return strings.TrimSpace(string(out)) == "Install", err
	}
}
