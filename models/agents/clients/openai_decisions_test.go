package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testDecisionResponse = `{
	"model": "gpt-6-luna",
	"answers": [
		{"type": "predicate", "name": "sharp", "probability": 0.93},
		{"type": "choice", "name": "doc_type", "choice": "receipt", "confidence": 0.88,
		 "probabilities": [{"value": "receipt", "probability": 0.88}, {"value": "invoice", "probability": 0.12}]},
		{"type": "score", "name": "legibility", "score": 1.4, "confidence": 0.6,
		 "probabilities": [{"value": 0, "label": "low", "probability": 0.2}, {"value": 1, "label": "high", "probability": 0.8}]},
		{"type": "refusal", "name": "faces"}
	],
	"usage": {"input_tokens": 1200, "input_tokens_details": {"cached_tokens": 100, "cache_write_tokens": 7}, "output_tokens": 0, "total_tokens": 1200}
}`

func newTestDecider(t *testing.T, handler http.HandlerFunc) *OpenAIDecider {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	t.Setenv("OPENAI_API_KEY", "test-key")
	decider, err := newOpenAIDecider("gpt-6-luna", "")
	if err != nil {
		t.Fatalf("newOpenAIDecider returned error: %v", err)
	}
	decider.baseURL = server.URL + "/v1"
	return decider
}

func testDecisionRequest() DecisionRequest {
	return DecisionRequest{
		Instructions: "Shared context",
		Text:         "private text",
		ImageDataURL: "data:image/png;base64,AAAA",
		JSON:         json.RawMessage(`{"total":12}`),
		Questions: append(testDecisionQuestions(), DecisionQuestion{
			Name: "faces", Type: DecisionQuestionPredicate, Instructions: "faces",
		}),
	}
}

func TestOpenAIDeciderRequestAndResponseMapping(t *testing.T) {
	var body map[string]any
	decider := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/decisions" {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("unexpected auth header %q", r.Header.Get("Authorization"))
		}
		raw, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Errorf("request body is not JSON: %v", err)
		}
		_, _ = w.Write([]byte(testDecisionResponse))
	})

	request := testDecisionRequest()
	request.Questions[1].Choices[1].Description = "A bill"
	result, err := decider.Decide(context.Background(), request)
	if err != nil {
		t.Fatalf("Decide returned error: %v", err)
	}

	wantBody := `{"input":[{"content":[{"text":"Shared context","type":"input_text"},{"text":"private text","type":"input_text"},{"image_url":"data:image/png;base64,AAAA","type":"input_image"},{"data":{"total":12},"type":"input_json"}],"role":"user"}],"model":"gpt-6-luna","questions":[{"instructions":"sharp","name":"sharp","type":"predicate"},{"choices":[{"value":"receipt"},{"description":"A bill","value":"invoice"}],"instructions":"kind","name":"doc_type","type":"choice"},{"instructions":"legible","levels":[{"label":"low"},{"label":"high"}],"name":"legibility","type":"score"},{"instructions":"faces","name":"faces","type":"predicate"}]}`
	gotBody, _ := json.Marshal(body)
	if string(gotBody) != wantBody {
		t.Fatalf("request body mismatch\n got: %s\nwant: %s", gotBody, wantBody)
	}

	if len(result.Answers) != 4 {
		t.Fatalf("expected 4 answers, got %#v", result.Answers)
	}
	if a := result.Answers[0]; a.Type != "predicate" || a.Name != "sharp" || *a.Probability != 0.93 {
		t.Fatalf("unexpected predicate answer %#v", a)
	}
	if a := result.Answers[1]; a.Choice != "receipt" || *a.Confidence != 0.88 || len(a.Probabilities) != 2 || a.Probabilities[1] != (DecisionProbability{Value: "invoice", Probability: 0.12}) {
		t.Fatalf("unexpected choice answer %#v", a)
	}
	if a := result.Answers[2]; *a.Score != 1.4 || a.Probabilities[1] != (DecisionProbability{Value: "high", Probability: 0.8}) {
		t.Fatalf("unexpected score answer %#v", a)
	}
	if a := result.Answers[3]; !a.Refused || a.Name != "faces" {
		t.Fatalf("unexpected refusal answer %#v", a)
	}
	if result.Usage != (DecisionUsage{InputTokens: 1200, CachedInputTokens: 100, CacheWriteTokens: 7}) {
		t.Fatalf("unexpected usage %#v", result.Usage)
	}
	if err := ValidateDecisionResult(request.Questions, result); err == nil || !strings.Contains(err.Error(), `"faces"`) {
		t.Fatalf("expected refusal validation error, got %v", err)
	}
}

