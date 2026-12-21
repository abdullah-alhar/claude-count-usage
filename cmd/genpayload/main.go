package main

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/abdullah-alhar/claude-count-usage/internal/payloadgen"
)

func main() {
	root, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, "genpayload:", err)
		os.Exit(1)
	}
	dest := filepath.Join(root, "payload", "files")
	if len(os.Args) > 1 && os.Args[1] != "" {
		root = os.Args[1]
	}
	if len(os.Args) > 2 && os.Args[2] != "" {
		dest = os.Args[2]
	}
	if err := payloadgen.Generate(root, dest); err != nil {
		fmt.Fprintln(os.Stderr, "genpayload:", err)
		os.Exit(1)
	}
}
