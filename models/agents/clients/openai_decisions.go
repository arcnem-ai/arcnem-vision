// OpenAI Decisions API adapter.
//
// Confirmed on 2026-12-19 from the official guide
// (https://developers.openai.com/api/docs/guides/decisions) and the API
// reference (https://developers.openai.com/api/reference/resources/decisions):
//
//   - POST /v1/decisions with `model`, `input` and `questions`. Only
//     `gpt-6-luna` is supported.
//   - `input` is a string or an array of messages. A user message is
//     {"role":"user","content":[parts]} with parts `input_text` {text},
//     `input_image` {image_url: data URL or public HTTP(S) URL} and
//     `input_json` {data: object or array of objects}.
//   - `questions`: 1 to 400. Each has `type`, an optional `name` and
//     `instructions` (string or parts). `choice` has 2 to 255 unique `choices`
//     of {value, description?}. `score` has 2 to 10 ordered `levels` of
//     {label, description?}.
//   - The response has `model`, `answers` (in question order) and `usage`.
//     predicate: {type, name, probability}. choice: {type, name, choice,
//     confidence, probabilities: [{value, probability}]}. score: {type, name,
//     score, confidence, probabilities: [{value: level index, label,
//     probability}]}. refusal: {type, name}.
//   - usage: input_tokens, input_tokens_details.cached_tokens and
//     input_tokens_details.cache_write_tokens (both already included in
//     input_tokens).
//   - Pricing: $0.10 per 1M uncached input tokens, no output charge.
//
// Not confirmed: the Decisions error body (we read the common OpenAI
// {"error":{"code"}} shape and tolerate anything else), image byte and pixel
// limits, and rate limits. The Go SDK (github.com/openai/openai-go/v3) has
// client.Decisions.New; sashabaranov/go-openai v1.43.0 has no Decisions call.
package clients

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

const openAIDecisionsDefaultBaseURL = "https://api.openai.com/v1"

type OpenAIDecider struct {
	apiKey     string
	model      string
	baseURL    string
	httpClient *http.Client
}

func NewOpenAIDecider(modelName string) (*OpenAIDecider, error) {
	return newOpenAIDecider(modelName, "")
}

func newOpenAIDecider(modelName string, baseURL string) (*OpenAIDecider, error) {
	key, err := requireAPIKey(enums.ModelProviderOpenAI)
	if err != nil {
		return nil, err
	}
	if baseURL == "" {
		baseURL = openAIDecisionsDefaultBaseURL
	}
	return &OpenAIDecider{
		apiKey:     key,
		model:      modelName,
		baseURL:    strings.TrimRight(baseURL, "/"),
		httpClient: providerHTTPClient(decisionTimeout),
	}, nil
}

type openAIDecisionPart struct {
	Type     string          `json:"type"`
	Text     string          `json:"text,omitempty"`
	ImageURL string          `json:"image_url,omitempty"`
	Data     json.RawMessage `json:"data,omitempty"`
}

type openAIDecisionMessage struct {
	Role    string               `json:"role"`
	Content []openAIDecisionPart `json:"content"`
}

type openAIDecisionChoice struct {
	Value       string `json:"value"`
	Description string `json:"description,omitempty"`
}

type openAIDecisionLevel struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type openAIDecisionQuestion struct {
	Type         string                 `json:"type"`
	Name         string                 `json:"name"`
	Instructions string                 `json:"instructions"`
	Choices      []openAIDecisionChoice `json:"choices,omitempty"`
	Levels       []openAIDecisionLevel  `json:"levels,omitempty"`
}

type openAIDecisionRequest struct {
	Model     string                   `json:"model"`
	Input     []openAIDecisionMessage  `json:"input"`
	Questions []openAIDecisionQuestion `json:"questions"`
}

type openAIDecisionProbability struct {
	Value       json.RawMessage `json:"value"`
	Label       *string         `json:"label"`
	Probability float64         `json:"probability"`
}

type openAIDecisionAnswer struct {
	Type          string                      `json:"type"`
	Name          *string                     `json:"name"`
	Probability   *float64                    `json:"probability"`
	Choice        json.RawMessage             `json:"choice"`
	Score         *float64                    `json:"score"`
	Confidence    *float64                    `json:"confidence"`
	Probabilities []openAIDecisionProbability `json:"probabilities"`
	// Reason is not in the API's documentation on 2026-12-24. An answer that has one
	// keeps it.
	Reason any `json:"reason"`
}

type openAIDecisionResponse struct {
	Model   string                 `json:"model"`
	Answers []openAIDecisionAnswer `json:"answers"`
	Usage   struct {
		InputTokens        int `json:"input_tokens"`
		InputTokensDetails struct {
			CachedTokens     int `json:"cached_tokens"`
			CacheWriteTokens int `json:"cache_write_tokens"`
		} `json:"input_tokens_details"`
	} `json:"usage"`
}

