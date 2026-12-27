package clients

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/sashabaranov/go-openai"
	"github.com/tmc/langchaingo/llms"
)

// providerRetry is the rule for every model and decision provider.
var providerRetry = retry.Default

type executionIDContextKey struct{}

type providerCallMetadata struct {
	node      string
	provider  string
	modelName string
}

type retryingModel struct {
	model llms.Model
	providerCallMetadata
}

type providerCallError struct {
	status string
	// hint is a fixed sentence that says what a person can correct. It names
	// settings and never holds a key or the provider's own text.
	hint string
	// failure is the reason that a person can act on, or nil.
	failure *providers.Failure
}

func (e *providerCallError) ProviderFailure() *providers.Failure { return e.failure }

func (e *providerCallError) Error() string {
	if e.hint != "" {
		return fmt.Sprintf("provider request failed (status=%s): %s", e.status, e.hint)
	}
	return fmt.Sprintf("provider request failed (status=%s)", e.status)
}

// providerFailure is an error answer of a provider that is called without an SDK.
type providerFailure interface {
	error
	httpStatus() int
	// errorCode is sanitized, and hint is a fixed sentence or empty. Neither
	// holds the provider's own text.
	errorCode() string
	hint() string
}

// ContextWithExecutionID attaches the workflow run identity used by provider diagnostics.
func ContextWithExecutionID(ctx context.Context, executionID string) context.Context {
	return context.WithValue(ctx, executionIDContextKey{}, executionID)
}

// WithProviderRetry adds bounded transient retries and content-safe diagnostics to
// a model, and keeps storage links out of what the model reads.
func WithProviderRetry(model llms.Model, node string, provider string, modelName string) llms.Model {
	return &retryingModel{
		model:                model,
		providerCallMetadata: providerCallMetadata{node: node, provider: provider, modelName: modelName},
	}
}

func (m *retryingModel) GenerateContent(
	ctx context.Context,
	messages []llms.MessageContent,
	options ...llms.CallOption,
) (*llms.ContentResponse, error) {
	// Every node's request passes here, so no text or tool result can take a
	// storage link to a provider.
	messages = withoutStorageLinks(messages)
	requestBytes, requestHash := messageFingerprint(messages)
	return runProviderCall(ctx, m.providerCallMetadata, requestBytes, requestHash, func(ctx context.Context) (*llms.ContentResponse, error) {
		return m.model.GenerateContent(ctx, messages, options...)
	})
}

func (m *retryingModel) Call(
	ctx context.Context,
	prompt string,
	options ...llms.CallOption,
) (string, error) {
	prompt = s3.RemoveLinks(prompt)
	hash := sha256.Sum256([]byte(prompt))
	return runProviderCall(ctx, m.providerCallMetadata, len(prompt), fmt.Sprintf("%x", hash), func(ctx context.Context) (string, error) {
		return m.model.Call(ctx, prompt, options...)
	})
}

func (m *retryingModel) SupportsReasoning() bool {
	reasoningModel, ok := m.model.(llms.ReasoningModel)
	return ok && reasoningModel.SupportsReasoning()
}

func runProviderCall[T any](
	ctx context.Context,
	model providerCallMetadata,
	requestBytes int,
	requestHash string,
	call func(context.Context) (T, error),
) (T, error) {
	var zero T
	executionID, _ := ctx.Value(executionIDContextKey{}).(string)

	for attempt := 1; ; attempt++ {
		startedAt := time.Now()
		callCtx, askedWait := retry.WithAskedWait(ctx)
		result, err := call(callCtx)
		status, retryable := classifyProviderError(ctx, err)
		log.Printf(
			"provider request execution=%q node=%q provider=%q model=%q attempt=%d max_attempts=%d status=%q%s latency_ms=%d request_bytes=%d request_sha256=%s",
			diagnosticValue(executionID),
			diagnosticValue(model.node),
			diagnosticValue(model.provider),
			diagnosticValue(model.modelName),
			attempt,
			providerRetry.Attempts,
			status,
			errorCodeField(err),
			time.Since(startedAt).Milliseconds(),
			requestBytes,
			requestHash,
		)
		if err == nil {
			return result, nil
		}
		if retryable {
			if providerRetry.Wait(ctx, attempt, max(askedWait(), waitInAnswer(err))) {
				continue
			}
			if ctx.Err() != nil {
				// The wait was cut off, so the last answer is not why the call ends.
				status, _ = classifyProviderError(ctx, ctx.Err())
				return zero, &providerCallError{status: status}
			}
		}
		callErr := &providerCallError{status: status, failure: explainProviderError(model.provider, status, err)}
		if status == strconv.Itoa(http.StatusUnauthorized) {
			callErr.hint = "the provider refused the key in " + providers.KeySettings[model.provider]
		}
		var failure providerFailure
		if errors.As(err, &failure) && callErr.hint == "" {
			callErr.hint = failure.hint()
		}
		return zero, callErr
	}
}

