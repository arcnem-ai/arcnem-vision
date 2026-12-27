package inference

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestExtractValueByPath_RootScalar(t *testing.T) {
	got, err := extractValueByPath("https://example.com/output.png", "$")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != "https://example.com/output.png" {
		t.Fatalf("unexpected root value: %v", got)
	}
}

func TestExtractStringByPath_ObjectField(t *testing.T) {
	got, err := extractStringByPath(map[string]any{
		"img_out": "https://example.com/output.png",
	}, "img_out")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != "https://example.com/output.png" {
		t.Fatalf("unexpected field value: %v", got)
	}
}

func TestResolveSegmentationResult_DownloadsJSON(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"segments":[{"label":"car"}]}`))
	}))
	defer server.Close()

	got, err := resolveSegmentationResult(context.Background(), map[string]any{
		"json_out": server.URL,
	}, replicateSegmentationConfig{
		ResultPath:   "json_out",
		ResultSource: "url_json",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	want := map[string]any{
		"segments": []any{
			map[string]any{"label": "car"},
		},
	}
	if !reflect.DeepEqual(got, want) {
		gotJSON, _ := json.Marshal(got)
		wantJSON, _ := json.Marshal(want)
		t.Fatalf("expected %s, got %s", wantJSON, gotJSON)
	}
}

func TestFailedResultDownloadDoesNotNameTheLink(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	for name, base := range map[string]string{"status": server.URL, "refused": "http://127.0.0.1:1"} {
		_, _, err := downloadURL(context.Background(), base+"/result/secret.png?token=secret", 10)
		if err == nil {
			t.Fatalf("%s: the download did not fail", name)
		}
		if strings.Contains(err.Error(), "secret") || !strings.Contains(err.Error(), strings.TrimPrefix(base, "http://")) {
			t.Errorf("%s: want the host and not the link: %v", name, err)
		}
	}
}
