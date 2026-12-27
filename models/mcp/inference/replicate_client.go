package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/replicate/replicate-go"
)

const (
	replicateAPIURL                 = "https://api.replicate.com/v1"
	replicatePredictionTimeout      = 3 * time.Minute
	replicatePreferWaitSeconds      = "60"
	replicatePredictionPollInterval = 1500 * time.Millisecond
	replicateFileCleanupTimeout     = 10 * time.Second
)

// replicateClient is the one way to Replicate: files through the SDK and
// predictions through its HTTP API, with the same token and transport.
type replicateClient struct {
	token string
	http  *http.Client
	files *replicate.Client
}

// newReplicateClient reads the token when a call needs it, so the service
// starts without one.
func newReplicateClient() (*replicateClient, error) {
	token := strings.TrimSpace(os.Getenv("REPLICATE_API_TOKEN"))
	if token == "" {
		return nil, errors.New("REPLICATE_API_TOKEN is not set on the MCP service; image and description embeddings, OCR and segmentation run on Replicate, and a chat provider's key cannot replace it")
	}
	httpClient := &http.Client{
		Transport: &replicateDiagnosticTransport{base: http.DefaultTransport},
	}
	files, err := replicate.NewClient(
		replicate.WithToken(token),
		replicate.WithBaseURL(replicateAPIURL),
		replicate.WithHTTPClient(httpClient),
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create replicate client: %w", err)
	}
	return &replicateClient{token: token, http: httpClient, files: files}, nil
}

// uploadImage stores the image at Replicate and returns its link there and a
// function that deletes it.
func (c *replicateClient) uploadImage(ctx context.Context, image Image) (string, func(), error) {
	file, err := c.files.CreateFileFromBytes(ctx, image.Data, &replicate.CreateFileOptions{
		Filename:    image.Name + ".jpg",
		ContentType: image.MIMEType,
	})
	if err != nil {
		return "", nil, fmt.Errorf("failed to upload the image to replicate: %w", err)
	}
	if file == nil {
		return "", nil, errors.New("failed to upload the image to replicate: empty file response")
	}
	remove := func() {
		if file.ID == "" {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), replicateFileCleanupTimeout)
		defer cancel()
		if err := c.files.DeleteFile(cleanupCtx, file.ID); err != nil {
			log.Printf("replicate image cleanup failed name=%s file_id=%s err=%v", image.Name, file.ID, err)
		}
	}
	fileURL := strings.TrimSpace(file.URLs["get"])
	if fileURL == "" {
		remove()
		return "", nil, errors.New("replicate returned no link for the uploaded image")
	}
	return fileURL, remove, nil
}

// replicateModel runs one model row. The input fields are in its config.
type replicateModel struct {
	client        *replicateClient
	predictionURL string
	timeout       time.Duration
	imageField    string
	inputDefaults map[string]any
}

func newReplicateModel(model *dbmodels.Model, timeout time.Duration) (*replicateModel, error) {
	var config struct {
		InputImageField string         `json:"input_image_field"`
		InputDefaults   map[string]any `json:"input_defaults"`
	}
	if err := decodeConfig(model, &config); err != nil {
		return nil, err
	}
	owner, slug, err := splitReplicateModelName(model.Name)
	if err != nil {
		return nil, err
	}
	predictionURL := replicateAPIURL + "/models/" + url.PathEscape(owner) + "/" + url.PathEscape(slug)
	// A model without a version is one of Replicate's official models.
	if version := strings.TrimSpace(model.Version); version != "" {
		predictionURL += "/versions/" + url.PathEscape(version)
	}
	client, err := newReplicateClient()
	if err != nil {
		return nil, err
	}
	imageField := config.InputImageField
	if strings.TrimSpace(imageField) == "" {
		imageField = "image"
	}
	return &replicateModel{
		client:        client,
		predictionURL: predictionURL + "/predictions",
		timeout:       timeout,
		imageField:    imageField,
		inputDefaults: config.InputDefaults,
	}, nil
}