// explainProviderError reads what each client keeps of an error answer. status is
// the one that classifyProviderError gave.
func explainProviderError(provider string, status string, err error) *providers.Failure {
	if status == "transport_error" {
		return providers.Explain(provider, providers.Answer{})
	}
	answer := providers.Answer{Status: providerHTTPStatus(err)}
	if answer.Status == 0 {
		return nil
	}
	var openAIErr *openai.APIError
	var requestErr *openai.RequestError
	var anthropicErr *anthropic.Error
	var failure providerFailure
	switch {
	case errors.As(err, &openAIErr):
		answer.Code, _ = openAIErr.Code.(string)
		answer.Text = openAIErr.Message
	case errors.As(err, &requestErr):
		answer.Text = string(requestErr.Body)
	case errors.As(err, &anthropicErr):
		answer.Code = cmp.Or(anthropicErr.Details.ErrorCode, string(anthropicErr.Type()))
		answer.Text = anthropicErr.Message
	case errors.As(err, &failure):
		answer.Code = failure.errorCode()
	}
	var openRouterErr *OpenRouterError
	if errors.As(err, &openRouterErr) && openRouterErr.limitSource != "" {
		// A limit that a person set on the key or the account, also as a 403.
		answer.Status = http.StatusPaymentRequired
	}
	return providers.Explain(provider, answer)
}

// waitInAnswer is the wait that a provider asks for in the body of its error
// and not in a header.
func waitInAnswer(err error) time.Duration {
	var failure *GoogleAPIError
	if errors.As(err, &failure) {
		return failure.retryDelay
	}
	return 0
}

// quotaUsedUp says that a 429 is about credit or a daily quota. No wait that a
// run can afford helps.
func quotaUsedUp(err error) bool {
	var code string
	var apiErr *openai.APIError
	var failure providerFailure
	if errors.As(err, &apiErr) {
		code, _ = apiErr.Code.(string)
	} else if errors.As(err, &failure) {
		code = failure.errorCode()
	}
	return code == "insufficient_quota" || code == "quota_exceeded"
}

// errorCodeField is the log field for a provider's error code. The adapter
// sanitized the code, so it never holds a message or input content.
func errorCodeField(err error) string {
	var failure providerFailure
	if !errors.As(err, &failure) || failure.errorCode() == "" {
		return ""
	}
	return fmt.Sprintf(" code=%q", failure.errorCode())
}

type retryingDecider struct {
	decider Decider
	providerCallMetadata
}

// WithDeciderRetry adds the same bounded retries and content-safe diagnostics
// as WithProviderRetry. An input the provider cannot take and a response mapping
// failure stay readable; every other final failure is reduced to its status. The
// provider's error code goes to the log only.
func WithDeciderRetry(decider Decider, node string, provider string, modelName string) Decider {
	return &retryingDecider{
		decider:              decider,
		providerCallMetadata: providerCallMetadata{node: node, provider: provider, modelName: modelName},
	}
}

func (d *retryingDecider) Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error) {
	request.Instructions = s3.RemoveLinks(request.Instructions)
	request.Text = s3.RemoveLinks(request.Text)
	if request.JSON != nil {
		request.JSON = json.RawMessage(s3.RemoveLinks(string(request.JSON)))
	}
	requestBytes, requestHash := decisionFingerprint(request)
	var lastErr error
	result, err := runProviderCall(ctx, d.providerCallMetadata, requestBytes, requestHash, func(ctx context.Context) (*DecisionResult, error) {
		result, err := d.decider.Decide(ctx, request)
		lastErr = err
		return result, err
	})
	if err != nil {
		var responseErr *DecisionResponseError
		if errors.As(lastErr, &responseErr) {
			return nil, responseErr
		}
		var inputErr *DecisionInputError
		if errors.As(lastErr, &inputErr) {
			return nil, inputErr
		}
		return nil, err
	}
	return result, nil
}

func decisionFingerprint(request DecisionRequest) (int, string) {
	payload, err := json.Marshal(request)
	if err != nil {
		return 0, "unavailable"
	}
	hash := sha256.Sum256(payload)
	return len(payload), fmt.Sprintf("%x", hash)
}

func classifyProviderError(ctx context.Context, err error) (string, bool) {
	if err == nil {
		return "ok", false
	}
	if ctx.Err() != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "timeout", false
		}
		return "canceled", false
	}
	if status := providerHTTPStatus(err); status != 0 {
		return strconv.Itoa(status), retry.TransientStatus(status) && !quotaUsedUp(err)
	}

	var responseErr *ModelResponseError
	if errors.As(err, &responseErr) {
		return responseErr.Status, false
	}
	var inputErr *DecisionInputError
	if errors.As(err, &inputErr) {
		return modelInputUnsupported, false
	}

	var netErr net.Error
	if errors.As(err, &netErr) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return "transport_error", true
	}

	return "error", false
}

func providerHTTPStatus(err error) int {
	var apiErr *openai.APIError
	if errors.As(err, &apiErr) {
		return apiErr.HTTPStatusCode
	}
	var requestErr *openai.RequestError
	if errors.As(err, &requestErr) {
		return requestErr.HTTPStatusCode
	}
	var anthropicErr *anthropic.Error
	if errors.As(err, &anthropicErr) {
		return anthropicErr.StatusCode
	}
	var failure providerFailure
	if errors.As(err, &failure) {
		return failure.httpStatus()
	}
	return 0
}

func messageFingerprint(messages []llms.MessageContent) (int, string) {
	payload, err := json.Marshal(messages)
	if err != nil {
		return 0, "unavailable"
	}
	hash := sha256.Sum256(payload)
	return len(payload), fmt.Sprintf("%x", hash)
}

func diagnosticValue(value string) string {
	if value == "" {
		return "unknown"
	}
	return value
}
