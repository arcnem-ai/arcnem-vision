package graphs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

type fakeDecider struct {
	decide   func(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error)
	requests []clients.DecisionRequest
}

func (d *fakeDecider) Decide(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error) {
	d.requests = append(d.requests, request)
	return d.decide(ctx, request)
}

func unexpectedDeciderFactory(model *dbmodels.Model) (clients.Decider, error) {
	return nil, errors.New("unexpected decider request for " + model.Name)
}

func decisionModel() *dbmodels.Model {
	return &dbmodels.Model{Provider: "OPENAI", Name: "gpt-6-luna", Config: `{"decision_adapter":"openai_decisions"}`}
}

func floatPtr(value float64) *float64 {
	return &value
}

func decisionSnapshotNode(config string) *SnapshotNode {
	return &SnapshotNode{
		Node: &dbmodels.AgentGraphNode{
			NodeKey:   "quality_gate",
			NodeType:  "decision",
			InputKey:  stringPtr("ocr_text"),
			OutputKey: stringPtr("quality"),
			Config:    config,
		},
		Model: decisionModel(),
	}
}

const threeQuestionDecisionConfig = `{"input_mode":"text","input_prompt":"Shared context","questions":[
	{"name":"sharp","type":"predicate","instructions":"The text is sharp."},
	{"name":"doc_type","type":"choice","instructions":"Kind of document?","choices":[{"value":"receipt"},{"value":"invoice"},{"value":"other","description":"Anything else"}]},
	{"name":"legibility","type":"score","instructions":"How legible?","levels":[{"value":"unreadable"},{"value":"partly readable"},{"value":"clear"}]}
]}`

func threeAnswerResult() *clients.DecisionResult {
	return &clients.DecisionResult{
		Answers: []clients.DecisionAnswer{
			{Name: "sharp", Type: "predicate", Probability: floatPtr(0.93)},
			{Name: "doc_type", Type: "choice", Choice: "receipt", Confidence: floatPtr(0.88), Probabilities: []clients.DecisionProbability{
				{Value: "receipt", Probability: 0.88}, {Value: "invoice", Probability: 0.09}, {Value: "other", Probability: 0.03},
			}},
			{Name: "legibility", Type: "score", Score: floatPtr(1.7), Confidence: floatPtr(0.8), Probabilities: []clients.DecisionProbability{
				{Value: "unreadable", Probability: 0.05}, {Value: "partly readable", Probability: 0.2}, {Value: "clear", Probability: 0.75},
			}},
		},
		Usage: clients.DecisionUsage{InputTokens: 1234, CachedInputTokens: 10, CacheWriteTokens: 2},
	}
}

func TestParseDecisionConfigRules(t *testing.T) {
	if _, err := parseDecisionConfig(decisionSnapshotNode(threeQuestionDecisionConfig)); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	manyQuestions := make([]string, 401)
	for i := range manyQuestions {
		manyQuestions[i] = fmt.Sprintf(`{"name":"q%d","type":"predicate","instructions":"x"}`, i)
	}
	invalid := map[string]string{
		"missing input_mode":    `{"questions":[{"name":"a","type":"predicate","instructions":"x"}]}`,
		"unknown input_mode":    `{"input_mode":"audio","questions":[{"name":"a","type":"predicate","instructions":"x"}]}`,
		"no questions":          `{"input_mode":"text","questions":[]}`,
		"too many questions":    `{"input_mode":"text","questions":[` + strings.Join(manyQuestions, ",") + `]}`,
		"bad name":              `{"input_mode":"text","questions":[{"name":"1a","type":"predicate","instructions":"x"}]}`,
		"dotted name":           `{"input_mode":"text","questions":[{"name":"a.b","type":"predicate","instructions":"x"}]}`,
		"duplicate name":        `{"input_mode":"text","questions":[{"name":"a","type":"predicate","instructions":"x"},{"name":"a","type":"predicate","instructions":"y"}]}`,
		"unknown type":          `{"input_mode":"text","questions":[{"name":"a","type":"rank","instructions":"x"}]}`,
		"empty instructions":    `{"input_mode":"text","questions":[{"name":"a","type":"predicate","instructions":"  "}]}`,
		"one choice":            `{"input_mode":"text","questions":[{"name":"a","type":"choice","instructions":"x","choices":[{"value":"a"}]}]}`,
		"duplicate choice":      `{"input_mode":"text","questions":[{"name":"a","type":"choice","instructions":"x","choices":[{"value":"a"},{"value":"a"}]}]}`,
		"empty choice":          `{"input_mode":"text","questions":[{"name":"a","type":"choice","instructions":"x","choices":[{"value":"a"},{"value":" "}]}]}`,
		"choice with levels":    `{"input_mode":"text","questions":[{"name":"a","type":"choice","instructions":"x","choices":[{"value":"a"},{"value":"b"}],"levels":[{"value":"a"},{"value":"b"}]}]}`,
		"one level":             `{"input_mode":"text","questions":[{"name":"a","type":"score","instructions":"x","levels":[{"value":"a"}]}]}`,
		"eleven levels":         `{"input_mode":"text","questions":[{"name":"a","type":"score","instructions":"x","levels":[{"value":"1"},{"value":"2"},{"value":"3"},{"value":"4"},{"value":"5"},{"value":"6"},{"value":"7"},{"value":"8"},{"value":"9"},{"value":"10"},{"value":"11"}]}]}`,
		"score with choices":    `{"input_mode":"text","questions":[{"name":"a","type":"score","instructions":"x","levels":[{"value":"a"},{"value":"b"}],"choices":[{"value":"a"},{"value":"b"}]}]}`,
		"predicate with choice": `{"input_mode":"text","questions":[{"name":"a","type":"predicate","instructions":"x","choices":[{"value":"a"},{"value":"b"}]}]}`,
		"invalid json":          `{`,
	}
	for label, config := range invalid {
		if _, err := parseDecisionConfig(decisionSnapshotNode(config)); err == nil {
			t.Fatalf("%s: expected an error", label)
		}
	}
}

