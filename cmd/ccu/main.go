package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/abdullah-alhar/claude-count-usage/internal/app"
	"github.com/abdullah-alhar/claude-count-usage/payload"
)

func runArgs(args []string, stdout, stderr io.Writer) int {
	dir, err := os.MkdirTemp("", "ccu-payload-")
	if err != nil {
		fmt.Fprintf(stderr, "\n❌ Error: %s\n", err)
		return 1
	}
	defer os.RemoveAll(dir)
	if err := payload.WriteTo(dir); err != nil {
		fmt.Fprintf(stderr, "\n❌ Error: %s\n", err)
		return 1
	}
	a := app.NewHost(dir)
	a.Out = stdout
	a.Err = stderr
	return a.Run(args)
}

// Graphical builds supply an OS dialog. Worker and scheduler calls still
// dispatch directly so a background run can never prompt for installation.
var installerDialog func(string, bool) (bool, error)

func graphicalInstall(dialog func(string, bool) (bool, error), execute func([]string, io.Writer, io.Writer) int) int {
	ok, err := dialog("Install the tracker in an existing Claude Desktop installation? Claude will close and reopen.", true)
	if err != nil {
		return 1
	}
	if !ok {
		return 0
	}
	var stderr bytes.Buffer
	code := execute([]string{"patch", "--launch"}, io.Discard, &stderr)
	message := "Tracker installed. Open Claude Count Usage settings to check for updates."
	if code != 0 {
		message = "Setup failed. " + strings.TrimSpace(stderr.String())
	}
	if _, err := dialog(message, false); err != nil {
		return 1
	}
	return code
}

func run() int {
	if installerDialog != nil && len(os.Args) == 1 {
		return graphicalInstall(installerDialog, runArgs)
	}
	return runArgs(os.Args[1:], os.Stdout, os.Stderr)
}

func main() {
	os.Exit(run())
}
