package graphs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/smallnest/langgraphgo/graph"
)

const conditionNextKeyPrefix = "__condition_next:"

var conditionPathSegmentPattern = regexp.MustCompile(`^[a-zA-Z0-9_ -]+$`)

type conditionConfig struct {
	SourceKey     string `json:"source_key"`
	SourcePath    string `json:"source_path"`
	Operator      string `json:"operator"`
	Value         string `json:"value"`
	CaseSensitive bool   `json:"case_sensitive"`
	TrueTarget    string `json:"true_target"`
	FalseTarget   string `json:"false_target"`

	pathSegments []string
	numericValue float64
}

type ConditionRoutingResult struct {
	Node              *NodeToAdd
	ConditionalEdgeFn func(ctx context.Context, state map[string]any) string
	Config            conditionConfig
}

func parseConditionConfig(snapshotNode *SnapshotNode) (conditionConfig, error) {
	var cfg conditionConfig
	if err := json.Unmarshal([]byte(snapshotNode.Node.Config), &cfg); err != nil {
		return conditionConfig{}, fmt.Errorf("condition node %q: invalid config json: %w", snapshotNode.Node.NodeKey, err)
	}

	cfg.SourceKey = strings.TrimSpace(cfg.SourceKey)
	cfg.SourcePath = strings.TrimSpace(cfg.SourcePath)
	cfg.Operator = strings.ToLower(strings.TrimSpace(cfg.Operator))
	cfg.Value = strings.TrimSpace(cfg.Value)
	cfg.TrueTarget = strings.TrimSpace(cfg.TrueTarget)
	cfg.FalseTarget = strings.TrimSpace(cfg.FalseTarget)

	if cfg.SourceKey == "" {
		return conditionConfig{}, fmt.Errorf("condition node %q: config must specify source_key", snapshotNode.Node.NodeKey)
	}
	if cfg.SourcePath != "" {
		cfg.pathSegments = strings.Split(cfg.SourcePath, ".")
		for _, segment := range cfg.pathSegments {
			if !conditionPathSegmentPattern.MatchString(segment) {
				return conditionConfig{}, fmt.Errorf("condition node %q: source_path %q has an invalid segment", snapshotNode.Node.NodeKey, cfg.SourcePath)
			}
		}
	}
	switch cfg.Operator {
	case "contains", "equals":
	case "gt", "gte", "lt", "lte":
		number, err := parseFiniteNumber(cfg.Value)
		if err != nil {
			return conditionConfig{}, fmt.Errorf("condition node %q: value must be a finite number for operator %s", snapshotNode.Node.NodeKey, cfg.Operator)
		}
		cfg.numericValue = number
	default:
		return conditionConfig{}, fmt.Errorf("condition node %q: operator must be one of contains, equals, gt, gte, lt, lte", snapshotNode.Node.NodeKey)
	}
	if cfg.TrueTarget == "" {
		return conditionConfig{}, fmt.Errorf("condition node %q: config must specify true_target", snapshotNode.Node.NodeKey)
	}
	if cfg.FalseTarget == "" {
		return conditionConfig{}, fmt.Errorf("condition node %q: config must specify false_target", snapshotNode.Node.NodeKey)
	}

	return cfg, nil
}

func BuildConditionNode(snapshotNode *SnapshotNode) (*ConditionRoutingResult, error) {
	cfg, err := parseConditionConfig(snapshotNode)
	if err != nil {
		return nil, err
	}

	nextKey := conditionNextStateKey(snapshotNode.Node.NodeKey)

	return &ConditionRoutingResult{
		Node: &NodeToAdd{
			Name:        snapshotNode.Node.NodeKey,
			Description: snapshotNode.Node.NodeKey,
			Fn: func(ctx context.Context, state map[string]any) (map[string]any, error) {
				source, err := resolveConditionSource(state, cfg)
				if err != nil {
					return nil, fmt.Errorf("condition node %q: %w", snapshotNode.Node.NodeKey, err)
				}
				matched, err := evaluateConditionValue(source, cfg)
				if err != nil {
					return nil, fmt.Errorf("condition node %q: %w", snapshotNode.Node.NodeKey, err)
				}
				nextTarget := cfg.FalseTarget
				if matched {
					nextTarget = cfg.TrueTarget
				}

				delta := map[string]any{
					nextKey: nextTarget,
				}
				if snapshotNode.Node.OutputKey != nil {
					delta[*snapshotNode.Node.OutputKey] = matched
				}
				return delta, nil
			},
		},
		ConditionalEdgeFn: func(ctx context.Context, state map[string]any) string {
			if next, ok := state[nextKey].(string); ok {
				next = strings.TrimSpace(next)
				if next != "" {
					if next == graph.END {
						return graph.END
					}
					return next
				}
			}
			if cfg.FalseTarget == graph.END {
				return graph.END
			}
			return cfg.FalseTarget
		},
		Config: cfg,
	}, nil
}

