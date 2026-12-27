package inference

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestAdaptersNeedTheReplicateToken(t *testing.T) {
	t.Setenv("REPLICATE_API_TOKEN", " ")

	_, err := NewEmbedder(testModel("REPLICATE", "openai/clip", "embedding", `{"embedding_adapter":"replicate_clip"}`))
	if err == nil {
		t.Fatal("expected missing REPLICATE_API_TOKEN to return an error")
	}
	for _, want := range []string{"REPLICATE_API_TOKEN", "embeddings", "Replicate"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q does not mention %q", err, want)
		}
	}
}

func TestFailedPredictionDeletesTheUpload(t *testing.T) {
	t.Setenv("REPLICATE_API_TOKEN", "test-token")
	deleted := false
	realTransport := http.DefaultTransport
	defer func() { http.DefaultTransport = realTransport }()
	http.DefaultTransport = roundTrip(func(r *http.Request) (*http.Response, error) {
		status, body := http.StatusCreated, `{"status":"failed","error":"out of memory"}`
		switch {
		case r.Method == http.MethodDelete:
			deleted = true
			status, body = http.StatusNoContent, ""
		case r.URL.Path == "/v1/files":
			body = `{"id":"file-1","urls":{"get":"https://api.replicate.com/v1/files/file-1"}}`
		}
		return &http.Response{
			StatusCode: status,
			Header:     http.Header{"Content-Type": {"application/json"}},
			Body:       io.NopCloser(strings.NewReader(body)),
			Request:    r,
		}, nil
	})

	reader, err := NewTextReader(testModel("REPLICATE", "owner/ocr", "ocr", `{"text_reader_adapter":"replicate_dots_confidence"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = reader.ReadText(context.Background(), Image{Name: "doc", Data: []byte("jpeg"), MIMEType: "image/jpeg"}, nil)
	if err == nil || !strings.Contains(err.Error(), "out of memory") {
		t.Fatalf("got error %v, want the provider's reason", err)
	}
	if !deleted {
		t.Error("the uploaded image was not deleted")
	}
}

func TestParseCLIPEmbeddingRejectsOtherShapes(t *testing.T) {
	for label, output := range map[string]any{
		"no object":    []any{0.5},
		"no output":    nil,
		"no embedding": map[string]any{"other": []any{0.5}},
		"no array":     map[string]any{"embedding": "0.5"},
		"no number":    map[string]any{"embedding": []any{0.5, "x"}},
	} {
		if _, err := parseCLIPEmbedding(output); err == nil {
			t.Errorf("%s: expected an error", label)
		}
	}
}