func (d *OpenAIDecider) Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error) {
	body, err := json.Marshal(d.buildRequest(request))
	if err != nil {
		return nil, fmt.Errorf("decision request could not be encoded")
	}
	responseBody, err := postDecision(ctx, d.httpClient, d.baseURL+"/decisions", bearerHeader(d.apiKey), body, func(status int, body []byte) error {
		return &DecisionAPIError{HTTPStatusCode: status, Code: openAIErrorCode(body)}
	})
	if err != nil {
		return nil, err
	}

	var decoded openAIDecisionResponse
	if err := json.Unmarshal(responseBody, &decoded); err != nil {
		return nil, &DecisionResponseError{Reason: "response body is not valid JSON"}
	}
	return mapOpenAIDecisionResponse(decoded)
}

func (d *OpenAIDecider) buildRequest(request DecisionRequest) openAIDecisionRequest {
	parts := make([]openAIDecisionPart, 0, 2)
	if instructions := strings.TrimSpace(request.Instructions); instructions != "" {
		parts = append(parts, openAIDecisionPart{Type: "input_text", Text: instructions})
	}
	if request.Text != "" {
		parts = append(parts, openAIDecisionPart{Type: "input_text", Text: request.Text})
	}
	if request.ImageDataURL != "" {
		parts = append(parts, openAIDecisionPart{Type: "input_image", ImageURL: request.ImageDataURL})
	}
	if len(request.JSON) > 0 {
		parts = append(parts, openAIDecisionPart{Type: "input_json", Data: request.JSON})
	}

	questions := make([]openAIDecisionQuestion, 0, len(request.Questions))
	for _, question := range request.Questions {
		mapped := openAIDecisionQuestion{
			Type:         question.Type,
			Name:         question.Name,
			Instructions: question.Instructions,
		}
		for _, choice := range question.Choices {
			mapped.Choices = append(mapped.Choices, openAIDecisionChoice{Value: choice.Value, Description: choice.Description})
		}
		for _, level := range question.Levels {
			mapped.Levels = append(mapped.Levels, openAIDecisionLevel{Label: level.Value, Description: level.Description})
		}
		questions = append(questions, mapped)
	}

	return openAIDecisionRequest{
		Model:     d.model,
		Input:     []openAIDecisionMessage{{Role: "user", Content: parts}},
		Questions: questions,
	}
}

func mapOpenAIDecisionResponse(decoded openAIDecisionResponse) (*DecisionResult, error) {
	result := &DecisionResult{
		Model:   decoded.Model,
		Answers: make([]DecisionAnswer, 0, len(decoded.Answers)),
		Usage: DecisionUsage{
			InputTokens:       decoded.Usage.InputTokens,
			CachedInputTokens: decoded.Usage.InputTokensDetails.CachedTokens,
			CacheWriteTokens:  decoded.Usage.InputTokensDetails.CacheWriteTokens,
		},
	}
	for _, answer := range decoded.Answers {
		name := ""
		if answer.Name != nil {
			name = *answer.Name
		}
		mapped := DecisionAnswer{Name: name, Type: answer.Type, Confidence: answer.Confidence, Reason: shortReason(answer.Reason)}
		switch answer.Type {
		case "refusal":
			mapped = DecisionAnswer{Name: name, Refused: true}
		case DecisionQuestionPredicate:
			mapped.Probability = answer.Probability
		case DecisionQuestionChoice:
			choice, ok := decisionValueString(answer.Choice)
			if !ok {
				return nil, &DecisionResponseError{Reason: "choice answer has no readable choice"}
			}
			mapped.Choice = choice
			for _, probability := range answer.Probabilities {
				value, ok := decisionValueString(probability.Value)
				if !ok {
					return nil, &DecisionResponseError{Reason: "choice probability has no readable value"}
				}
				mapped.Probabilities = append(mapped.Probabilities, DecisionProbability{Value: value, Probability: probability.Probability})
			}
		case DecisionQuestionScore:
			mapped.Score = answer.Score
			for _, probability := range answer.Probabilities {
				if probability.Label == nil {
					return nil, &DecisionResponseError{Reason: "score probability has no label"}
				}
				mapped.Probabilities = append(mapped.Probabilities, DecisionProbability{Value: *probability.Label, Probability: probability.Probability})
			}
		default:
			return nil, &DecisionResponseError{Reason: "unknown answer type"}
		}
		result.Answers = append(result.Answers, mapped)
	}
	return result, nil
}

// decisionValueString reads a choice value. The API allows strings and
// booleans; our questions only send strings, so a boolean maps to its text.
func decisionValueString(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 {
		return "", false
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return text, true
	}
	var flag bool
	if err := json.Unmarshal(raw, &flag); err == nil {
		if flag {
			return "true", true
		}
		return "false", true
	}
	return "", false
}

// openAIErrorCode reads error.code (or error.type) from an error body. It never
// returns the message, which can echo request content.
func openAIErrorCode(body []byte) string {
	var decoded struct {
		Error struct {
			Code json.RawMessage `json:"code"`
			Type string          `json:"type"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		return ""
	}
	var code string
	if err := json.Unmarshal(decoded.Error.Code, &code); err == nil && code != "" {
		return sanitizeDecisionErrorCode(code)
	}
	return sanitizeDecisionErrorCode(decoded.Error.Type)
}
