package imageutil

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestFailedDownloadNamesTheHostAndNotTheSignedURL(t *testing.T) {
	const signed = "/bucket/photo.jpg?X-Amz-Credential=id&X-Amz-Signature=secret"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bucket/loop.jpg":
			http.Redirect(w, r, r.URL.String(), http.StatusFound)
		case "/bucket/badredirect.jpg":
			w.Header().Set("Location", "http://other.example.com:port"+signed)
			w.WriteHeader(http.StatusFound)
		case "/bucket/cut.jpg":
			w.Header().Set("Content-Length", "100")
			_, _ = w.Write([]byte("short"))
		case "/bucket/slow.jpg":
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer server.Close()
	host := strings.TrimPrefix(server.URL, "http://")
	at := func(name string) string { return server.URL + strings.Replace(signed, "photo", name, 1) }

	for name, tc := range map[string]struct{ url, host string }{
		"refused":         {"http://127.0.0.1:1" + signed, "127.0.0.1:1"},
		"forbidden":       {at("photo"), host},
		"redirect loop":   {at("loop"), host},
		"broken redirect": {at("badredirect"), host},
		"cut off":         {at("cut"), host},
		"timeout":         {at("slow"), host},
		"invalid URL":     {"http://storage.example.com:port" + signed, ""},
		"other scheme":    {"ftp://storage.example.com" + signed, ""},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := PrepareImageForService(context.Background(), tc.url, PrepareOptions{
				HTTPClient: &http.Client{Timeout: 200 * time.Millisecond},
			})
			if err == nil {
				t.Fatal("the download did not fail")
			}
			if strings.Contains(err.Error(), "X-Amz-") || strings.Contains(err.Error(), "secret") {
				t.Errorf("the error holds the signed URL: %v", err)
			}
			if !strings.Contains(err.Error(), tc.host) {
				t.Errorf("the error does not name %s: %v", tc.host, err)
			}
		})
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := PrepareImageForService(ctx, at("photo"), PrepareOptions{}); !errors.Is(err, context.Canceled) {
		t.Errorf("a canceled download does not say so: %v", err)
	}
}
