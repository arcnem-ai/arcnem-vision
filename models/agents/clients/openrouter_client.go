// OpenRouter client, on OpenRouter's Responses API.
//
// Confirmed on 2026-12-24 from https://openrouter.ai/docs (Responses API,
// provider routing, zero data retention, errors, router metadata, usage
// accounting):
//
//   - The API is stateless and refuses store: true.
//   - Assistant messages in the history need an id and a status, and an image
//     needs a detail.
//   - Without require_parameters, a host may ignore tools or a schema that it
//     does not support.
//   - A 200 response can hold an error, because the status is sent before the
//     host answers. error_type is the stable name of an error.
//   - X-OpenRouter-Metadata adds the host that answered. usage.cost is in
//     credits, and one credit is one US dollar.
package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/sashabaranov/go-openai"
	"github.com/tmc/langchaingo/llms"
)

const (
	openRouterBaseURL          = "https://openrouter.ai/api/v1"
	openRouterMaxResponseBytes = 64 * 1024 * 1024

	openRouterDataPolicySetting = "OPENROUTER_DATA_POLICY"
)

// openRouterRouting maps OPENROUTER_DATA_POLICY to OpenRouter's routing
// preferences. An unset policy is the strictest one. The API has the same map in
// server/packages/api/src/lib/openrouter.ts.
func openRouterRouting(policy string) (map[string]any, error) {
	routing := map[string]any{"require_parameters": true}
	switch policy {
	case "zdr":
		routing["zdr"] = true
		routing["data_collection"] = "deny"
	case "deny":
		routing["data_collection"] = "deny"
	case "allow":
		routing["data_collection"] = "allow"
	default:
		return nil, fmt.Errorf("%s must be zdr, deny or allow", openRouterDataPolicySetting)
	}
	return routing, nil
}

// OpenRouterClient bridges the graph's model interface to OpenRouter.
type OpenRouterClient struct {
	http    *http.Client
	baseURL string
	key     string
	model   string
	policy  string
	routing map[string]any
}

func NewOpenRouterClient(modelName string) (*OpenRouterClient, error) {
	return newOpenRouterClient(modelName, "")
}

func newOpenRouterClient(modelName string, baseURL string) (*OpenRouterClient, error) {
	key, err := requireAPIKey(enums.ModelProviderOpenRouter)
	if err != nil {
		return nil, err
	}
	policy := strings.TrimSpace(os.Getenv(openRouterDataPolicySetting))
	if policy == "" {
		policy = "zdr"
	}
	routing, err := openRouterRouting(policy)
	if err != nil {
		return nil, err
	}
	if baseURL == "" {
		baseURL = openRouterBaseURL
	}
	return &OpenRouterClient{
		http:    providerHTTPClient(providerCallTimeout),
		baseURL: baseURL,
		key:     key,
		model:   modelName,
		policy:  policy,
		routing: routing,
	}, nil
}

func (m *OpenRouterClient) Call(ctx context.Context, prompt string, options ...llms.CallOption) (string, error) {
	r, err := m.GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, prompt)}, options...)
	if err != nil {
		return "", err
	}
	return r.Choices[0].Content, nil
}

func (m *OpenRouterClient) SupportsReasoning() bool { return true }

// OpenRouterError is an error from OpenRouter or from the host it chose. It
// holds no provider text, which can repeat the input.
type OpenRouterError struct {
	HTTPStatusCode int
	Type           string
	limitSource    string
	policy         string
}

func (e *OpenRouterError) Error() string {
	return fmt.Sprintf("OpenRouter request failed (status=%d type=%s)", e.HTTPStatusCode, e.Type)
}

func (e *OpenRouterError) httpStatus() int   { return e.HTTPStatusCode }
func (e *OpenRouterError) errorCode() string { return e.Type }

