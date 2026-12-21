package main

import (
	"fmt"
	"io"
	"os"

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

func run() int {
	return runArgs(os.Args[1:], os.Stdout, os.Stderr)
}

func main() {
	os.Exit(run())
}
