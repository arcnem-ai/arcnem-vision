package clients

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

// Decider answers typed questions about one input. Providers implement it
// through adapters; graph code only knows this contract.
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error)
}

const (
	DecisionQuestionPredicate = "predicate"
	DecisionQuestionChoice    = "choice"
	DecisionQuestionScore     = "score"
)

const (
	// DecisionAdapterOpenAI selects the OpenAI Decisions API adapter.
	DecisionAdapterOpenAI = "openai_decisions"
	// DecisionAdapterTypeSafe selects the TypeSafe System One adapter (Jev).
	DecisionAdapterTypeSafe = "typesafe_systemone"
	// DecisionAdapterGoogle selects the Gemini Decisions API adapter.
	DecisionAdapterGoogle = "google_decisions"
)

type DecisionRequest struct {
	// Instructions is optional shared context for every question.
	Instructions string             `json:"instructions,omitempty"`
	Text         string             `json:"text,omitempty"`
	ImageDataURL string             `json:"image_data_url,omitempty"`
	JSON         json.RawMessage    `json:"json,omitempty"`
	Questions    []DecisionQuestion `json:"questions"`
}

type DecisionQuestion struct {
	Name         string           `json:"name"`
	Type         string           `json:"type"`
	Instructions string           `json:"instructions"`
	Choices      []DecisionOption `json:"choices,omitempty"`
	// Levels are ordered from low to high.
	Levels []DecisionOption `json:"levels,omitempty"`
}

type DecisionOption struct {
	Value       string `json:"value"`
	Description string `json:"description,omitempty"`
}

type DecisionAnswer struct {
	Name        string
	Type        string
	Refused     bool
	Probability *float64
	Choice      string
	Score       *float64
	Confidence  *float64
	// Reason is why the model gave this answer, or "" when it does not say.
	Reason string
	// Probabilities holds choice values, or level labels for a score.
	Probabilities []DecisionProbability
}

type DecisionProbability struct {
	Value       string
	Probability float64
}

type DecisionUsage struct {
	InputTokens       int
	CachedInputTokens int
	CacheWriteTokens  int
}

type DecisionResult struct {
	// Model is the version that the provider says answered. It can differ from
	// the requested name, and is empty when the provider does not say.
	Model   string
	Answers []DecisionAnswer
	Usage   DecisionUsage
}

var decisionAdapterProviders = map[string]string{
	DecisionAdapterOpenAI:   enums.ModelProviderOpenAI,
	DecisionAdapterTypeSafe: enums.ModelProviderTypeSafe,
	DecisionAdapterGoogle:   enums.ModelProviderGoogle,
}

// DecisionAdapter returns the adapter named by a model record's
// config.decision_adapter. There is no fallback.
func DecisionAdapter(provider string, modelConfigJSON string) (string, error) {
	raw := strings.TrimSpace(modelConfigJSON)
	if raw == "" {
		raw = "{}"
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return "", errors.New("model config is not valid JSON")
	}
	value, ok := cfg["decision_adapter"]
	if !ok || value == nil {
		return "", errors.New("model config has no decision_adapter")
	}
	adapter, ok := value.(string)
	adapter = strings.TrimSpace(adapter)
	if !ok || adapter == "" {
		return "", errors.New("model config decision_adapter must be a non-empty string")
	}
	requiredProvider, known := decisionAdapterProviders[adapter]
	if !known {
		return "", fmt.Errorf("unknown decision adapter %q", adapter)
	}
	if provider != requiredProvider {
		return "", fmt.Errorf("decision adapter %q requires provider %s, got %q", adapter, requiredProvider, provider)
	}
	return adapter, nil
}

// NewDecider builds the adapter named by the model record.
func NewDecider(provider string, modelName string, modelConfigJSON string) (Decider, error) {
	return NewDeciderAt(provider, modelName, modelConfigJSON, "")
}