func TestBuildDecisionNodeWritesPlainAnswersAndProvenance(t *testing.T) {
	decider := &fakeDecider{decide: func(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error) {
		return threeAnswerResult(), nil
	}}
	built, err := BuildDecisionNode(decisionSnapshotNode(threeQuestionDecisionConfig), decider)
	if err != nil {
		t.Fatalf("BuildDecisionNode returned error: %v", err)
	}
	delta, err := built.Fn(context.Background(), map[string]any{"ocr_text": "SECRET INPUT TEXT"})
	if err != nil {
		t.Fatalf("decision node returned error: %v", err)
	}

	request := decider.requests[0]
	if request.Text != "SECRET INPUT TEXT" || request.Instructions != "Shared context" || len(request.Questions) != 3 {
		t.Fatalf("unexpected request: %#v", request)
	}

	answers, ok := delta["quality"].(map[string]any)
	if !ok {
		t.Fatalf("answers are not a plain map: %#v", delta["quality"])
	}
	wantAnswers := map[string]any{
		"sharp":      map[string]any{"type": "predicate", "probability": 0.93},
		"doc_type":   map[string]any{"type": "choice", "choice": "receipt", "confidence": 0.88, "probabilities": map[string]any{"receipt": 0.88, "invoice": 0.09, "other": 0.03}},
		"legibility": map[string]any{"type": "score", "score": 1.7, "confidence": 0.8, "probabilities": map[string]any{"unreadable": 0.05, "partly readable": 0.2, "clear": 0.75}},
	}
	gotJSON, _ := json.Marshal(answers)
	wantJSON, _ := json.Marshal(wantAnswers)
	if string(gotJSON) != string(wantJSON) {
		t.Fatalf("answers mismatch\n got: %s\nwant: %s", gotJSON, wantJSON)
	}

	provenance, ok := delta[decisionProvenanceStateKey("quality_gate")].(map[string]any)
	if !ok {
		t.Fatalf("provenance is not a plain map: %#v", delta[decisionProvenanceStateKey("quality_gate")])
	}
	if provenance["provider"] != "OPENAI" || provenance["model"] != "gpt-6-luna" || provenance["adapter"] != "openai_decisions" || provenance["input_mode"] != "text" {
		t.Fatalf("unexpected provenance: %#v", provenance)
	}
	usage, _ := provenance["usage"].(map[string]any)
	if usage["input_tokens"] != float64(1234) || usage["cached_input_tokens"] != float64(10) || usage["cache_write_tokens"] != float64(2) {
		t.Fatalf("unexpected usage: %#v", usage)
	}
	if _, ok := provenance["latency_ms"].(float64); !ok {
		t.Fatalf("latency_ms missing: %#v", provenance)
	}
	questions, _ := provenance["questions"].([]any)
	if len(questions) != 3 {
		t.Fatalf("expected three questions in provenance, got %#v", provenance["questions"])
	}
	provenanceJSON, _ := json.Marshal(provenance)
	if strings.Contains(string(provenanceJSON), "SECRET INPUT TEXT") {
		t.Fatalf("provenance leaked input: %s", provenanceJSON)
	}
}

