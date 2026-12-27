package clients

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

const (
	testGeminiDecider       = "gemini-decision-2"
	testGeminiDeciderConfig = `{"decision_adapter":"google_decisions"}`
	testGeminiDecisionReply = `{"answers":{
		"sharp":{"type":"noul","noul":0.07,"confidence":0.93},
		"doc_type":{"type":"choice","choice":"receipt","confidence":0.7,"probabilities":{"invoice":0.12,"receipt":0.88}},
		"legibility":{"type":"score","score":0.8,"confidence":0.6,"legend":{"0":"low","1":"high"},"probabilities":{"0":0.2,"1":0.8}}
	},"usage":{"total_input_tokens":120,"total_output_tokens":0}}`
)

func newTestGeminiDecider(t *testing.T, status int, reply string) (Decider, *[]string) {
	t.Helper()
	t.Setenv("GEMINI_API_KEY", contractKey)
	sent := &[]string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/decisions" || r.Header.Get("x-goog-api-key") != contractKey || r.Header.Get("Authorization") != "" {
			t.Errorf("wrong endpoint or auth: %s", r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		*sent = append(*sent, string(raw))
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	}))
	t.Cleanup(server.Close)
	decider, err := NewDeciderAt(enums.ModelProviderGoogle, testGeminiDecider, testGeminiDeciderConfig, server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return WithDeciderRetry(decider, "gate", enums.ModelProviderGoogle, testGeminiDecider), sent
}

func TestGeminiQuestionsAndAnswers(t *testing.T) {
	decider, sent := newTestGeminiDecider(t, http.StatusOK, testGeminiDecisionReply)
	questions := testDecisionQuestions()
	questions[1].Choices[1].Description = "A bill"
	questions[2].Levels[1].Description = "Easy to read"
	image := pngDataURL(t, 4, 4)
	result, err := decider.Decide(context.Background(), DecisionRequest{
		Instructions: "Shared context",
		Text:         "private text",
		ImageDataURL: image,
		JSON:         json.RawMessage(`{"total":12}`),
		Questions:    questions,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, encoded, _ := strings.Cut(image, ",")
	want := `{"model":"gemini-decision-2","input":[{"type":"text","text":"Shared context\n"},{"type":"text","text":"private text\n"},` +
		`{"type":"image","data":"` + encoded + `","mime_type":"image/png"},{"type":"text","text":"{\"total\":12}\n"}],"questions":{` +
		`"doc_type":{"type":"choice","instructions":"kind","criteria":{"receipt":"","invoice":"A bill"}},` +
		`"legibility":{"type":"score","instructions":"legible","criteria":["low","high: Easy to read"]},` +
		`"sharp":{"type":"noul","instructions":"sharp"}}}`
	if (*sent)[0] != want {
		t.Fatalf("request mismatch\n got: %s\nwant: %s", (*sent)[0], want)
	}
	if err := ValidateDecisionResult(questions, result); err != nil {
		t.Fatal(err)
	}
	if result.Model != "" || result.Usage != (DecisionUsage{InputTokens: 120}) {
		t.Fatalf("unexpected model or usage: %#v", result)
	}
	answers := map[string]DecisionAnswer{}
	for _, answer := range result.Answers {
		answers[answer.Name] = answer
	}
	if a := answers["sharp"]; *a.Probability != 0.07 || a.Confidence != nil {
		t.Fatalf("a predicate has a probability and nothing else, got %#v", a)
	}
	if a := answers["doc_type"]; a.Choice != "receipt" || *a.Confidence != 0.7 || a.Probabilities[0] != (DecisionProbability{"receipt", 0.88}) {
		t.Fatalf("unexpected choice answer %#v", a)
	}
	if a := answers["legibility"]; *a.Score != 0.8 || *a.Confidence != 0.6 || a.Probabilities[1] != (DecisionProbability{"high", 0.8}) {
		t.Fatalf("unexpected score answer %#v", a)
	}
}

func TestGeminiDecisionFailures(t *testing.T) {
	withChoice := func(value string) DecisionRequest {
		questions := testDecisionQuestions()
		questions[1].Choices[0].Value = value
		return DecisionRequest{Text: "x", Questions: questions}
	}
	const refusedChoice = `decision input cannot be sent: question "doc_type" has a choice `
	for name, tc := range map[string]struct {
		status  int
		reply   string
		request DecisionRequest
		calls   int
		want    string
	}{
		"wrong key":     {400, `{"error":{"code":400,"message":"private","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}`, DecisionRequest{Text: "x"}, 1, "provider request failed (status=401): the provider refused the key in GEMINI_API_KEY"},
		"blocked input": {400, `{"error":{"code":"image_safety","message":"private"}}`, DecisionRequest{Text: "x"}, 1, "provider request failed (status=refused)"},
		"long choice":   {200, "", withChoice(strings.Repeat("a", 129)), 0, refusedChoice + "over 128 characters, the limit of Gemini; use a short value with a description"},
		"line break":    {200, "", withChoice("a\nb"), 0, refusedChoice + "with a control character, which Gemini refuses"},
		"wide space":    {200, "", withChoice("請求\u3000書"), 0, refusedChoice + "with a space that is not the plain one, which Gemini refuses"},
		"image by link": {200, "", DecisionRequest{ImageDataURL: "https://example.com/private.png"}, 0, "decision input cannot be sent: Gemini images must be base64 data URLs"},
	} {
		t.Run(name, func(t *testing.T) {
			decider, sent := newTestGeminiDecider(t, tc.status, tc.reply)
			if tc.request.Questions == nil {
				tc.request.Questions = testDecisionQuestions()
			}
			_, err := decider.Decide(context.Background(), tc.request)
			if err == nil || err.Error() != tc.want || len(*sent) != tc.calls {
				t.Fatalf("got %v after %d requests\nwant %s", err, len(*sent), tc.want)
			}
		})
	}
}

// Google's other limit, 512 bytes, is 128 characters of 4 bytes, so the check of
// the characters covers it.
func TestGeminiLongestChoice(t *testing.T) {
	decider, sent := newTestGeminiDecider(t, http.StatusServiceUnavailable, "")
	longest := strings.Repeat("\U0001F600", 63) + " " + strings.Repeat("\U0001F600", 64)
	questions := testDecisionQuestions()
	questions[1].Choices[0].Value = longest
	_, _ = decider.Decide(context.Background(), DecisionRequest{Text: "x", Questions: questions})
	if len(*sent) == 0 || !strings.Contains((*sent)[0], longest) {
		t.Fatal("a value of 128 characters with a plain space must be sent")
	}
}