func TestOpenAIDeciderErrors(t *testing.T) {
	calls := 0
	decider := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"bad image private text","type":"invalid_request_error","code":"invalid_image"}}`))
	})
	_, err := decider.Decide(context.Background(), testDecisionRequest())
	var apiErr *DecisionAPIError
	if !errors.As(err, &apiErr) || apiErr.HTTPStatusCode != 400 || apiErr.Code != "invalid_image" || calls != 1 {
		t.Fatalf("expected DecisionAPIError 400 invalid_image after one call, got %v (calls=%d)", err, calls)
	}
	if strings.Contains(err.Error(), "private") {
		t.Fatalf("error leaked content: %v", err)
	}

	notJSON := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`private text <html>`))
	})
	_, err = notJSON.Decide(context.Background(), testDecisionRequest())
	var responseErr *DecisionResponseError
	if !errors.As(err, &responseErr) || strings.Contains(err.Error(), "private") {
		t.Fatalf("expected content-safe DecisionResponseError, got %v", err)
	}

	unknownType := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"answers":[{"type":"ranking","name":"sharp"}]}`))
	})
	if _, err := unknownType.Decide(context.Background(), testDecisionRequest()); !errors.As(err, &responseErr) {
		t.Fatalf("expected DecisionResponseError for unknown type, got %v", err)
	}

	t.Setenv("OPENAI_API_KEY", "")
	if _, err := newOpenAIDecider("gpt-6-luna", ""); err == nil || err.Error() != "OPENAI_API_KEY not set" {
		t.Fatalf("expected missing key error, got %v", err)
	}
}

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var logs bytes.Buffer
	previousOutput, previousFlags, previousPrefix := log.Writer(), log.Flags(), log.Prefix()
	log.SetOutput(&logs)
	log.SetFlags(0)
	log.SetPrefix("")
	t.Cleanup(func() {
		log.SetOutput(previousOutput)
		log.SetFlags(previousFlags)
		log.SetPrefix(previousPrefix)
	})
	return &logs
}

func TestDeciderRetry(t *testing.T) {
	logs := captureLogs(t)

	calls := 0
	flaky := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(testDecisionResponse))
	})
	result, err := WithDeciderRetry(flaky, "quality_gate", "OPENAI", "gpt-6-luna").Decide(context.Background(), testDecisionRequest())
	if err != nil || calls != 2 || len(result.Answers) != 4 {
		t.Fatalf("expected success on second attempt, got %v (calls=%d)", err, calls)
	}

	badCalls := 0
	bad := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		badCalls++
		w.WriteHeader(http.StatusBadRequest)
	})
	_, err = WithDeciderRetry(bad, "quality_gate", "OPENAI", "gpt-6-luna").Decide(context.Background(), testDecisionRequest())
	if err == nil || err.Error() != "provider request failed (status=400)" || badCalls != 1 {
		t.Fatalf("expected one attempt and status 400, got %v (calls=%d)", err, badCalls)
	}

	garbled := newTestDecider(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`not json`))
	})
	_, err = WithDeciderRetry(garbled, "quality_gate", "OPENAI", "gpt-6-luna").Decide(context.Background(), testDecisionRequest())
	var responseErr *DecisionResponseError
	if !errors.As(err, &responseErr) || responseErr.Reason != "response body is not valid JSON" {
		t.Fatalf("expected DecisionResponseError through retry, got %v", err)
	}

	output := logs.String()
	if !strings.Contains(output, `node="quality_gate"`) || !strings.Contains(output, "latency_ms=") {
		t.Fatalf("expected provider diagnostics, got %s", output)
	}
	for _, secret := range []string{"private text", "Shared context", "AAAA", "test-key", "total"} {
		if strings.Contains(output, secret) {
			t.Fatalf("log leaked %q: %s", secret, output)
		}
	}
}
