package platform

import (
	"os/exec"
	"testing"
	"time"
)

func TestProbeCommand(t *testing.T) {
	for _, tc := range []struct {
		script string
		ok     bool
	}{
		{"exit 0", false}, {"exit 1", false}, {"echo FATAL; exec sleep 5", false}, {"exec sleep 5", true},
	} {
		result := probeCommand(exec.Command("/bin/sh", "-c", tc.script), 200*time.Millisecond)
		if result.OK != tc.ok {
			t.Errorf("%s: %+v", tc.script, result)
		}
	}
}
