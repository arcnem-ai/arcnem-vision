package inference

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
)

// The Gemini API's embedContent, read on 2026-12-25 from
// https://ai.google.dev/gemini-api/docs/embeddings:
//
//   - All parts of one content give one vector, so each call has one part.
//   - gemini-embedding-2 has no task_type. The task is a prefix of the text, and an
//     image has none.
//   - It scales a shortened vector to length 1 itself.
//   - It reads PNG and JPEG, and 8,192 tokens.
//   - The answer names no request.
const (
	googleModelsURL        = "https://generativelanguage.googleapis.com/v1beta/models/"
	googleEmbeddingTimeout = 90 * time.Second
	// googleImageMaxBytes becomes 10 MB of base64. The page names no limit for
	// embedContent; Google's other pages name 20 MB for a request.
	googleImageMaxBytes = 7_500_000
	// googleTextPrefix is Google's form for comparing texts with each other. It is a
	// part of every stored vector: with another one, all must be computed again.
	googleTextPrefix = "task: sentence similarity | query: "
)

type googleEmbedder struct {
	client     *hostClient
	url        string
	dimensions int32
	config     callConfig
}

func newGoogleEmbedder(model *dbmodels.Model) (Embedder, error) {
	config, err := readCallConfig(model, googleEmbeddingTimeout)
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(model.Name)
	if name == "" || strings.ContainsAny(name, "/:") {
		return nil, fmt.Errorf("invalid Google model name %q", model.Name)
	}
	if model.EmbeddingDim == nil {
		return nil, fmt.Errorf("model %s has no embedding_dim", modelLabel(model))
	}
	client, err := newGoogleClient()
	if err != nil {
		return nil, err
	}
	return &googleEmbedder{
		client:     client,
		url:        googleModelsURL + url.PathEscape(name) + ":embedContent",
		dimensions: *model.EmbeddingDim,
		config:     config,
	}, nil
}

// newGoogleClient reads the key when a call needs it, so the service starts
// without one.
func newGoogleClient() (*hostClient, error) {
	key := strings.TrimSpace(os.Getenv("GEMINI_API_KEY"))
	if key == "" {
		return nil, errors.New("GEMINI_API_KEY is not set on the MCP service; the embedding models of Google need it")
	}
	return &hostClient{
		name:      "google",
		provider:  providers.Google,
		header:    map[string]string{"x-goog-api-key": key},
		status:    googleStatus,
		detail:    googleDetail,
		askedWait: func(body []byte) time.Duration { return readGoogleError(body).wait },
		http: &http.Client{
			Transport: http.DefaultTransport,
			// Go would send the key's header to whatever host a redirect names.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

func (e *googleEmbedder) EmbedImage(ctx context.Context, image Image) ([]float64, CallInfo, error) {
	mimeType := http.DetectContentType(image.Data)
	prepared, err := imageutil.PrepareImageBytes(image.Data, mimeType, imageutil.PrepareOptions{
		MaxBytes:     googleImageMaxBytes,
		MaxDimension: imageMaxDimension,
		Reencode:     mimeType != "image/png" && mimeType != "image/jpeg",
	})
	if err != nil {
		return nil, CallInfo{}, &callError{codeInvalidInput, fmt.Errorf("the image cannot be made a JPEG for Google: %w", err)}
	}
	return e.embed(ctx, "image_token", map[string]any{"inline_data": map[string]any{
		"mime_type": prepared.MIMEType,
		"data":      base64.StdEncoding.EncodeToString(prepared.Data),
	}})
}

func (e *googleEmbedder) EmbedText(ctx context.Context, text string) ([]float64, CallInfo, error) {
	return e.embed(ctx, "text_token", map[string]any{"text": googleTextPrefix + text})
}

// embed asks for the vector of one part. unit is what Google bills: a token of an
// image and one of a text have different prices.
func (e *googleEmbedder) embed(ctx context.Context, unit string, part map[string]any) ([]float64, CallInfo, error) {
	body, err := json.Marshal(map[string]any{
		"content":               map[string]any{"parts": []any{part}},
		"output_dimensionality": e.dimensions,
	})
	if err != nil {
		return nil, CallInfo{}, fmt.Errorf("failed to marshal the google request: %w", err)
	}
	return withinTimeout(ctx, e.config.timeout, "google", func(ctx context.Context, info *CallInfo) ([]float64, error) {
		answer, err := e.client.fetch(ctx, info, hostRequest{method: http.MethodPost, url: e.url, body: body})
		if err != nil {
			return nil, err
		}
		var output struct {
			Embedding struct {
				Values []float64 `json:"values"`
			} `json:"embedding"`
			Usage struct {
				Tokens float64 `json:"promptTokenCount"`
			} `json:"usageMetadata"`
		}
		// The error of encoding/json can quote the body.
		if json.Unmarshal(answer.body, &output) != nil {
			return nil, InvalidAnswer(errors.New("google's answer is not in the known form"))
		}
		if output.Usage.Tokens > 0 {
			e.config.bill(info, unit, output.Usage.Tokens)
		}
		if len(output.Embedding.Values) == 0 {
			return nil, InvalidAnswer(errors.New("google's answer has no embedding"))
		}
		return output.Embedding.Values, nil
	})
}

// googleError is what we read of an error answer: its name and the wait it asks
// for. Its text can repeat the input, so it is left out.
type googleError struct {
	name string
	wait time.Duration
}

var googleErrorName = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)

func readGoogleError(body []byte) (failure googleError) {
	var answer struct {
		Error struct {
			Status  string `json:"status"`
			Details []struct {
				Reason     string `json:"reason"`
				RetryDelay string `json:"retryDelay"`
			} `json:"details"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &answer)
	failure.name = answer.Error.Status
	for _, detail := range answer.Error.Details {
		if detail.Reason != "" {
			failure.name = detail.Reason
		}
		if wait, err := time.ParseDuration(detail.RetryDelay); err == nil {
			failure.wait = max(0, wait)
		}
	}
	if !googleErrorName.MatchString(failure.name) {
		failure.name = ""
	}
	return failure
}

// googleStatus is 401 for a wrong key, which Google answers with a 400.
func googleStatus(status int, body []byte) int {
	if readGoogleError(body).name == "API_KEY_INVALID" {
		return http.StatusUnauthorized
	}
	return status
}

func googleDetail(status int, body []byte) string {
	switch status {
	case http.StatusUnauthorized:
		return "the provider refused the key in GEMINI_API_KEY"
	case http.StatusForbidden:
		return "Google does not allow this request with the key in GEMINI_API_KEY; check the key and its project in Google AI Studio"
	}
	if name := readGoogleError(body).name; name != "" {
		return name
	}
	return "no details"
}