func TestBuildDecisionNodeJSONInput(t *testing.T) {
	config := `{"input_mode":"json","questions":[{"name":"sharp","type":"predicate","instructions":"x"}]}`
	decider := &fakeDecider{decide: func(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error) {
		return &clients.DecisionResult{Answers: []clients.DecisionAnswer{{Name: "sharp", Type: "predicate", Probability: floatPtr(0.5)}}}, nil
	}}
	built, err := BuildDecisionNode(decisionSnapshotNode(config), decider)
	if err != nil {
		t.Fatalf("BuildDecisionNode returned error: %v", err)
	}
	if _, err := built.Fn(context.Background(), map[string]any{"ocr_text": `{"a":1}`}); err != nil {
		t.Fatalf("json input returned error: %v", err)
	}
	if string(decider.requests[0].JSON) != `{"a":1}` {
		t.Fatalf("unexpected JSON input: %s", decider.requests[0].JSON)
	}
	if _, err := built.Fn(context.Background(), map[string]any{"ocr_text": `not json`}); err == nil {
		t.Fatal("expected an error for invalid JSON input")
	}
}

func TestBuildDecisionNodeInputAndResultErrors(t *testing.T) {
	refusing := &fakeDecider{decide: func(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error) {
		result := threeAnswerResult()
		result.Answers[1] = clients.DecisionAnswer{Name: "doc_type", Refused: true}
		return result, nil
	}}
	built, err := BuildDecisionNode(decisionSnapshotNode(threeQuestionDecisionConfig), refusing)
	if err != nil {
		t.Fatalf("BuildDecisionNode returned error: %v", err)
	}
	_, err = built.Fn(context.Background(), map[string]any{"ocr_text": "text"})
	if err == nil || !strings.Contains(err.Error(), `"quality_gate"`) || !strings.Contains(err.Error(), `"doc_type"`) {
		t.Fatalf("expected refusal error naming node and question, got %v", err)
	}

	if _, err := built.Fn(context.Background(), map[string]any{}); err == nil || !strings.Contains(err.Error(), "quality_gate") {
		t.Fatalf("expected missing input error, got %v", err)
	}
	if _, err := built.Fn(context.Background(), map[string]any{"ocr_text": "   "}); err == nil {
		t.Fatal("expected empty input error")
	}
	if len(refusing.requests) != 1 {
		t.Fatalf("decider should not be called without input, got %d calls", len(refusing.requests))
	}
}

func TestValidateDecisionNodeRejectsBadRecords(t *testing.T) {
	noModel := decisionSnapshotNode(threeQuestionDecisionConfig)
	noModel.Model = nil
	chatModel := decisionSnapshotNode(threeQuestionDecisionConfig)
	chatModel.Model = &dbmodels.Model{Provider: "OPENAI", Name: "gpt-4.1-mini", Config: `{}`}
	withTools := decisionSnapshotNode(threeQuestionDecisionConfig)
	withTools.Tools = []*dbmodels.Tool{{Name: "ocr"}}
	noInput := decisionSnapshotNode(threeQuestionDecisionConfig)
	noInput.Node.InputKey = nil
	noOutput := decisionSnapshotNode(threeQuestionDecisionConfig)
	noOutput.Node.OutputKey = stringPtr(" ")

	for label, node := range map[string]*SnapshotNode{
		"no model": noModel, "chat model": chatModel, "tools": withTools, "no input key": noInput, "no output key": noOutput,
	} {
		if err := validateDecisionNode(node); err == nil {
			t.Fatalf("%s: expected validation error", label)
		}
	}
}

func TestBuildDecisionNodeImageInputSendsDataURL(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(encoded.Bytes())
	}))
	defer server.Close()

	decider := &fakeDecider{decide: func(ctx context.Context, request clients.DecisionRequest) (*clients.DecisionResult, error) {
		return &clients.DecisionResult{Answers: []clients.DecisionAnswer{{Name: "sharp", Type: "predicate", Probability: floatPtr(0.9)}}}, nil
	}}
	node := decisionSnapshotNode(`{"input_mode":"image_url","questions":[{"name":"sharp","type":"predicate","instructions":"x"}]}`)
	node.Node.InputKey = stringPtr("temp_url")
	built, err := BuildDecisionNode(node, decider)
	if err != nil {
		t.Fatalf("BuildDecisionNode returned error: %v", err)
	}
	signedURL := server.URL + "/image.png?X-Amz-Signature=secret"
	delta, err := built.Fn(context.Background(), map[string]any{"temp_url": signedURL})
	if err != nil {
		t.Fatalf("decision node returned error: %v", err)
	}
	if !strings.HasPrefix(decider.requests[0].ImageDataURL, "data:image/") {
		t.Fatalf("expected a data URL, got %.40q", decider.requests[0].ImageDataURL)
	}
	provenanceJSON, _ := json.Marshal(delta[decisionProvenanceStateKey("quality_gate")])
	if strings.Contains(string(provenanceJSON), "secret") || strings.Contains(string(provenanceJSON), "data:image") {
		t.Fatalf("provenance leaked input: %s", provenanceJSON)
	}
}
