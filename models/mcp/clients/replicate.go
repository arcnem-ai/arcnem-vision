package clients

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/replicate/replicate-go"
)

const replicateErrorPreviewLimit = 800

// ReplicateToken returns the configured token, or an error that says what needs it.
func ReplicateToken() (string, error) {
	token := strings.TrimSpace(os.Getenv("REPLICATE_API_TOKEN"))
	if token == "" {
		return "", errors.New("REPLICATE_API_TOKEN is not set on the MCP service; image and description embeddings, OCR and segmentation run on Replicate, and a chat provider's key cannot replace it")
	}
	return token, nil
}

func NewReplicateClient() (*replicate.Client, error) {
	replicateAPIKey, err := ReplicateToken()
	if err != nil {
		return nil, err
	}

	httpClient := &http.Client{
		Transport: &replicateDiagnosticTransport{base: http.DefaultTransport},
	}

	client, err := replicate.NewClient(
		replicate.WithToken(replicateAPIKey),
		replicate.WithHTTPClient(httpClient),
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create replicate client: %w", err)
	}

	return client, nil
}

type replicateDiagnosticTransport struct {
	base http.RoundTripper
}

func (t *replicateDiagnosticTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	transport := t.base
	if transport == nil {
		transport = http.DefaultTransport
	}

	resp, err := transport.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if resp == nil || resp.Body == nil {
		return resp, nil
	}

	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	shouldInspect := resp.StatusCode >= 400 || !strings.Contains(contentType, "application/json")
	if !shouldInspect {
		return resp, nil
	}

	body, readErr := io.ReadAll(resp.Body)
	if closeErr := resp.Body.Close(); readErr == nil {
		readErr = closeErr
	}
	if readErr != nil {
		log.Printf(
			"replicate response inspect failed method=%s path=%s status=%d err=%v",
			req.Method,
			req.URL.Path,
			resp.StatusCode,
			readErr,
		)
		resp.Body = io.NopCloser(bytes.NewReader(nil))
		resp.ContentLength = 0
		resp.Header.Set("Content-Length", "0")
		return resp, nil
	}

	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	resp.Header.Set("Content-Length", strconv.Itoa(len(body)))

	preview := responsePreview(body)
	if resp.StatusCode >= 400 {
		log.Printf(
			"replicate error response method=%s path=%s status=%d content_type=%q body_preview=%q",
			req.Method,
			req.URL.Path,
			resp.StatusCode,
			contentType,
			preview,
		)

		if !looksLikeJSONBody(body) {
			wrappedBody, marshalErr := json.Marshal(map[string]any{
				"title":  "Non-JSON error response from Replicate",
				"status": resp.StatusCode,
				"detail": preview,
			})
			if marshalErr == nil {
				resp.Body = io.NopCloser(bytes.NewReader(wrappedBody))
				resp.ContentLength = int64(len(wrappedBody))
				resp.Header.Set("Content-Length", strconv.Itoa(len(wrappedBody)))
				resp.Header.Set("Content-Type", "application/json")
			}
		}
	} else if !strings.Contains(contentType, "application/json") {
		log.Printf(
			"replicate non-json success response method=%s path=%s status=%d content_type=%q body_preview=%q",
			req.Method,
			req.URL.Path,
			resp.StatusCode,
			contentType,
			preview,
		)
	}

	return resp, nil
}

func looksLikeJSONBody(body []byte) bool {
	trimmed := strings.TrimSpace(string(body))
	return strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[")
}

func responsePreview(body []byte) string {
	text := string(bytes.ToValidUTF8(body, []byte{}))
	text = strings.TrimSpace(text)
	if text == "" {
		return "<empty>"
	}
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > replicateErrorPreviewLimit {
		return text[:replicateErrorPreviewLimit] + "..."
	}
	return text
}
