package inference

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

const (
	segmentationDownloadTimeout = 30 * time.Second
	// resultMaxBytes limits a file that a model host made.
	resultMaxBytes = 128 * 1024 * 1024
)

// replicateSegmentationConfig says where the model's output has its result.
type replicateSegmentationConfig struct {
	ResultPath      string `json:"result_path"`
	ResultSource    string `json:"result_source"`
	OutputImagePath string `json:"output_image_path"`
}

type replicateSegmenter struct {
	model  *replicateModel
	config replicateSegmentationConfig
}

func newReplicateSegmenter(model *dbmodels.Model) (Segmenter, error) {
	var config replicateSegmentationConfig
	if err := decodeConfig(model, &config); err != nil {
		return nil, err
	}
	runner, err := newReplicateModel(model, replicateDefaultTimeout)
	if err != nil {
		return nil, err
	}
	return &replicateSegmenter{model: runner, config: config}, nil
}

func (s *replicateSegmenter) Segment(ctx context.Context, image Image, params map[string]any) (*Segmentation, CallInfo, error) {
	return segmentOnReplicate(ctx, s.model, image, params, s.segmentation)
}

// segmentOnReplicate runs a model and turns its output into a segmentation. What
// read cannot use is an invalid answer, unless read names another reason.
func segmentOnReplicate(ctx context.Context, model *replicateModel, image Image, params map[string]any, read func(context.Context, any) (*Segmentation, error)) (*Segmentation, CallInfo, error) {
	output, input, info, err := model.runOnImage(ctx, image, params)
	if err != nil {
		return nil, info, err
	}
	segmentation, err := read(ctx, output)
	if err != nil {
		if errors.As(err, new(*callError)) {
			return nil, info, err
		}
		return nil, info, InvalidAnswer(err)
	}
	segmentation.Input = input
	return segmentation, info, nil
}

// segmentation reads the model's output and downloads what it links to.
func (s *replicateSegmenter) segmentation(ctx context.Context, output any) (*Segmentation, error) {
	result, err := resolveSegmentationResult(ctx, output, s.config)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve segmentation result: %w", err)
	}
	segmentation := &Segmentation{Result: result, Findings: annotationFindings(result)}
	if strings.TrimSpace(s.config.OutputImagePath) == "" {
		return segmentation, nil
	}
	overlayURL, err := extractStringByPath(output, s.config.OutputImagePath)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve segmentation output image: %w", err)
	}
	if overlayURL == "" {
		return segmentation, nil
	}
	segmentation.Overlay, err = downloadOverlay(ctx, overlayURL)
	return segmentation, err
}

func downloadOverlay(ctx context.Context, link string) (*OverlayImage, error) {
	data, contentType, err := downloadURL(ctx, link, resultMaxBytes)
	if err != nil {
		return nil, fmt.Errorf("failed to download segmented image: %w", err)
	}
	return &OverlayImage{Data: data, ContentType: contentType}, nil
}

func extractValueByPath(payload any, path string) (any, error) {
	trimmedPath := strings.TrimSpace(path)
	if trimmedPath == "" || trimmedPath == "$" {
		return payload, nil
	}

	current := payload
	for _, part := range strings.Split(trimmedPath, ".") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}

		object, ok := current.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("path %q expected object, got %T", trimmedPath, current)
		}

		next, exists := object[part]
		if !exists {
			return nil, fmt.Errorf("path %q missing key %q", trimmedPath, part)
		}
		current = next
	}

	return current, nil
}

func extractStringByPath(payload any, path string) (string, error) {
	value, err := extractValueByPath(payload, path)
	if err != nil {
		return "", err
	}

	text, ok := value.(string)
	if !ok {
		return "", fmt.Errorf("path %q is not a string: %T", path, value)
	}
	return strings.TrimSpace(text), nil
}

func resolveSegmentationResult(ctx context.Context, rawOutput any, cfg replicateSegmentationConfig) (any, error) {
	value, err := extractValueByPath(rawOutput, cfg.ResultPath)
	if err != nil {
		return nil, err
	}

	switch strings.ToLower(strings.TrimSpace(cfg.ResultSource)) {
	case "", "raw":
		return value, nil
	case "url_json":
		resultURL, ok := value.(string)
		if !ok {
			return nil, fmt.Errorf("result path %q is not a string url: %T", cfg.ResultPath, value)
		}
		body, _, err := downloadURL(ctx, resultURL, resultMaxBytes)
		if err != nil {
			return nil, fmt.Errorf("failed to download segmentation json: %w", err)
		}
		var parsed any
		if err := json.Unmarshal(body, &parsed); err != nil {
			return nil, fmt.Errorf("failed to parse segmentation json: %w", err)
		}
		return parsed, nil
	default:
		return nil, fmt.Errorf("unsupported segmentation result_source %q", cfg.ResultSource)
	}
}

// downloadURL gets a part of the result that the model's output links to.
func downloadURL(ctx context.Context, rawURL string, maxBytes int64) ([]byte, string, error) {
	var data []byte
	contentType, err := readURL(ctx, rawURL, segmentationDownloadTimeout, maxBytes, func(body io.Reader) (err error) {
		data, err = io.ReadAll(body)
		return err
	})
	if err != nil {
		return nil, "", err
	}
	return data, contentType, nil
}

// readURL gives read the body of a part of the result, without holding it. An
// error of read itself comes back as it is; every other one says that the part is
// not available.
func readURL(ctx context.Context, rawURL string, timeout time.Duration, maxBytes int64, read func(io.Reader) error) (string, error) {
	unavailable := func(err error) error { return &callError{codeResultUnavailable, err} }
	requestCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, strings.TrimSpace(rawURL), nil)
	if err != nil {
		return "", unavailable(fmt.Errorf("failed to build download request: %w", s3.DownloadError(rawURL, err)))
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", unavailable(fmt.Errorf("failed to download %w", s3.DownloadError(rawURL, err)))
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", unavailable(fmt.Errorf("failed to download %w", s3.DownloadError(rawURL, fmt.Errorf("status=%d", resp.StatusCode))))
	}

	body := &limitedBody{body: resp.Body, left: maxBytes}
	err = read(body)
	switch {
	case body.tooLarge:
		return "", unavailable(fmt.Errorf("download exceeded max bytes (%d)", maxBytes))
	case body.err != nil:
		return "", unavailable(fmt.Errorf("failed to read download body %w", s3.DownloadError(rawURL, body.err)))
	case err != nil:
		return "", err
	}
	return resp.Header.Get("Content-Type"), nil
}

// limitedBody fails after its limit, and remembers why reading stopped, so that a
// broken download is not taken for a wrong answer.
type limitedBody struct {
	body     io.Reader
	left     int64
	tooLarge bool
	err      error
}

func (b *limitedBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	if b.left -= int64(n); b.left < 0 {
		b.tooLarge = true
		return 0, errors.New("the body is too large")
	}
	if err != nil && err != io.EOF {
		b.err = err
	}
	return n, err
}