// runOnImage uploads the image, runs the model and deletes the upload. It also
// returns the input that the model got, without the image.
func (m *replicateModel) runOnImage(ctx context.Context, image Image, params map[string]any) (any, map[string]any, error) {
	fileURL, removeFile, err := m.client.uploadImage(ctx, image)
	if err != nil {
		return nil, nil, err
	}
	defer removeFile()

	input := make(map[string]any, len(m.inputDefaults)+len(params)+1)
	maps.Copy(input, m.inputDefaults)
	maps.Copy(input, params)
	input[m.imageField] = fileURL
	output, err := m.run(ctx, input)
	if err != nil {
		return nil, nil, err
	}
	delete(input, m.imageField)
	return output, input, nil
}

func (m *replicateModel) run(ctx context.Context, input map[string]any) (any, error) {
	runCtx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()

	body, err := json.Marshal(map[string]any{"input": input})
	if err != nil {
		return nil, fmt.Errorf("failed to marshal replicate request: %w", err)
	}
	payload, err := m.client.doJSON(runCtx, http.MethodPost, m.predictionURL, body, replicatePreferWaitSeconds)
	if err != nil {
		return nil, err
	}
	payload, err = m.client.wait(runCtx, payload)
	if err != nil {
		return nil, err
	}
	output, ok := payload["output"]
	if !ok {
		return nil, errors.New("replicate response missing output")
	}
	return output, nil
}

func (c *replicateClient) wait(ctx context.Context, payload map[string]any) (map[string]any, error) {
	for {
		if errVal, hasErr := payload["error"]; hasErr && errVal != nil {
			return nil, fmt.Errorf("replicate prediction error: %s", asString(errVal))
		}

		status := strings.TrimSpace(asString(payload["status"]))
		switch status {
		case "", "succeeded":
			return payload, nil
		case "starting", "processing", "queued":
			pollURL := c.pollURL(payload)
			if pollURL == "" {
				return nil, fmt.Errorf("replicate prediction status=%q but response is missing a poll url", status)
			}

			select {
			case <-ctx.Done():
				return nil, fmt.Errorf("replicate prediction polling timed out while status=%q: %w", status, ctx.Err())
			case <-time.After(replicatePredictionPollInterval):
			}

			nextPayload, err := c.doJSON(ctx, http.MethodGet, pollURL, nil, "")
			if err != nil {
				return nil, err
			}
			payload = nextPayload
		case "failed", "canceled", "cancelled":
			if errVal, hasErr := payload["error"]; hasErr && errVal != nil {
				return nil, fmt.Errorf(
					"replicate prediction %s: %s",
					status,
					asString(errVal),
				)
			}
			return nil, fmt.Errorf("replicate prediction did not succeed status=%q", status)
		default:
			return nil, fmt.Errorf("replicate prediction did not succeed status=%q", status)
		}
	}
}

func (c *replicateClient) doJSON(
	ctx context.Context,
	method string,
	requestURL string,
	body []byte,
	preferWaitSeconds string,
) (map[string]any, error) {
	var requestBody io.Reader
	if len(body) > 0 {
		requestBody = bytes.NewReader(body)
	}

	req, err := http.NewRequestWithContext(ctx, method, requestURL, requestBody)
	if err != nil {
		return nil, fmt.Errorf("failed to build replicate request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	if preferWaitSeconds != "" {
		req.Header.Set("Prefer", "wait="+preferWaitSeconds)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("replicate request failed: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read replicate response body: %w", err)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("replicate request failed status=%d body=%s", resp.StatusCode, responsePreview(respBody))
	}

	var payload map[string]any
	if err := json.Unmarshal(respBody, &payload); err != nil {
		return nil, fmt.Errorf("replicate returned non-json success status=%d body=%s: %w", resp.StatusCode, responsePreview(respBody), err)
	}

	return payload, nil
}

func (c *replicateClient) pollURL(payload map[string]any) string {
	if urls, ok := payload["urls"].(map[string]any); ok {
		if getURL := strings.TrimSpace(asString(urls["get"])); getURL != "" {
			return getURL
		}
	}

	predictionID := strings.TrimSpace(asString(payload["id"]))
	if predictionID == "" {
		return ""
	}

	return replicateAPIURL + "/predictions/" + url.PathEscape(predictionID)
}

func asString(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}

func splitReplicateModelName(modelName string) (string, string, error) {
	parts := strings.Split(strings.TrimSpace(modelName), "/")
	if len(parts) != 2 {
		return "", "", fmt.Errorf("invalid replicate model name %q", modelName)
	}
	if strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
		return "", "", fmt.Errorf("invalid replicate model name %q", modelName)
	}
	return parts[0], parts[1], nil
}
