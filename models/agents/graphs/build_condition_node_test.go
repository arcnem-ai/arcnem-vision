package graphs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

func TestBuildConditionNodeContainsCaseInsensitive(t *testing.T) {
	outputKey := "matched"
	result, err := BuildConditionNode(&SnapshotNode{
		Node: &dbmodels.AgentGraphNode{
			NodeKey:   "route_keyword",
			NodeType:  "condition",
			OutputKey: &outputKey,
			Config:    `{"source_key":"ocr_text","operator":"contains","value":"urgent","true_target":"urgent_worker","false_target":"general_worker"}`,
		},
	})
	if err != nil {
		t.Fatalf("BuildConditionNode returned error: %v", err)
	}

	delta, err := result.Node.Fn(context.Background(), map[string]any{
		"ocr_text": "This label says URGENT action needed.",
	})
	if err != nil {
		t.Fatalf("condition node fn returned error: %v", err)
	}
	if got := delta[outputKey]; got != true {
		t.Fatalf("expected boolean output true, got %#v", got)
	}

	next := result.ConditionalEdgeFn(context.Background(), map[string]any{
		conditionNextStateKey("route_keyword"): delta[conditionNextStateKey("route_keyword")],
	})
	if next != "urgent_worker" {
		t.Fatalf("expected urgent_worker, got %q", next)
	}
}

func TestBuildConditionNodeEqualsCaseSensitiveFalseBranchToEnd(t *testing.T) {
	result, err := BuildConditionNode(&SnapshotNode{
		Node: &dbmodels.AgentGraphNode{
			NodeKey:  "route_exact",
			NodeType: "condition",
			Config:   `{"source_key":"ocr_text","operator":"equals","value":"coca cola","case_sensitive":true,"true_target":"brand_worker","false_target":"END"}`,
		},
	})
	if err != nil {
		t.Fatalf("BuildConditionNode returned error: %v", err)
	}

	delta, err := result.Node.Fn(context.Background(), map[string]any{
		"ocr_text": "Coca Cola",
	})
	if err != nil {
		t.Fatalf("condition node fn returned error: %v", err)
	}

	next := result.ConditionalEdgeFn(context.Background(), map[string]any{
		conditionNextStateKey("route_exact"): delta[conditionNextStateKey("route_exact")],
	})
	if next != "END" {
		t.Fatalf("expected END, got %q", next)
	}
}

func TestBuildConditionNodeMissingSourceFallsBackToFalseTarget(t *testing.T) {
	result, err := BuildConditionNode(&SnapshotNode{
		Node: &dbmodels.AgentGraphNode{
			NodeKey:  "route_missing",
			NodeType: "condition",
			Config:   `{"source_key":"ocr_text","operator":"contains","value":"urgent","true_target":"urgent_worker","false_target":"general_worker"}`,
		},
	})
	if err != nil {
		t.Fatalf("BuildConditionNode returned error: %v", err)
	}

	delta, err := result.Node.Fn(context.Background(), map[string]any{})
	if err != nil {
		t.Fatalf("condition node fn returned error: %v", err)
	}

	next := result.ConditionalEdgeFn(context.Background(), map[string]any{
		conditionNextStateKey("route_missing"): delta[conditionNextStateKey("route_missing")],
	})
	if next != "general_worker" {
		t.Fatalf("expected general_worker, got %q", next)
	}
}

func buildTestCondition(t *testing.T, config string) *ConditionRoutingResult {
	t.Helper()
	result, err := BuildConditionNode(&SnapshotNode{
		Node: &dbmodels.AgentGraphNode{NodeKey: "route_numeric", NodeType: "condition", Config: config},
	})
	if err != nil {
		t.Fatalf("BuildConditionNode returned error: %v", err)
	}
	return result
}

func runTestCondition(t *testing.T, result *ConditionRoutingResult, state map[string]any) (string, error) {
	t.Helper()
	delta, err := result.Node.Fn(context.Background(), state)
	if err != nil {
		return "", err
	}
	return result.ConditionalEdgeFn(context.Background(), map[string]any{
		conditionNextStateKey("route_numeric"): delta[conditionNextStateKey("route_numeric")],
	}), nil
}

