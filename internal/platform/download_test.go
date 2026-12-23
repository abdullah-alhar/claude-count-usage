package platform

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// slowClient sends three chunks, pausing before each one.
func slowClient(total, pause time.Duration) *http.Client {
	return &http.Client{Timeout: total, Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		reader, writer := io.Pipe()
		go func() {
			for i := 0; i < 3; i++ {
				select {
				case <-time.After(pause):
					_, _ = writer.Write([]byte("abc"))
				case <-r.Context().Done():
					writer.CloseWithError(r.Context().Err())
					return
				}
			}
			writer.Close()
		}()
		return &http.Response{StatusCode: 200, Body: reader, Header: http.Header{}, ContentLength: 9}, nil
	})}
}

func TestDownloadFileTimesOutOnlyWhenStalled(t *testing.T) {
	previous := downloadIdleTimeout
	defer func() { downloadIdleTimeout = previous }()
	downloadIdleTimeout = 500 * time.Millisecond
	url := "https://downloads.claude.ai/Claude.zip"

	// Longer in total than the client timeout, but never silent for long.
	dest := filepath.Join(t.TempDir(), "slow")
	if err := DownloadFile(slowClient(100*time.Millisecond, 80*time.Millisecond), url, dest, nil); err != nil {
		t.Fatalf("slow download failed: %v", err)
	}
	if data, _ := os.ReadFile(dest); string(data) != "abcabcabc" {
		t.Fatalf("unexpected content %q", data)
	}

	downloadIdleTimeout = 50 * time.Millisecond
	dest = filepath.Join(t.TempDir(), "stalled")
	err := DownloadFile(slowClient(0, 2*time.Second), url, dest, nil)
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("expected timeout, got %v", err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("stalled download left a file: %v", err)
	}
}
