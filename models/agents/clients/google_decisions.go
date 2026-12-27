// Gemini Decisions API adapter, for the Gemini decision models.
//
// Confirmed on 2026-12-23 from https://ai.google.dev/gemini-api/docs
// (decisions-api, models/gemini-decision-2, api-errors):
//
//   - POST /v1beta/decisions with x-goog-api-key, `model`, `input` (blocks of
//     text and images) and `questions` (an object keyed by name). There is no v1
//     path. Only the decision models answer here, and the Interactions API gives
//     no probabilities, so the other Gemini models cannot decide.
//   - `noul` {instructions} answers {noul: probability of yes, confidence}.
//     `choice` has `criteria` {name: description, or ""}, 2 to 255 names of 1 to
//     128 characters, at most 512 bytes, without control characters and
//     non-ASCII spaces. It answers {choice, confidence, probabilities by name}.
//     `score` has `criteria` [description, lowest first] and answers {score,
//     confidence, legend, probabilities by level index}.
//   - The API sorts the names of a choice, so their order never matters.
//   - Text blocks are joined without a separator, and JSON is sent as text.
//   - A response names no model version, and has no cache counts.
package clients

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

const googleChoiceMaxCharacters = 128

type GoogleDecider struct {
	apiKey     string
	model      string
	baseURL    string
	httpClient *http.Client
}

func newGoogleDecider(modelName string, baseURL string) (*GoogleDecider, error) {
	key, err := requireAPIKey(enums.ModelProviderGoogle)
	if err != nil {
		return nil, err
	}
	if baseURL == "" {
		baseURL = googleBaseURL
	}
	return &GoogleDecider{
		apiKey:     key,
		model:      modelName,
		baseURL:    strings.TrimRight(baseURL, "/"),
		httpClient: googleHTTPClient(decisionTimeout),
	}, nil
}

type googleDecisionRequest struct {
	Model     string                      `json:"model"`
	Input     []googleContent             `json:"input"`
	Questions map[string]decisionQuestion `json:"questions"`
}

type googleDecisionResponse struct {
	Answers map[string]decisionAnswer `json:"answers"`
	Usage   struct {
		InputTokens int `json:"total_input_tokens"`
	} `json:"usage"`
}

func (d *GoogleDecider) Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error) {
	mapped, err := d.buildRequest(request)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(mapped)
	if err != nil {
		return nil, fmt.Errorf("decision request could not be encoded")
	}
	responseBody, err := postDecision(ctx, d.httpClient, d.baseURL+"/v1beta/decisions", googleHeaders(d.apiKey), body, googleFailure)
	if err != nil {
		return nil, err
	}
	var decoded googleDecisionResponse
	if err := json.Unmarshal(responseBody, &decoded); err != nil {
		return nil, &DecisionResponseError{Reason: "response body is not valid JSON"}
	}
	answers, err := mapDecisionAnswers(request.Questions, decoded.Answers)
	if err != nil {
		return nil, err
	}
	for index := range answers {
		// Google derives it from the probability, and the other providers give
		// none, so a predicate keeps one shape.
		if answers[index].Type == DecisionQuestionPredicate {
			answers[index].Confidence = nil
		}
	}
	return &DecisionResult{Answers: answers, Usage: DecisionUsage{InputTokens: decoded.Usage.InputTokens}}, nil
}

func (d *GoogleDecider) buildRequest(request DecisionRequest) (*googleDecisionRequest, error) {
	mapped := &googleDecisionRequest{Model: d.model, Questions: map[string]decisionQuestion{}}
	addText := func(text string) {
		mapped.Input = append(mapped.Input, googleText(text+"\n"))
	}
	if instructions := strings.TrimSpace(request.Instructions); instructions != "" {
		addText(instructions)
	}
	if request.Text != "" {
		addText(request.Text)
	}
	if request.ImageDataURL != "" {
		image, err := googleImage(request.ImageDataURL)
		if err != nil {
			return nil, &DecisionInputError{Reason: err.Error()}
		}
		mapped.Input = append(mapped.Input, image)
	}
	if len(request.JSON) > 0 {
		addText(string(request.JSON))
	}
	for _, question := range request.Questions {
		for _, choice := range question.Choices {
			if problem := googleChoiceProblem(choice.Value); problem != "" {
				return nil, &DecisionInputError{Reason: fmt.Sprintf("question %q has a choice %s", question.Name, problem)}
			}
		}
		wire, ok := newDecisionQuestion(question, "")
		if !ok {
			return nil, &DecisionInputError{Reason: "Gemini questions must be predicate, choice or score"}
		}
		mapped.Questions[question.Name] = wire
	}
	return mapped, nil
}

// googleChoiceProblem says why Google would refuse a choice value. Google also
// allows at most 512 bytes, which 128 characters of UTF-8 never exceed.
func googleChoiceProblem(value string) string {
	if utf8.RuneCountInString(value) > googleChoiceMaxCharacters {
		return fmt.Sprintf("over %d characters, the limit of Gemini; use a short value with a description", googleChoiceMaxCharacters)
	}
	for _, r := range value {
		switch {
		case unicode.IsControl(r):
			return "with a control character, which Gemini refuses"
		case r > unicode.MaxASCII && unicode.IsSpace(r):
			return "with a space that is not the plain one, which Gemini refuses"
		}
	}
	return ""
}
