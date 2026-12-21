package update

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// DownloadProgress mirrors the object passed to ccu-update.js onProgress.
type DownloadProgress struct {
	Received int64 `json:"received"`
	Total    int64 `json:"total"`
	Percent  *int  `json:"percent"`
}

// DownloadOptions configures DownloadToFile.
type DownloadOptions struct {
	OnProgress   func(DownloadProgress)
	MaxRedirects *int
	Timeout      time.Duration
	AllowedHosts []string
	ExpectedSize int64
	Headers      map[string]string
	Transport    http.RoundTripper
}

func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	return strings.Contains(strings.ToLower(err.Error()), "timeout")
}

// DownloadToFile mirrors ccu-update.js downloadToFile.
func DownloadToFile(rawURL, destPath string, opts DownloadOptions) (int64, int64, error) {
	maxRedirects := 8
	if opts.MaxRedirects != nil {
		maxRedirects = *opts.MaxRedirects
	}
	timeout := opts.Timeout
	if timeout == 0 {
		timeout = 30 * time.Second
	}
	transport := opts.Transport
	if transport == nil {
		// Node's https.get does not negotiate or transparently inflate gzip, so
		// keep the downloaded byte stream identical to Content-Length.
		defaultTransport := http.DefaultTransport.(*http.Transport).Clone()
		defaultTransport.DisableCompression = true
		transport = defaultTransport
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	var request func(target string, redirectsLeft int) (*http.Response, error)
	request = func(target string, redirectsLeft int) (*http.Response, error) {
		parsed, err := url.Parse(target)
		if err != nil {
			return nil, err
		}
		hostname := strings.ToLower(parsed.Hostname())
		allowed := true
		if opts.AllowedHosts != nil {
			allowed = false
			for _, host := range opts.AllowedHosts {
				if host == hostname {
					allowed = true
					break
				}
			}
		}
		if parsed.Scheme != "https" || !allowed {
			return nil, errors.New("Unexpected update download host: " + parsed.Host)
		}
		req, err := http.NewRequest("GET", parsed.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "ClaudeCountUsage-Updater")
		req.Header.Set("Accept", "application/octet-stream")
		for key, value := range opts.Headers {
			req.Header.Set(key, value)
		}
		res, err := client.Do(req)
		if err != nil {
			if isTimeoutError(err) {
				return nil, errors.New("Update download timed out")
			}
			return nil, err
		}
		status := res.StatusCode
		if status >= 300 && status < 400 && res.Header.Get("Location") != "" {
			res.Body.Close()
			if redirectsLeft <= 0 {
				return nil, errors.New("Too many redirects while downloading the update")
			}
			location, err := url.Parse(res.Header.Get("Location"))
			if err != nil {
				return nil, err
			}
			next := parsed.ResolveReference(location)
			return request(next.String(), redirectsLeft-1)
		}
		if status != 200 {
			res.Body.Close()
			return nil, fmt.Errorf("Update download failed with HTTP %d", status)
		}
		return res, nil
	}

	if err := os.MkdirAll(filepath.Dir(destPath), 0o777); err != nil {
		return 0, 0, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(destPath)
		}
	}()

	res, err := request(rawURL, maxRedirects)
	if err != nil {
		return 0, 0, err
	}
	defer res.Body.Close()

	total := int64(0)
	if opts.ExpectedSize != 0 {
		total = opts.ExpectedSize
	} else if cl := res.Header.Get("Content-Length"); cl != "" {
		if parsedLen, parseErr := strconv.ParseInt(cl, 10, 64); parseErr == nil {
			total = parsedLen
		}
	}

	file, err := os.OpenFile(destPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o666)
	if err != nil {
		return 0, 0, err
	}
	fileOpen := true
	fail := func(err error) (int64, int64, error) {
		if fileOpen {
			_ = file.Close()
		}
		return 0, 0, err
	}

	var received int64
	var lastReport int64
	buf := make([]byte, 32*1024)
	for {
		n, readErr := res.Body.Read(buf)
		if n > 0 {
			received += int64(n)
			if total != 0 && received > total {
				return fail(errors.New("Update download exceeded the expected size"))
			}
			if _, writeErr := file.Write(buf[:n]); writeErr != nil {
				return fail(writeErr)
			}
			if opts.OnProgress != nil {
				now := time.Now().UnixMilli()
				if now-lastReport > 120 {
					lastReport = now
					var percent *int
					if total != 0 {
						p := int(received * 100 / total)
						percent = &p
					}
					opts.OnProgress(DownloadProgress{Received: received, Total: total, Percent: percent})
				}
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			if isTimeoutError(readErr) {
				return fail(errors.New("Update download timed out"))
			}
			return fail(readErr)
		}
	}
	if err := file.Close(); err != nil {
		fileOpen = false
		return 0, 0, err
	}
	fileOpen = false
	if total != 0 && received != total {
		return 0, 0, errors.New("Update download did not match the expected size")
	}
	if opts.OnProgress != nil {
		p := 100
		opts.OnProgress(DownloadProgress{Received: received, Total: total, Percent: &p})
	}
	ok = true
	return received, total, nil
}
