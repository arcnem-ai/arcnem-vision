package clients

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

// Limits shared by every decision adapter.
const (
	decisionTimeout          = 60 * time.Second
	decisionMaxResponseBytes = 16 * 1024 * 1024
)

// DecisionAPIError is a non-2xx provider response. Its text carries the
// status and the provider error code only.
type DecisionAPIError struct {
	HTTPStatusCode int
	Code           string
}

func (e *DecisionAPIError) Error() string {
	if e.Code == "" {
		return fmt.Sprintf("decision request failed (status=%d)", e.HTTPStatusCode)
	}
	return fmt.Sprintf("decision request failed (status=%d code=%s)", e.HTTPStatusCode, e.Code)
}

func (e *DecisionAPIError) httpStatus() int   { return e.HTTPStatusCode }
func (e *DecisionAPIError) errorCode() string { return e.Code }
func (e *DecisionAPIError) hint() string      { return "" }

// DecisionResponseError is a 2xx response the adapter could not map. Reason
// is a fixed short text and never includes body content.
type DecisionResponseError struct {
	Reason string
}

func (e *DecisionResponseError) Error() string {
	return "decision response could not be read: " + e.Reason
}

// DecisionInputError is an input that the provider cannot take. The adapter
// finds it before it sends anything. Reason never includes input content.
type DecisionInputError struct {
	Reason string
}

func (e *DecisionInputError) Error() string {
	return "decision input cannot be sent: " + e.Reason
}

// postDecision sends one JSON request and returns the body of a 2xx response.
// Any other status becomes the error that failure returns. The headers hold the
// provider's authorization.
func postDecision(
	ctx context.Context,
	client *http.Client,
	url string,
	headers map[string]string,
	body []byte,
	failure func(status int, body []byte) error,
) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("decision request could not be created")
	}
	request.Header.Set("Content-Type", "application/json")
	for name, value := range headers {
		request.Header.Set(name, value)
	}

	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, decisionMaxResponseBytes))
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return nil, failure(response.StatusCode, responseBody)
	}
	return responseBody, nil
}

func bearerHeader(apiKey string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + apiKey}
}

func sanitizeDecisionErrorCode(code string) string {
	if len(code) > 64 {
		return ""
	}
	for _, r := range code {
		if !(r == '_' || r == '-' || r == '.' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')) {
			return ""
		}
	}
	return code
}
