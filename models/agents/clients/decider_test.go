package clients

import (
	"strings"
	"testing"
)

func TestDecisionAdapterSelection(t *testing.T) {
	adapter, err := DecisionAdapter("OPENAI", `{"decision_adapter":"openai_decisions"}`)
	if err != nil || adapter != DecisionAdapterOpenAI {
		t.Fatalf("expected openai_decisions, got %q, %v", adapter, err)
	}
	adapter, err = DecisionAdapter("TYPESAFE", `{"decision_adapter":"typesafe_systemone"}`)
	if err != nil || adapter != DecisionAdapterTypeSafe {
		t.Fatalf("expected typesafe_systemone, got %q, %v", adapter, err)
	}
	for label, tc := range map[string]struct{ provider, config string }{
		"invalid json":   {"OPENAI", `{`},
		"missing":        {"OPENAI", `{}`},
		"empty config":   {"OPENAI", ``},
		"not a string":   {"OPENAI", `{"decision_adapter":3}`},
		"unknown":        {"OPENAI", `{"decision_adapter":"magic"}`},
		"wrong provider": {"REPLICATE", `{"decision_adapter":"openai_decisions"}`},
		"other adapter":  {"OPENAI", `{"decision_adapter":"typesafe_systemone"}`},
	} {
		if _, err := DecisionAdapter(tc.provider, tc.config); err == nil {
			t.Fatalf("%s: DecisionAdapter expected an error", label)
		}
		if _, err := NewDecider(tc.provider, "gpt-6-luna", tc.config); err == nil {
			t.Fatalf("%s: NewDecider expected an error", label)
		}
	}
}

func testDecisionQuestions() []DecisionQuestion {
	return []DecisionQuestion{
		{Name: "sharp", Type: DecisionQuestionPredicate, Instructions: "sharp"},
		{Name: "doc_type", Type: DecisionQuestionChoice, Instructions: "kind", Choices: []DecisionOption{{Value: "receipt"}, {Value: "invoice"}}},
		{Name: "legibility", Type: DecisionQuestionScore, Instructions: "legible", Levels: []DecisionOption{{Value: "low"}, {Value: "high"}}},
	}
}

func testDecisionAnswers() []DecisionAnswer {
	p, c, s := 0.9, 0.8, 0.7
	return []DecisionAnswer{
		{Name: "sharp", Type: DecisionQuestionPredicate, Probability: &p},
		{Name: "doc_type", Type: DecisionQuestionChoice, Choice: "receipt", Confidence: &c, Probabilities: []DecisionProbability{{Value: "receipt", Probability: 0.8}, {Value: "invoice", Probability: 0.2}}},
		{Name: "legibility", Type: DecisionQuestionScore, Score: &s, Confidence: &c, Probabilities: []DecisionProbability{{Value: "low", Probability: 0.3}, {Value: "high", Probability: 0.7}}},
	}
}

func TestValidateDecisionResult(t *testing.T) {
	if err := ValidateDecisionResult(testDecisionQuestions(), &DecisionResult{Answers: testDecisionAnswers()}); err != nil {
		t.Fatalf("valid result rejected: %v", err)
	}
	outside := 1.2
	cases := map[string]struct {
		mutate   func([]DecisionAnswer) []DecisionAnswer
		question string
	}{
		"missing answer": {func(a []DecisionAnswer) []DecisionAnswer { return a[:2] }, "legibility"},
		"duplicate":      {func(a []DecisionAnswer) []DecisionAnswer { return append(a, a[0]) }, "sharp"},
		"unknown name":   {func(a []DecisionAnswer) []DecisionAnswer { a[0].Name = "blurry"; return a }, "blurry"},
		"refusal": {func(a []DecisionAnswer) []DecisionAnswer {
			a[1] = DecisionAnswer{Name: "doc_type", Refused: true}
			return a
		}, "doc_type"},
		"type mismatch":   {func(a []DecisionAnswer) []DecisionAnswer { a[0].Type = DecisionQuestionScore; return a }, "sharp"},
		"no probability":  {func(a []DecisionAnswer) []DecisionAnswer { a[0].Probability = nil; return a }, "sharp"},
		"foreign choice":  {func(a []DecisionAnswer) []DecisionAnswer { a[1].Choice = "menu"; return a }, "doc_type"},
		"no score":        {func(a []DecisionAnswer) []DecisionAnswer { a[2].Score = nil; return a }, "legibility"},
		"probability > 1": {func(a []DecisionAnswer) []DecisionAnswer { a[0].Probability = &outside; return a }, "sharp"},
		"confidence > 1":  {func(a []DecisionAnswer) []DecisionAnswer { a[1].Confidence = &outside; return a }, "doc_type"},
		"list prob < 0": {func(a []DecisionAnswer) []DecisionAnswer {
			a[2].Probabilities = []DecisionProbability{{Value: "low", Probability: -0.1}}
			return a
		}, "legibility"},
	}
	for label, tc := range cases {
		err := ValidateDecisionResult(testDecisionQuestions(), &DecisionResult{Answers: tc.mutate(testDecisionAnswers())})
		if err == nil || !strings.Contains(err.Error(), `"`+tc.question+`"`) {
			t.Fatalf("%s: expected error naming %q, got %v", label, tc.question, err)
		}
	}
	if err := ValidateDecisionResult(testDecisionQuestions(), nil); err == nil {
		t.Fatal("expected error for nil result")
	}
}
