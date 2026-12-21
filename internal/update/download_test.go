package update

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordedRequest struct {
	Path      string
	UserAgent string
	Accept    string
	Custom    string
}

func newTLSServer(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *http.Transport, *[]*recordedRequest, *sync.Mutex) {
	t.Helper()
	var mu sync.Mutex
	requests := &[]*recordedRequest{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		*requests = append(*requests, &recordedRequest{
			Path:      r.URL.Path,
			UserAgent: r.Header.Get("User-Agent"),
			Accept:    r.Header.Get("Accept"),
			Custom:    r.Header.Get("X-Test"),
		})
		mu.Unlock()
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	transport := server.Client().Transport.(*http.Transport).Clone()
	return server, transport, requests, &mu
}

func intPtr(v int) *int { return &v }

func TestDownloadToFileSuccessAndProgress(t *testing.T) {
	body := strings.Repeat("payload-", 4096)
	server, transport, requests, mu := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write([]byte(body))
	})
	dest := filepath.Join(t.TempDir(), "nested", "dir", "update.zip")
	events := []DownloadProgress{}
	received, total, err := DownloadToFile(server.URL+"/release/ccu-extension.zip", dest, DownloadOptions{
		Transport:    transport,
		AllowedHosts: []string{"127.0.0.1"},
		Headers:      map[string]string{"X-Test": "fixture", "User-Agent": "Custom-Agent"},
		OnProgress:   func(p DownloadProgress) { events = append(events, p) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if received != int64(len(body)) || total != int64(len(body)) {
		t.Fatalf("received=%d total=%d, want %d", received, total, len(body))
	}
	data, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != body {
		t.Fatal("downloaded bytes differ from response body")
	}
	if len(events) == 0 {
		t.Fatal("expected progress callbacks")
	}
	first := events[0]
	if first.Received <= 0 || first.Total != int64(len(body)) || first.Percent == nil || *first.Percent != int(first.Received*100/first.Total) {
		t.Fatalf("unexpected first progress event: %+v", first)
	}
	last := events[len(events)-1]
	if last.Received != int64(len(body)) || last.Total != int64(len(body)) || last.Percent == nil || *last.Percent != 100 {
		t.Fatalf("unexpected final progress event: %+v", last)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(*requests) != 1 {
		t.Fatalf("expected 1 request, got %d", len(*requests))
	}
	req := (*requests)[0]
	if req.Path != "/release/ccu-extension.zip" || req.UserAgent != "Custom-Agent" || req.Accept != "application/octet-stream" || req.Custom != "fixture" {
		t.Fatalf("unexpected request headers: %+v", req)
	}
}

func TestDownloadToFileChunkedUnknownSize(t *testing.T) {
	body := "chunked-body-without-length"
	server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "")
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		_, _ = w.Write([]byte(body))
	})
	dest := filepath.Join(t.TempDir(), "chunked.bin")
	events := []DownloadProgress{}
	received, total, err := DownloadToFile(server.URL+"/chunked", dest, DownloadOptions{
		Transport:  transport,
		OnProgress: func(p DownloadProgress) { events = append(events, p) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if received != int64(len(body)) || total != 0 {
		t.Fatalf("received=%d total=%d, want %d/0", received, total, len(body))
	}
	if len(events) == 0 {
		t.Fatal("expected progress callbacks")
	}
	last := events[len(events)-1]
	if last.Received != int64(len(body)) || last.Total != 0 || last.Percent == nil || *last.Percent != 100 {
		t.Fatalf("unexpected final progress event: %+v", last)
	}
	for _, event := range events[:len(events)-1] {
		if event.Percent != nil {
			t.Fatalf("expected null percent without total, got %+v", event)
		}
	}
}

func TestDownloadToFileFollowsRelativeRedirect(t *testing.T) {
	body := "redirected payload"
	server, transport, requests, mu := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "/final", http.StatusFound)
			return
		}
		if r.URL.Path == "/final" {
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			_, _ = w.Write([]byte(body))
			return
		}
		http.NotFound(w, r)
	})
	dest := filepath.Join(t.TempDir(), "redirected.bin")
	received, total, err := DownloadToFile(server.URL+"/start", dest, DownloadOptions{
		Transport:    transport,
		AllowedHosts: []string{"127.0.0.1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if received != int64(len(body)) || total != int64(len(body)) {
		t.Fatalf("received=%d total=%d", received, total)
	}
	data, err := os.ReadFile(dest)
	if err != nil || string(data) != body {
		t.Fatalf("unexpected body: %q err=%v", data, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(*requests) != 2 || (*requests)[0].Path != "/start" || (*requests)[1].Path != "/final" {
		t.Fatalf("unexpected requests: %+v", *requests)
	}
}

func TestDownloadToFileGuardsAndCleanup(t *testing.T) {
	t.Run("rejects-http-without-dialing", func(t *testing.T) {
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile("http://example.invalid/file.zip", dest, DownloadOptions{})
		if err == nil || err.Error() != "Unexpected update download host: example.invalid" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should not exist after host rejection")
		}
	})
	t.Run("rejects-host-not-in-allowlist", func(t *testing.T) {
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile("https://example.com/file.zip", dest, DownloadOptions{
			AllowedHosts: []string{"github.com"},
		})
		if err == nil || err.Error() != "Unexpected update download host: example.com" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should not exist after allowlist rejection")
		}
	})
	t.Run("rejects-redirect-to-disallowed-host", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://example.invalid/file.zip", http.StatusFound)
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/start", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
		})
		if err == nil || err.Error() != "Unexpected update download host: example.invalid" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should not exist after redirect host rejection")
		}
	})
	t.Run("redirect-limit", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/loop", http.StatusFound)
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/loop", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
			MaxRedirects: intPtr(2),
		})
		if err == nil || err.Error() != "Too many redirects while downloading the update" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should not exist after redirect limit")
		}
	})
	t.Run("http-status-error", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "missing", http.StatusNotFound)
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/missing", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
		})
		if err == nil || err.Error() != "Update download failed with HTTP 404" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should not exist after HTTP error")
		}
	})
	t.Run("exceeds-expected-size", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("0123456789"))
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/big", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
			ExpectedSize: 5,
		})
		if err == nil || err.Error() != "Update download exceeded the expected size" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should be removed after size overflow")
		}
	})
	t.Run("shorter-than-expected-size", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "5")
			_, _ = w.Write([]byte("short"))
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/small", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
			ExpectedSize: 10,
		})
		if err == nil || err.Error() != "Update download did not match the expected size" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should be removed after short download")
		}
	})
	t.Run("timeout-during-body", func(t *testing.T) {
		server, transport, _, _ := newTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Length", "100")
			w.WriteHeader(http.StatusOK)
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			_, _ = w.Write([]byte("partial"))
			if flusher, ok := w.(http.Flusher); ok {
				flusher.Flush()
			}
			time.Sleep(300 * time.Millisecond)
		})
		dest := filepath.Join(t.TempDir(), "out.bin")
		_, _, err := DownloadToFile(server.URL+"/slow", dest, DownloadOptions{
			Transport:    transport,
			AllowedHosts: []string{"127.0.0.1"},
			Timeout:      60 * time.Millisecond,
		})
		if err == nil || err.Error() != "Update download timed out" {
			t.Fatalf("unexpected error: %v", err)
		}
		if pathExists(dest) {
			t.Fatal("destination should be removed after timeout")
		}
	})
}
