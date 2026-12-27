package graphs

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
)

const (
	decisionProvenanceKeyPrefix = "__decision:"
	decisionMaxQuestions        = 400
	decisionMaxChoices          = 255
	decisionMinLevels           = 2
	decisionMaxLevels           = 10

	decisionInputModeImage = "image_url"
	decisionInputModeText  = "text"
	decisionInputModeJSON  = "json"
)

var decisionQuestionNamePattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]{0,63}$`)

type decisionConfig struct {
	InputMode   string                     `json:"input_mode"`
	InputPrompt string                     `json:"input_prompt"`
	Questions   []clients.DecisionQuestion `json:"questions"`
}

func decisionProvenanceStateKey(nodeKey string) string {
	return decisionProvenanceKeyPrefix + nodeKey
}

func parseDecisionConfig(snapshotNode *SnapshotNode) (decisionConfig, error) {
	nodeKey := snapshotNode.Node.NodeKey
	var cfg decisionConfig
	if err := json.Unmarshal([]byte(snapshotNode.Node.Config), &cfg); err != nil {
		return decisionConfig{}, fmt.Errorf("decision node %q: invalid config json: %w", nodeKey, err)
	}
	cfg.InputMode = strings.TrimSpace(cfg.InputMode)
	cfg.InputPrompt = strings.TrimSpace(cfg.InputPrompt)
	switch cfg.InputMode {
	case decisionInputModeImage, decisionInputModeText, decisionInputModeJSON:
	default:
		return decisionConfig{}, fmt.Errorf("decision node %q: input_mode must be image_url, text or json", nodeKey)
	}
	if len(cfg.Questions) == 0 || len(cfg.Questions) > decisionMaxQuestions {
		return decisionConfig{}, fmt.Errorf("decision node %q: questions must have 1 to %d entries", nodeKey, decisionMaxQuestions)
	}
	names := make(map[string]struct{}, len(cfg.Questions))
	for index := range cfg.Questions {
		question := &cfg.Questions[index]
		question.Name = strings.TrimSpace(question.Name)
		question.Type = strings.TrimSpace(question.Type)
		question.Instructions = strings.TrimSpace(question.Instructions)
		if !decisionQuestionNamePattern.MatchString(question.Name) {
			return decisionConfig{}, fmt.Errorf("decision node %q: question %d name must start with a letter and use only letters, digits and underscores (max 64)", nodeKey, index+1)
		}
		if _, exists := names[question.Name]; exists {
			return decisionConfig{}, fmt.Errorf("decision node %q: question name %q is used more than once", nodeKey, question.Name)
		}
		names[question.Name] = struct{}{}
		if question.Instructions == "" {
			return decisionConfig{}, fmt.Errorf("decision node %q: question %q needs instructions", nodeKey, question.Name)
		}
		switch question.Type {
		case clients.DecisionQuestionPredicate:
			if len(question.Choices) > 0 || len(question.Levels) > 0 {
				return decisionConfig{}, fmt.Errorf("decision node %q: predicate question %q cannot have choices or levels", nodeKey, question.Name)
			}
		case clients.DecisionQuestionChoice:
			if len(question.Levels) > 0 {
				return decisionConfig{}, fmt.Errorf("decision node %q: choice question %q cannot have levels", nodeKey, question.Name)
			}
			if len(question.Choices) < 2 || len(question.Choices) > decisionMaxChoices {
				return decisionConfig{}, fmt.Errorf("decision node %q: choice question %q needs 2 to %d choices", nodeKey, question.Name, decisionMaxChoices)
			}
			if err := normalizeDecisionOptions(question.Choices); err != nil {
				return decisionConfig{}, fmt.Errorf("decision node %q: choice question %q %w", nodeKey, question.Name, err)
			}
		case clients.DecisionQuestionScore:
			if len(question.Choices) > 0 {
				return decisionConfig{}, fmt.Errorf("decision node %q: score question %q cannot have choices", nodeKey, question.Name)
			}
			if len(question.Levels) < decisionMinLevels || len(question.Levels) > decisionMaxLevels {
				return decisionConfig{}, fmt.Errorf("decision node %q: score question %q needs %d to %d levels", nodeKey, question.Name, decisionMinLevels, decisionMaxLevels)
			}
			if err := normalizeDecisionOptions(question.Levels); err != nil {
				return decisionConfig{}, fmt.Errorf("decision node %q: score question %q %w", nodeKey, question.Name, err)
			}
		default:
			return decisionConfig{}, fmt.Errorf("decision node %q: question %q type must be predicate, choice or score", nodeKey, question.Name)
		}
	}
	return cfg, nil
}

func normalizeDecisionOptions(options []clients.DecisionOption) error {
	seen := make(map[string]struct{}, len(options))
	for index := range options {
		options[index].Value = strings.TrimSpace(options[index].Value)
		options[index].Description = strings.TrimSpace(options[index].Description)
		if options[index].Value == "" {
			return fmt.Errorf("has an empty value")
		}
		if _, exists := seen[options[index].Value]; exists {
			return fmt.Errorf("has the value %q more than once", options[index].Value)
		}
		seen[options[index].Value] = struct{}{}
	}
	return nil
}

func validateDecisionNode(snapshotNode *SnapshotNode) error {
	nodeKey := snapshotNode.Node.NodeKey
	if snapshotNode.Model == nil {
		return fmt.Errorf("decision node %q requires a model", nodeKey)
	}
	if _, err := clients.DecisionAdapter(snapshotNode.Model.Provider, snapshotNode.Model.Config); err != nil {
		return fmt.Errorf("decision node %q model %s/%s cannot decide: %w", nodeKey, snapshotNode.Model.Provider, snapshotNode.Model.Name, err)
	}
	if snapshotNode.Node.InputKey == nil || strings.TrimSpace(*snapshotNode.Node.InputKey) == "" {
		return fmt.Errorf("decision node %q requires an input_key", nodeKey)
	}
	if snapshotNode.Node.OutputKey == nil || strings.TrimSpace(*snapshotNode.Node.OutputKey) == "" {
		return fmt.Errorf("decision node %q requires an output_key", nodeKey)
	}
	if len(snapshotNode.Tools) > 0 {
		return fmt.Errorf("decision node %q cannot have tools", nodeKey)
	}
	_, err := parseDecisionConfig(snapshotNode)
	return err
}

// BuildDecisionNode asks the node's questions about one state value and
// writes the answers and their provenance to state as plain JSON values.
func BuildDecisionNode(snapshotNode *SnapshotNode, decider clients.Decider) (*NodeToAdd, error) {
	if err := validateDecisionNode(snapshotNode); err != nil {
		return nil, err
	}
	if decider == nil {
		return nil, fmt.Errorf("decision node %q: decider is nil", snapshotNode.Node.NodeKey)
	}
	cfg, err := parseDecisionConfig(snapshotNode)
	if err != nil {
		return nil, err
	}
	nodeKey := snapshotNode.Node.NodeKey
	inputKey := strings.TrimSpace(*snapshotNode.Node.InputKey)
	outputKey := strings.TrimSpace(*snapshotNode.Node.OutputKey)
	adapter, _ := clients.DecisionAdapter(snapshotNode.Model.Provider, snapshotNode.Model.Config)
	provider := snapshotNode.Model.Provider
	modelName := snapshotNode.Model.Name

	return &NodeToAdd{
		Name:        nodeKey,
		Description: nodeKey,
		Fn: func(ctx context.Context, state map[string]any) (map[string]any, error) {
			request, err := buildDecisionRequest(ctx, state, inputKey, cfg)
			if err != nil {
				return nil, fmt.Errorf("decision node %q: %w", nodeKey, err)
			}

			startedAt := time.Now()
			result, err := decider.Decide(ctx, request)
			latency := time.Since(startedAt)
			if err != nil {
				return nil, fmt.Errorf("decision node %q: %w", nodeKey, err)
			}
			if err := clients.ValidateDecisionResult(cfg.Questions, result); err != nil {
				return nil, fmt.Errorf("decision node %q: %w", nodeKey, err)
			}

			answers, err := plainJSONValue(decisionAnswersOutput(result))
			if err != nil {
				return nil, fmt.Errorf("decision node %q: encode answers: %w", nodeKey, err)
			}
			record := map[string]any{
				"provider":   provider,
				"model":      modelName,
				"adapter":    adapter,
				"input_mode": cfg.InputMode,
				"questions":  cfg.Questions,
				"usage": map[string]any{
					"input_tokens":        result.Usage.InputTokens,
					"cached_input_tokens": result.Usage.CachedInputTokens,
					"cache_write_tokens":  result.Usage.CacheWriteTokens,
				},
				"latency_ms": latency.Milliseconds(),
			}
			if result.Model != "" {
				record["model_version"] = result.Model
			}
			provenance, err := plainJSONValue(record)
			if err != nil {
				return nil, fmt.Errorf("decision node %q: encode provenance: %w", nodeKey, err)
			}

			return map[string]any{
				outputKey:                           answers,
				decisionProvenanceStateKey(nodeKey): provenance,
			}, nil
		},
	}, nil
}

func buildDecisionRequest(ctx context.Context, state map[string]any, inputKey string, cfg decisionConfig) (clients.DecisionRequest, error) {
	input, err := loadStateString(state, inputKey)
	if err != nil {
		return clients.DecisionRequest{}, err
	}
	input = strings.TrimSpace(input)
	if input == "" {
		return clients.DecisionRequest{}, fmt.Errorf("state %q is empty", inputKey)
	}

	request := clients.DecisionRequest{Instructions: cfg.InputPrompt, Questions: cfg.Questions}
	switch cfg.InputMode {
	case decisionInputModeImage:
		dataURL, err := prepareImageDataURL(ctx, input)
		if err != nil {
			return clients.DecisionRequest{}, err
		}
		request.ImageDataURL = dataURL
	case decisionInputModeText:
		request.Text = input
	case decisionInputModeJSON:
		if !json.Valid([]byte(input)) {
			return clients.DecisionRequest{}, fmt.Errorf("state %q is not valid JSON", inputKey)
		}
		request.JSON = json.RawMessage(input)
	}
	return request, nil
}

type decisionAnswerOutput struct {
	Type          string             `json:"type"`
	Probability   *float64           `json:"probability,omitempty"`
	Choice        *string            `json:"choice,omitempty"`
	Score         *float64           `json:"score,omitempty"`
	Confidence    *float64           `json:"confidence,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
	Reason        string             `json:"reason,omitempty"`
}

func decisionAnswersOutput(result *clients.DecisionResult) map[string]decisionAnswerOutput {
	output := make(map[string]decisionAnswerOutput, len(result.Answers))
	for _, answer := range result.Answers {
		entry := decisionAnswerOutput{
			Type:        answer.Type,
			Probability: answer.Probability,
			Score:       answer.Score,
			Confidence:  answer.Confidence,
			Reason:      answer.Reason,
		}
		if answer.Type == clients.DecisionQuestionChoice {
			choice := answer.Choice
			entry.Choice = &choice
		}
		if len(answer.Probabilities) > 0 {
			entry.Probabilities = make(map[string]float64, len(answer.Probabilities))
			for _, probability := range answer.Probabilities {
				entry.Probabilities[probability.Value] = probability.Probability
			}
		}
		output[answer.Name] = entry
	}
	return output
}

// plainJSONValue round-trips a value through JSON so state holds only maps,
// slices, strings, numbers and booleans, the same shape as state_delta.
func plainJSONValue(value any) (any, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return nil, err
	}
	return decoded, nil
}
