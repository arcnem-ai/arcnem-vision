package imageutil

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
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
				Retry:      retry.Policy{Attempts: 1},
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

func TestADownloadSurvivesAShortStorageOutage(t *testing.T) {
	photo := encodedPNG(t)
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if requests++; requests == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(photo)
	}))
	defer server.Close()
	if _, err := PrepareImageForService(context.Background(), server.URL+"/photo.png", PrepareOptions{Retry: retry.Policy{Attempts: 2, Delay: time.Millisecond}}); err != nil || requests != 2 {
		t.Fatalf("got %v after %d requests", err, requests)
	}
}

func encodedPNG(t *testing.T) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}