// NewDeciderAt sends requests to baseURL instead of the provider's public API,
// so tests can use a fake server. An empty baseURL means the public API.
func NewDeciderAt(provider string, modelName string, modelConfigJSON string, baseURL string) (Decider, error) {
	adapter, err := DecisionAdapter(provider, modelConfigJSON)
	if err != nil {
		return nil, err
	}
	switch adapter {
	case DecisionAdapterOpenAI:
		return newOpenAIDecider(modelName, baseURL)
	case DecisionAdapterTypeSafe:
		return newTypeSafeDecider(modelName, baseURL)
	case DecisionAdapterGoogle:
		return newGoogleDecider(modelName, baseURL)
	default:
		return nil, fmt.Errorf("unknown decision adapter %q", adapter)
	}
}

// ValidateDecisionResult enforces the Decider contract for every adapter.
// Errors name questions and types only, never input content.
func ValidateDecisionResult(questions []DecisionQuestion, result *DecisionResult) error {
	if result == nil {
		return errors.New("decision result is empty")
	}
	byName := make(map[string]DecisionQuestion, len(questions))
	for _, question := range questions {
		byName[question.Name] = question
	}
	seen := make(map[string]bool, len(result.Answers))
	for _, answer := range result.Answers {
		question, ok := byName[answer.Name]
		if !ok {
			return fmt.Errorf("decision answer for unknown question %q", answer.Name)
		}
		if seen[answer.Name] {
			return fmt.Errorf("decision question %q was answered more than once", answer.Name)
		}
		seen[answer.Name] = true
		if answer.Refused {
			return fmt.Errorf("decision question %q (%s) was refused by the provider", question.Name, question.Type)
		}
		if answer.Type != question.Type {
			return fmt.Errorf("decision question %q (%s) got an answer of type %q", question.Name, question.Type, answer.Type)
		}
		if err := validateDecisionAnswer(question, answer); err != nil {
			return err
		}
	}
	for _, question := range questions {
		if !seen[question.Name] {
			return fmt.Errorf("decision question %q (%s) has no answer", question.Name, question.Type)
		}
	}
	return nil
}

func validateDecisionAnswer(question DecisionQuestion, answer DecisionAnswer) error {
	label := fmt.Sprintf("decision question %q (%s)", question.Name, question.Type)
	switch question.Type {
	case DecisionQuestionPredicate:
		if answer.Probability == nil {
			return fmt.Errorf("%s has no probability", label)
		}
	case DecisionQuestionChoice:
		found := false
		for _, choice := range question.Choices {
			if choice.Value == answer.Choice {
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("%s answered with a choice that is not one of its choices", label)
		}
	case DecisionQuestionScore:
		if answer.Score == nil {
			return fmt.Errorf("%s has no score", label)
		}
	default:
		return fmt.Errorf("%s has an unknown type", label)
	}
	if answer.Probability != nil && !isUnitInterval(*answer.Probability) {
		return fmt.Errorf("%s has a probability outside 0 to 1", label)
	}
	if answer.Confidence != nil && !isUnitInterval(*answer.Confidence) {
		return fmt.Errorf("%s has a confidence outside 0 to 1", label)
	}
	for _, probability := range answer.Probabilities {
		if !isUnitInterval(probability.Probability) {
			return fmt.Errorf("%s has a probability outside 0 to 1", label)
		}
	}
	return nil
}

const (
	decisionReasonSentences = 2
	decisionReasonMaxLength = 400
)

var sentenceEnd = regexp.MustCompile(`[.!?]+["')\]]*\s+|[。！？]+[」』）]*\s*`)

// shortReason keeps the first two sentences of a reason, in one line. It is "" for
// anything but text.
func shortReason(given any) string {
	text, _ := given.(string)
	reason := strings.Join(strings.Fields(text), " ")
	if ends := sentenceEnd.FindAllStringIndex(reason, decisionReasonSentences); len(ends) == decisionReasonSentences {
		reason = strings.TrimSpace(reason[:ends[decisionReasonSentences-1][1]])
	}
	if characters := []rune(reason); len(characters) > decisionReasonMaxLength {
		reason = strings.TrimSpace(string(characters[:decisionReasonMaxLength-1])) + "…"
	}
	return reason
}

func isUnitInterval(value float64) bool {
	return !math.IsNaN(value) && value >= 0 && value <= 1
}
