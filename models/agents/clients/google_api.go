package clients

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/imageutil"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
)

// What the Interactions and Decisions APIs of Google share.

const (
	googleBaseURL = "https://generativelanguage.googleapis.com"

	// Google's pages name 20 MB and 100 MB as the limit of a request. 10 MB of
	// base64 text per image stays under both.
	googleImageMaxBytes = 7_500_000
)

// googleHTTPClient does not follow redirects: Go would send the key's header to
// whatever host they name. The redirect becomes an error answer.
func googleHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Transport:     retry.Transport{},
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func googleHeaders(apiKey string) map[string]string {
	return map[string]string{"x-goog-api-key": apiKey}
}

// GoogleAPIError is an error answer from Google. It holds no provider text,
// which can repeat the input.
type GoogleAPIError struct {
	HTTPStatusCode int
	Code           string
	// retryDelay is the wait that the error asks for, or 0.
	retryDelay time.Duration
}

func (e *GoogleAPIError) Error() string {
	return fmt.Sprintf("Google request failed (status=%d code=%s)", e.HTTPStatusCode, e.Code)
}

func (e *GoogleAPIError) httpStatus() int   { return e.HTTPStatusCode }
func (e *GoogleAPIError) errorCode() string { return e.Code }

func (e *GoogleAPIError) hint() string {
	key := providers.KeySettings[enums.ModelProviderGoogle]
	switch {
	case e.HTTPStatusCode == http.StatusPaymentRequired:
		return "the Google account of " + key + " has no credit left"
	case e.HTTPStatusCode == http.StatusForbidden:
		return "Google does not allow this request with the key in " + key + "; check the key and its project in Google AI Studio"
	case e.Code == "quota_exceeded":
		return "the daily Google quota of " + key + " is used up"
	}
	return ""
}

type googleError struct {
	// Code is a name such as "safety", or a number in the older error format,
	// where Status has the name.
	Code    any    `json:"code"`
	Status  string `json:"status"`
	Details []struct {
		Reason string `json:"reason"`
		// RetryDelay is seconds, such as "34.07s", in a google.rpc.RetryInfo.
		RetryDelay string `json:"retryDelay"`
	} `json:"details"`
}

func (e googleError) retryDelay() time.Duration {
	for _, detail := range e.Details {
		if delay, err := time.ParseDuration(detail.RetryDelay); err == nil {
			return max(0, delay)
		}
	}
	return 0
}

func (e googleError) name() string {
	for _, detail := range e.Details {
		if detail.Reason != "" {
			return sanitizeDecisionErrorCode(detail.Reason)
		}
	}
	if code, ok := e.Code.(string); ok {
		return sanitizeDecisionErrorCode(code)
	}
	return sanitizeDecisionErrorCode(strings.ToLower(e.Status))
}

// googleErrorStatuses gives the HTTP status of an error inside a 200 response.
var googleErrorStatuses = map[string]int{
	"authentication":      http.StatusUnauthorized,
	"payment_required":    http.StatusPaymentRequired,
	"permission_denied":   http.StatusForbidden,
	"not_found":           http.StatusNotFound,
	"model_not_found":     http.StatusNotFound,
	"rate_limit_exceeded": http.StatusTooManyRequests,
	"quota_exceeded":      http.StatusTooManyRequests,
	"too_many_requests":   http.StatusTooManyRequests,
	"api_error":           http.StatusInternalServerError,
	"service_unavailable": http.StatusServiceUnavailable,
	"deadline_exceeded":   http.StatusGatewayTimeout,
}

// googleBlockedCodes say that a filter stopped the request or the answer. The
// API has the same list in server/packages/api/src/lib/google.ts.
var googleBlockedCodes = []string{
	"safety", "recitation", "language", "prohibited_content", "spii", "blocklist",
	"image_safety", "image_prohibited_content", "image_recitation", "image_other",
	"content_blocked",
}

// googleInvalidAnswerCodes say that the model wrote something unusable.
var googleInvalidAnswerCodes = []string{
	"malformed_function_call", "malformed_tool_call", "unexpected_tool_call",
	"no_image", "too_many_tool_calls", "missing_thought_signature",
}

// googleFailure maps the body of an error status.
func googleFailure(status int, body []byte) error {
	type envelope struct {
		Error googleError `json:"error"`
	}
	var decoded envelope
	// The Interactions API puts some errors in a list with one entry.
	if trimmed := bytes.TrimSpace(body); bytes.HasPrefix(trimmed, []byte("[")) {
		var list []envelope
		if json.Unmarshal(trimmed, &list) == nil && len(list) > 0 {
			decoded = list[0]
		}
	} else {
		_ = json.Unmarshal(trimmed, &decoded)
	}
	return googleErrorFor(status, decoded.Error)
}

// googleErrorFor maps one error. status is 0 for an error in a 200 response.
func googleErrorFor(status int, failure googleError) error {
	name := failure.name()
	if slices.Contains(googleBlockedCodes, name) {
		return &ModelResponseError{Status: modelResponseRefused, Message: "Google blocked the request or the answer"}
	}
	if slices.Contains(googleInvalidAnswerCodes, name) {
		return &ModelResponseError{Status: modelResponseInvalid, Message: "Gemini returned an unusable answer"}
	}
	if name == "API_KEY_INVALID" {
		// Google answers a wrong key with a 400.
		status = http.StatusUnauthorized
	}
	if status == 0 {
		status = http.StatusBadRequest
		if known, ok := googleErrorStatuses[name]; ok {
			status = known
		} else if name == "" {
			status = http.StatusBadGateway
		}
	}
	return &GoogleAPIError{HTTPStatusCode: status, Code: name, retryDelay: failure.retryDelay()}
}

type googleContent struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MIMEType string `json:"mime_type,omitempty"`
}

func googleText(text string) googleContent { return googleContent{Type: "text", Text: text} }

// googleImage turns a data URL into an image block. The error is a sentence
// about the image that holds nothing from it.
func googleImage(dataURL string) (googleContent, error) {
	header, encoded, found := strings.Cut(strings.TrimPrefix(dataURL, "data:"), ",")
	mediaType, isBase64 := strings.CutSuffix(header, ";base64")
	if !strings.HasPrefix(dataURL, "data:") || !found || !isBase64 {
		return googleContent{}, fmt.Errorf("Gemini images must be base64 data URLs")
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return googleContent{}, fmt.Errorf("the image is not valid base64")
	}
	// The bytes decide the format where they can; Google refuses a wrong type.
	if detected := http.DetectContentType(data); strings.HasPrefix(detected, "image/") {
		mediaType = detected
	}
	prepared, err := imageutil.PrepareImageBytes(data, mediaType, imageutil.PrepareOptions{
		MaxBytes: googleImageMaxBytes,
		// Google's image guide does not list GIF.
		Reencode: mediaType == "image/gif",
	})
	if err != nil {
		return googleContent{}, fmt.Errorf("the image could not be fitted to Gemini's limits")
	}
	mediaType = prepared.MIMEType
	if mediaType == "image/jpg" {
		mediaType = "image/jpeg"
	}
	switch mediaType {
	case "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif":
	default:
		return googleContent{}, fmt.Errorf("Gemini accepts JPEG, PNG, GIF, WebP, HEIC and HEIF images only")
	}
	return googleContent{Type: "image", Data: base64.StdEncoding.EncodeToString(prepared.Data), MIMEType: mediaType}, nil
}
