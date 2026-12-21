//go:build windows

package heal

// Windows code is untested on real hardware. Node's fs.accessSync(X_OK) only
// checks existence on Windows, and callers already verified the path exists.
func accessExecutable(path string) bool {
	return pathExists(path)
}