func TestBuildConditionNodeNumericOperators(t *testing.T) {
	cases := []struct {
		operator string
		source   any
		want     string
	}{
		{"gt", 0.81, "yes"},
		{"gt", 0.8, "no"},
		{"gte", 0.8, "yes"},
		{"gte", 0.79, "no"},
		{"lt", 0.79, "yes"},
		{"lt", 0.8, "no"},
		{"lte", 0.8, "yes"},
		{"lte", 0.81, "no"},
		{"gte", 1, "yes"},
		{"gte", "0.9", "yes"},
		{"gte", json.Number("0.5"), "no"},
	}
	for _, tc := range cases {
		result := buildTestCondition(t, `{"source_key":"score","operator":"`+tc.operator+`","value":"0.8","true_target":"yes","false_target":"no"}`)
		got, err := runTestCondition(t, result, map[string]any{"score": tc.source})
		if err != nil {
			t.Fatalf("%s %v: unexpected error %v", tc.operator, tc.source, err)
		}
		if got != tc.want {
			t.Fatalf("%s %v: expected %s, got %s", tc.operator, tc.source, tc.want, got)
		}
	}
}

func TestBuildConditionNodeSourcePathIntoMapAndJSONString(t *testing.T) {
	result := buildTestCondition(t, `{"source_key":"quality","source_path":"sharp.probability","operator":"gte","value":"0.8","true_target":"yes","false_target":"no"}`)
	got, err := runTestCondition(t, result, map[string]any{
		"quality": map[string]any{"sharp": map[string]any{"type": "predicate", "probability": 0.93}},
	})
	if err != nil || got != "yes" {
		t.Fatalf("map source: got %q, %v", got, err)
	}
	got, err = runTestCondition(t, result, map[string]any{
		"quality": `{"sharp":{"probability":0.41}}`,
	})
	if err != nil || got != "no" {
		t.Fatalf("json string source: got %q, %v", got, err)
	}

	equals := buildTestCondition(t, `{"source_key":"quality","source_path":"doc_type.choice","operator":"equals","value":"receipt","true_target":"yes","false_target":"no"}`)
	got, err = runTestCondition(t, equals, map[string]any{
		"quality": map[string]any{"doc_type": map[string]any{"choice": "Receipt"}},
	})
	if err != nil || got != "yes" {
		t.Fatalf("equals on path: got %q, %v", got, err)
	}
}

func TestBuildConditionNodeSourceErrors(t *testing.T) {
	pathCondition := buildTestCondition(t, `{"source_key":"quality","source_path":"sharp.probability","operator":"gte","value":"0.8","true_target":"yes","false_target":"no"}`)
	if _, err := runTestCondition(t, pathCondition, map[string]any{"quality": map[string]any{"other": 1.0}}); err == nil || !strings.Contains(err.Error(), "route_numeric") || !strings.Contains(err.Error(), "sharp.probability") {
		t.Fatalf("expected missing path error naming node and path, got %v", err)
	}
	if _, err := runTestCondition(t, pathCondition, map[string]any{}); err == nil {
		t.Fatal("expected error for missing source_key with source_path")
	}
	if _, err := runTestCondition(t, pathCondition, map[string]any{"quality": map[string]any{"sharp": "not json"}}); err == nil {
		t.Fatal("expected error for non-object path segment")
	}

	numeric := buildTestCondition(t, `{"source_key":"score","operator":"gt","value":"1","true_target":"yes","false_target":"no"}`)
	if _, err := runTestCondition(t, numeric, map[string]any{}); err == nil {
		t.Fatal("expected error for missing source_key with numeric operator")
	}
	if _, err := runTestCondition(t, numeric, map[string]any{"score": "high"}); err == nil {
		t.Fatal("expected error for non-numeric source")
	}
}

func TestParseConditionConfigRejectsInvalidNumericValueAndPath(t *testing.T) {
	for _, config := range []string{
		`{"source_key":"score","operator":"gt","value":"high","true_target":"yes","false_target":"no"}`,
		`{"source_key":"score","operator":"gt","value":"NaN","true_target":"yes","false_target":"no"}`,
		`{"source_key":"score","operator":"gt","value":"Inf","true_target":"yes","false_target":"no"}`,
		`{"source_key":"score","source_path":"a..b","operator":"gt","value":"1","true_target":"yes","false_target":"no"}`,
		`{"source_key":"score","operator":"between","value":"1","true_target":"yes","false_target":"no"}`,
	} {
		if _, err := BuildConditionNode(&SnapshotNode{Node: &dbmodels.AgentGraphNode{NodeKey: "bad", NodeType: "condition", Config: config}}); err == nil {
			t.Fatalf("expected config error for %s", config)
		}
	}
}