func (e *OpenRouterError) hint() string {
	key := providers.KeySettings[enums.ModelProviderOpenRouter]
	switch {
	case e.limitSource == "openrouter_in_flight_budget":
		return "too many OpenRouter requests are running for the credit that is left; try again later or add credit"
	case e.HTTPStatusCode == http.StatusPaymentRequired:
		return "the OpenRouter account of " + key + " has no credit left for this request"
	case e.HTTPStatusCode == http.StatusForbidden && e.limitSource != "":
		return "a spending limit on " + key + " is used up"
	case e.HTTPStatusCode == http.StatusNotFound:
		return fmt.Sprintf("OpenRouter has no host for this model that can do what the request needs and follows %s=%s", openRouterDataPolicySetting, e.policy)
	case e.HTTPStatusCode == http.StatusServiceUnavailable:
		return fmt.Sprintf("the model's hosts are away, or no host follows %s=%s; try again later or choose another model", openRouterDataPolicySetting, e.policy)
	}
	return ""
}

// openRouterErrorStatuses gives the HTTP status of an error that arrives in a
// 200 response, so it is classified and retried like any other.
var openRouterErrorStatuses = map[string]int{
	"authentication":       http.StatusUnauthorized,
	"payment_required":     http.StatusPaymentRequired,
	"permission_denied":    http.StatusForbidden,
	"not_found":            http.StatusNotFound,
	"rate_limit_exceeded":  http.StatusTooManyRequests,
	"provider_unavailable": http.StatusBadGateway,
	"provider_overloaded":  http.StatusServiceUnavailable,
	"timeout":              http.StatusGatewayTimeout,
	"server":               http.StatusInternalServerError,
	"unmapped":             http.StatusInternalServerError,
}

type openRouterResponse struct {
	ID                string `json:"id"`
	Model             string `json:"model"`
	Status            string `json:"status"`
	Output            []any  `json:"output"`
	IncompleteDetails *struct {
		Reason string `json:"reason"`
	} `json:"incomplete_details"`
	Usage *struct {
		openai.ResponseUsage
		Cost *float64 `json:"cost"`
	} `json:"usage"`
	Metadata struct {
		Endpoints struct {
			Available []struct {
				Provider string `json:"provider"`
				Selected bool   `json:"selected"`
			} `json:"available"`
		} `json:"endpoints"`
	} `json:"openrouter_metadata"`

	ErrorType string `json:"error_type"`
	Error     *struct {
		// Code is an HTTP status, or a name in a failed response.
		Code     any `json:"code"`
		Metadata struct {
			ErrorType    string `json:"error_type"`
			LimitSource  string `json:"limit_source"`
			FlaggedInput string `json:"flagged_input"`
		} `json:"metadata"`
	} `json:"error"`
}

func (m *OpenRouterClient) GenerateContent(ctx context.Context, messages []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
	s, ok := ctx.Value(generationContextKey{}).(*generationSession)
	if !ok {
		s = &generationSession{}
	}
	req, input, err := responsesRequest(s, m.model, messages, options)
	if err != nil {
		return nil, err
	}
	// OpenRouter asks for encrypted reasoning itself.
	req.Include = nil
	req.Input = openRouterInput(input)
	req.ExtraBody = map[string]any{"provider": m.routing}

	response, err := m.send(ctx, req)
	if err != nil {
		return nil, err
	}
	answer := ModelAnswer{Model: response.Model}
	if answer.Model == "" {
		answer.Model = req.Model
	}
	for _, endpoint := range response.Metadata.Endpoints.Available {
		if endpoint.Selected {
			answer.Host = endpoint.Provider
		}
	}
	info := map[string]any{"response_id": response.ID}
	cost := "unknown"
	if response.Usage != nil {
		answer.InputTokens = response.Usage.InputTokens
		answer.OutputTokens = response.Usage.OutputTokens
		answer.CostUSD = response.Usage.Cost
		info["usage"] = response.Usage.ResponseUsage
		if answer.CostUSD != nil {
			cost = fmt.Sprint(*answer.CostUSD)
		}
	}
	log.Printf(
		"openrouter responses id=%s model=%s host=%q reasoning_effort=%s status=%s input_tokens=%d output_tokens=%d cost_usd=%s",
		response.ID, answer.Model, answer.Host, s.config.ReasoningEffort, response.Status, answer.InputTokens, answer.OutputTokens, cost,
	)
	// A reply the graph cannot use was still answered and paid for.
	recordModelAnswer(ctx, answer)

	if response.Status != string(openai.ResponseStatusCompleted) {
		reason := ""
		if response.IncompleteDetails != nil {
			reason = response.IncompleteDetails.Reason
		}
		if reason == "content_filter" {
			return nil, &ModelResponseError{Status: modelResponseRefused, Message: "the model refused the request"}
		}
		return nil, &ModelResponseError{Status: modelResponseIncomplete, Message: "the OpenRouter response is incomplete"}
	}
	choice, err := responsesChoice(response.Output)
	if err != nil {
		var responseErr *ModelResponseError
		if errors.As(err, &responseErr) {
			return nil, responseErr
		}
		return nil, &ModelResponseError{Status: modelResponseInvalid, Message: err.Error()}
	}
	choice.GenerationInfo = info
	s.rememberResponses(messages, append(input, response.Output...), choice)
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{choice}}, nil
}