func conditionNextStateKey(nodeKey string) string {
	return conditionNextKeyPrefix + nodeKey
}

func isNumericConditionOperator(operator string) bool {
	switch operator {
	case "gt", "gte", "lt", "lte":
		return true
	default:
		return false
	}
}

func parseFiniteNumber(raw string) (float64, error) {
	number, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil {
		return 0, err
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return 0, errors.New("number is not finite")
	}
	return number, nil
}

// resolveConditionSource reads source_key and walks source_path through
// map[string]any values. A string at source_key is parsed as JSON first when
// a path is set, so a condition can read a worker's structured output.
func resolveConditionSource(state map[string]any, cfg conditionConfig) (any, error) {
	value, exists := state[cfg.SourceKey]
	if len(cfg.pathSegments) == 0 {
		if !exists && isNumericConditionOperator(cfg.Operator) {
			return nil, fmt.Errorf("state is missing %q", cfg.SourceKey)
		}
		return value, nil
	}
	if !exists || value == nil {
		return nil, fmt.Errorf("state is missing %q for source_path %q", cfg.SourceKey, cfg.SourcePath)
	}
	if text, ok := value.(string); ok {
		var parsed any
		if err := json.Unmarshal([]byte(text), &parsed); err != nil {
			return nil, fmt.Errorf("state %q is not a JSON object for source_path %q", cfg.SourceKey, cfg.SourcePath)
		}
		value = parsed
	}
	for _, segment := range cfg.pathSegments {
		object, ok := value.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("source_path %q in %q does not resolve: %q is not inside an object", cfg.SourcePath, cfg.SourceKey, segment)
		}
		next, ok := object[segment]
		if !ok {
			return nil, fmt.Errorf("source_path %q in %q does not resolve: %q is missing", cfg.SourcePath, cfg.SourceKey, segment)
		}
		value = next
	}
	return value, nil
}

func evaluateConditionValue(source any, cfg conditionConfig) (bool, error) {
	if !isNumericConditionOperator(cfg.Operator) {
		return evaluateCondition(readConditionSourceValue(source), cfg), nil
	}
	number, ok := conditionNumber(source)
	if !ok {
		label := cfg.SourceKey
		if cfg.SourcePath != "" {
			label += "." + cfg.SourcePath
		}
		return false, fmt.Errorf("source %q is not numeric", label)
	}
	switch cfg.Operator {
	case "gt":
		return number > cfg.numericValue, nil
	case "gte":
		return number >= cfg.numericValue, nil
	case "lt":
		return number < cfg.numericValue, nil
	case "lte":
		return number <= cfg.numericValue, nil
	default:
		return false, fmt.Errorf("unknown operator %q", cfg.Operator)
	}
}

func conditionNumber(value any) (float64, bool) {
	var number float64
	switch typed := value.(type) {
	case float64:
		number = typed
	case float32:
		number = float64(typed)
	case int:
		number = float64(typed)
	case int8:
		number = float64(typed)
	case int16:
		number = float64(typed)
	case int32:
		number = float64(typed)
	case int64:
		number = float64(typed)
	case uint:
		number = float64(typed)
	case uint8:
		number = float64(typed)
	case uint16:
		number = float64(typed)
	case uint32:
		number = float64(typed)
	case uint64:
		number = float64(typed)
	case json.Number:
		parsed, err := parseFiniteNumber(typed.String())
		if err != nil {
			return 0, false
		}
		number = parsed
	case string:
		parsed, err := parseFiniteNumber(typed)
		if err != nil {
			return 0, false
		}
		number = parsed
	default:
		return 0, false
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return 0, false
	}
	return number, true
}

func evaluateCondition(source string, cfg conditionConfig) bool {
	left := source
	right := cfg.Value
	if !cfg.CaseSensitive {
		left = strings.ToLower(left)
		right = strings.ToLower(right)
	}

	switch cfg.Operator {
	case "contains":
		return strings.Contains(left, right)
	case "equals":
		return left == right
	default:
		return false
	}
}

func readConditionSourceValue(value any) string {
	switch typed := value.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(typed)
	case []byte:
		return strings.TrimSpace(string(typed))
	default:
		return strings.TrimSpace(fmt.Sprint(value))
	}
}