func (m *OpenRouterClient) send(ctx context.Context, req openai.CreateResponseRequest) (*openRouterResponse, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("encode OpenRouter request: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, m.baseURL+"/responses", bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("OpenRouter request could not be created")
	}
	request.Header.Set("Authorization", "Bearer "+m.key)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-OpenRouter-Metadata", "enabled")

	reply, err := m.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer reply.Body.Close()
	data, err := io.ReadAll(io.LimitReader(reply.Body, openRouterMaxResponseBytes))
	if err != nil {
		return nil, err
	}

	var response openRouterResponse
	decodeErr := json.Unmarshal(data, &response)
	if reply.StatusCode < 200 || reply.StatusCode > 299 {
		return nil, m.apiError(reply.StatusCode, &response)
	}
	if decodeErr != nil {
		return nil, &ModelResponseError{Status: modelResponseInvalid, Message: "OpenRouter returned invalid JSON"}
	}
	if response.Error != nil || response.Status == "failed" {
		return nil, m.apiError(0, &response)
	}
	return &response, nil
}

// apiError maps an error body. status is 0 for an error in a 200 response.
func (m *OpenRouterClient) apiError(status int, response *openRouterResponse) error {
	result := &OpenRouterError{HTTPStatusCode: status, policy: m.policy}
	errorType, flagged := response.ErrorType, false
	if response.Error != nil {
		if errorType == "" {
			errorType = response.Error.Metadata.ErrorType
		}
		flagged = response.Error.Metadata.FlaggedInput != ""
		result.limitSource = response.Error.Metadata.LimitSource
		if code, ok := response.Error.Code.(float64); ok && status == 0 {
			result.HTTPStatusCode = int(code)
		}
	}
	result.Type = sanitizeDecisionErrorCode(errorType)
	if result.Type == "refusal" || result.Type == "content_policy_violation" || flagged {
		return &ModelResponseError{Status: modelResponseRefused, Message: "the model or a content filter refused the request"}
	}
	switch result.Type {
	case "invalid_image", "image_too_large", "image_too_small", "unsupported_image_format":
		return &ModelResponseError{Status: modelInputUnsupported, Message: "the host cannot take the image"}
	}
	if result.HTTPStatusCode == 0 {
		result.HTTPStatusCode = http.StatusBadRequest
		if known, ok := openRouterErrorStatuses[result.Type]; ok {
			result.HTTPStatusCode = known
		} else if result.Type == "" {
			result.HTTPStatusCode = http.StatusBadGateway
		}
	}
	return result
}

// openRouterInput adds the fields that OpenRouter requires and OpenAI does not.
func openRouterInput(items []any) []any {
	prepared := make([]any, len(items))
	for index, item := range items {
		prepared[index] = item
		message, ok := item.(openai.ResponseInputMessage)
		if !ok {
			continue
		}
		if message.Role == "assistant" {
			prepared[index] = map[string]any{
				"type":    "message",
				"id":      fmt.Sprintf("msg_%d", index),
				"role":    message.Role,
				"status":  "completed",
				"content": message.Content,
			}
			continue
		}
		if parts, ok := message.Content.([]any); ok {
			content := make([]any, len(parts))
			for i, part := range parts {
				if image, ok := part.(openai.ResponseInputImage); ok && image.Detail == "" {
					image.Detail = "auto"
					part = image
				}
				content[i] = part
			}
			message.Content = content
			prepared[index] = message
		}
	}
	return prepared
}
