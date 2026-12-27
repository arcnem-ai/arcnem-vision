package clients

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/tmc/langchaingo/llms"
)

func geminiFixture(t *testing.T) providerFixture {
	t.Helper()
	for _, fixture := range providerFixtures {
		if fixture.provider == enums.ModelProviderGoogle {
			return fixture
		}
	}
	t.Fatal("no Gemini fixture")
	return providerFixture{}
}

const geminiText = `{"type":"model_output","content":[{"type":"text","text":"ok"}]}`

func human(text string) llms.MessageContent {
	return llms.TextParts(llms.ChatMessageTypeHuman, text)
}

func TestGeminiKeepsNothingAtGoogle(t *testing.T) {
	model, requests := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("completed", geminiText))
	if _, err := model.GenerateContent(context.Background(), []llms.MessageContent{human("hi")}); err != nil {
		t.Fatal(err)
	}
	want := `{"model":"test-model","store":false,"input":[{"type":"user_input","content":[{"type":"text","text":"hi"}]}]}`
	if (*requests)[0] != want {
		t.Fatalf("got  %s\nwant %s", (*requests)[0], want)
	}
}

// The thought steps hold signatures that Google checks, so the steps of the
// model go back as they came, also with fields this client does not know.
func TestGeminiSessionOnlyAppends(t *testing.T) {
	steps := `{"type":"thought","signature":"opaque","new_field":{"a":1}},{"type":"function_call","id":"a","name":"lookup","arguments":{"input":"a"},"signature":"s"},{"type":"function_call","id":"b","name":"lookup","arguments":{"input":"b"}}`
	model, requests := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("requires_action", steps), geminiReply("completed", geminiText))
	ctx := WithGeneration(context.Background(), GenerationConfig{})
	messages := []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeSystem, "Be brief."), human("go")}
	response, err := model.GenerateContent(ctx, messages)
	if err != nil {
		t.Fatal(err)
	}
	ai := llms.MessageContent{Role: llms.ChatMessageTypeAI}
	for _, call := range response.Choices[0].ToolCalls {
		ai.Parts = append(ai.Parts, call)
	}
	messages = append(messages, ai,
		llms.MessageContent{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "a", Content: ""}}},
		llms.MessageContent{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "b", Content: "2"}}},
	)
	if _, err := model.GenerateContent(ctx, messages); err != nil {
		t.Fatal(err)
	}
	want := `{"model":"test-model","store":false,"system_instruction":"Be brief.","input":[{"type":"user_input","content":[{"type":"text","text":"go"}]},` + steps +
		`,{"type":"function_result","call_id":"a","name":"lookup","result":[{"text":"","type":"text"}]},{"type":"function_result","call_id":"b","name":"lookup","result":[{"text":"2","type":"text"}]}]}`
	if (*requests)[1] != want {
		t.Fatalf("got  %s\nwant %s", (*requests)[1], want)
	}

	messages[1] = human("changed")
	if _, err := model.GenerateContent(ctx, messages); err == nil || len(*requests) != 2 {
		t.Fatalf("a changed history must fail before a request: %v", err)
	}
}

func TestGeminiForcedTool(t *testing.T) {
	model, requests := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("requires_action", `{"type":"function_call","id":"r","name":"route","arguments":{"next":"writer"}}`))
	response, err := model.GenerateContent(WithGeneration(context.Background(), GenerationConfig{}), []llms.MessageContent{
		human("Start."), llms.TextParts(llms.ChatMessageTypeAI, "Done."),
	}, routeOptions()...)
	if err != nil {
		t.Fatal(err)
	}
	if call := response.Choices[0].ToolCalls[0].FunctionCall; call.Name != "route" || call.Arguments != `{"next":"writer"}` {
		t.Fatalf("unexpected call %+v", call)
	}
	request := (*requests)[0]
	for _, want := range []string{
		`"tool_choice":{"allowed_tools":{"mode":"any","tools":["route"]}}`,
		// The history ended with the model's turn.
		`{"type":"model_output","content":[{"type":"text","text":"Done."}]},{"type":"user_input","content":[{"type":"text","text":"` + continuePrompt + `"}]}]`,
	} {
		if !strings.Contains(request, want) {
			t.Errorf("request misses %s: %s", want, request)
		}
	}
}

func TestGeminiStructuredOutput(t *testing.T) {
	model, requests := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("completed", `{"type":"model_output","content":[{"type":"text","text":"Let me see."}]},{"type":"model_output","content":[{"type":"text","text":"{\"kind\":"},{"type":"text","text":"null}"}]}`))
	schema := map[string]any{
		"type": "object", "required": []string{"kind"}, "additionalProperties": false,
		"properties": map[string]any{"kind": map[string]any{"type": []any{"string", "null"}, "enum": []any{"a", nil}}},
	}
	response, err := model.GenerateContent(WithGeneration(context.Background(), GenerationConfig{
		MaxOutputTokens:  900,
		StructuredOutput: &StructuredOutputConfig{Name: "answer", Schema: schema},
	}), []llms.MessageContent{human("kind?")})
	if err != nil {
		t.Fatal(err)
	}
	if got := response.Choices[0].Content; got != `{"kind":null}` {
		t.Fatalf("got %q", got)
	}
	body := decodeRequest(t, (*requests)[0])
	want := map[string]any{"type": "text", "mime_type": "application/json", "schema": map[string]any{
		"type": "object", "required": []any{"kind"}, "additionalProperties": false,
		"properties": map[string]any{"kind": map[string]any{"anyOf": []any{map[string]any{"type": "string", "enum": []any{"a"}}, map[string]any{"type": "null"}}}},
	}}
	if !reflect.DeepEqual(body["response_format"], want) {
		t.Fatalf("got %v", body["response_format"])
	}
	if got := body["generation_config"].(map[string]any)["max_output_tokens"]; got != 900.0 {
		t.Fatalf("max_output_tokens = %v", got)
	}
}

// Thinking is paid for as output, so it counts as output.
func TestGeminiTokenRecord(t *testing.T) {
	model, _ := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("completed", geminiText))
	response, err := model.GenerateContent(context.Background(), []llms.MessageContent{human("hi")})
	if err != nil {
		t.Fatal(err)
	}
	if got := response.Choices[0].GenerationInfo["usage"]; got != (GoogleUsage{InputTokens: 11, CachedInputTokens: 3, OutputTokens: 7, ThoughtTokens: 2}) {
		t.Fatalf("got %+v", got)
	}
}

func TestGeminiFailures(t *testing.T) {
	const refused = "provider request failed (status=refused)"
	const invalid = "provider request failed (status=invalid_response)"
	const incomplete = "provider request failed (status=incomplete)"
	named := func(code string) string {
		return `{"error":{"code":"` + code + `","message":"private body"}}`
	}
	inside := func(code string) string {
		return `{"id":"i","status":"failed","errors":[{"code":"` + code + `","message":"private body"}]}`
	}
	// What the API answered to a made-up key.
	const wrongKey = `{"error":{"code":400,"message":"API key not valid. private body","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID","domain":"googleapis.com"}]}}`
	const refusedKey = "provider request failed (status=401): the provider refused the key in GEMINI_API_KEY"

	for name, tc := range map[string]struct {
		status int
		reply  string
		calls  int
		want   string
	}{
		"wrong key in a list":    {400, "[" + wrongKey + "\n]", 1, refusedKey},
		"wrong key":              {400, wrongKey, 1, refusedKey},
		"wrong key as in docs":   {401, named("authentication"), 1, refusedKey},
		"bad request":            {400, named("invalid_request"), 1, "provider request failed (status=400)"},
		"no credit":              {402, named("payment_required"), 1, "provider request failed (status=402): the Google account of GEMINI_API_KEY has no credit left"},
		"key without permission": {403, named("permission_denied"), 1, "provider request failed (status=403): Google does not allow this request with the key in GEMINI_API_KEY; check the key and its project in Google AI Studio"},
		"daily quota":            {429, named("quota_exceeded"), 1, "provider request failed (status=429): the daily Google quota of GEMINI_API_KEY is used up"},
		"minute limit":           {429, named("rate_limit_exceeded"), providerRetry.Attempts, "provider request failed (status=429)"},
		"blocked input":          {400, named("prohibited_content"), 1, refused},
		"blocked answer":         {200, inside("recitation"), 1, refused},
		"away inside a reply":    {200, inside("service_unavailable"), providerRetry.Attempts, "provider request failed (status=503)"},
		"failed without reason":  {200, `{"id":"i","status":"failed"}`, providerRetry.Attempts, "provider request failed (status=502)"},
		"malformed call":         {200, inside("malformed_function_call"), 1, invalid},
		"token limit":            {200, geminiReply("incomplete", geminiText), 1, incomplete},
		"nothing said":           {200, geminiReply("completed", `{"type":"thought","signature":"s"}`), 1, invalid},
		"call without its state": {200, geminiReply("completed", `{"type":"function_call","id":"a","name":"lookup","arguments":{}}`), 1, invalid},
		"unknown step":           {200, geminiReply("completed", `{"type":"code_execution_call"}`), 1, invalid},
		"not JSON":               {200, "<html>private body", 1, invalid},
		"an error page":          {502, "<html>private body", providerRetry.Attempts, "provider request failed (status=502)"},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t)
			model, requests := contractModel(t, geminiFixture(t), tc.status, tc.reply)
			_, err := model.GenerateContent(context.Background(), []llms.MessageContent{human("hi")})
			if err == nil || err.Error() != tc.want {
				t.Fatalf("got %v\nwant %s", err, tc.want)
			}
			if len(*requests) != tc.calls {
				t.Fatalf("got %d requests, want %d", len(*requests), tc.calls)
			}
			if strings.Contains(logs.String(), "private") || strings.Contains(logs.String(), contractKey) {
				t.Fatalf("the log holds content: %s", logs)
			}
		})
	}
}

// Google records faults on an interaction that finished too. The answer is paid
// for, so it is used.
func TestGeminiFaultsOfAFinishedAnswer(t *testing.T) {
	const fault = `,"errors":[{"code":"https://ai.google.dev/errors/service_unavailable","message":"private"}],"usage"`
	for name, reply := range map[string]string{
		"answer":    geminiReply("completed", geminiText),
		"tool call": geminiReply("requires_action", `{"type":"function_call","id":"a","name":"lookup","arguments":{}}`),
	} {
		t.Run(name, func(t *testing.T) {
			model, requests := contractModel(t, geminiFixture(t), http.StatusOK, strings.Replace(reply, `,"usage"`, fault, 1))
			response, err := model.GenerateContent(context.Background(), []llms.MessageContent{human("hi")})
			if err != nil || len(*requests) != 1 {
				t.Fatalf("got %v after %d requests", err, len(*requests))
			}
			if choice := response.Choices[0]; choice.Content != "ok" && len(choice.ToolCalls) != 1 {
				t.Fatalf("the answer is lost: %+v", choice)
			}
		})
	}
}

// Go sends custom headers, such as the key, to the host a redirect names.
func TestGeminiKeyDoesNotFollowRedirects(t *testing.T) {
	t.Setenv("GEMINI_API_KEY", contractKey)
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect} {
		asked, followed := 0, 0
		other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed++ }))
		t.Cleanup(other.Close)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked++
			http.Redirect(w, r, other.URL, status)
		}))
		t.Cleanup(server.Close)

		client, err := NewModelClientAt(enums.ModelProviderGoogle, "m", server.URL)
		if err != nil {
			t.Fatal(err)
		}
		_, workerErr := WithProviderRetry(client.(llms.Model), "worker", enums.ModelProviderGoogle, "m").
			GenerateContent(context.Background(), []llms.MessageContent{human("hi")})
		decider, err := NewDeciderAt(enums.ModelProviderGoogle, testGeminiDecider, testGeminiDeciderConfig, server.URL)
		if err != nil {
			t.Fatal(err)
		}
		_, deciderErr := WithDeciderRetry(decider, "gate", enums.ModelProviderGoogle, testGeminiDecider).
			Decide(context.Background(), DecisionRequest{Text: "x", Questions: testDecisionQuestions()})

		want := fmt.Sprintf("provider request failed (status=%d)", status)
		for _, err := range []error{workerErr, deciderErr} {
			if err == nil || err.Error() != want {
				t.Errorf("got %v, want %s", err, want)
			}
		}
		if asked != 2 || followed != 0 {
			t.Errorf("status %d: %d requests, %d reached the other host", status, asked, followed)
		}
	}
}

func TestProviderKeysAreTrimmed(t *testing.T) {
	for provider, setting := range providers.KeySettings {
		t.Setenv(setting, " \t"+contractKey+"\n")
		if key, err := requireAPIKey(provider); err != nil || key != contractKey {
			t.Errorf("%s: got %q, %v", setting, key, err)
		}
		t.Setenv(setting, " \n")
		if _, err := requireAPIKey(provider); err == nil {
			t.Errorf("%s: a blank key must count as missing", setting)
		}
	}
}

func TestGeminiEffortIsCheckedBeforeARun(t *testing.T) {
	model, _ := contractModel(t, geminiFixture(t), http.StatusOK, "")
	for effort, valid := range map[string]bool{"": true, "none": false, "minimal": true, "low": true, "medium": true, "high": true, "xhigh": true, "max": false} {
		if err := ValidateGeneration(model, GenerationConfig{ReasoningEffort: effort}); (err == nil) != valid {
			t.Errorf("%q: %v", effort, err)
		}
	}
}

func TestGeminiImages(t *testing.T) {
	webp := []byte("RIFF\x1a\x00\x00\x00WEBPVP8L")
	for name, tc := range map[string]struct{ dataURL, mediaType string }{
		"png":              {pngDataURL(t, 4, 4), "image/png"},
		"jpeg":             {dataURL("image/jpg", encodeTestImage(t, "jpeg", 40, 30)), "image/jpeg"},
		"webp":             {dataURL("image/webp", webp), "image/webp"},
		"heic":             {dataURL("image/heic", []byte("heic")), "image/heic"},
		"gif":              {dataURL("image/gif", encodeTestImage(t, "gif", 40, 30)), "image/jpeg"},
		"wrong media type": {strings.Replace(pngDataURL(t, 4, 4), "image/png", "image/jpeg", 1), "image/png"},
		"by link":          {"https://example.com/private.png", ""},
		"not base64":       {"data:image/png;base64,%%", ""},
		"other format":     {dataURL("image/tiff", []byte("tiff")), ""},
	} {
		t.Run(name, func(t *testing.T) {
			model, requests := contractModel(t, geminiFixture(t), http.StatusOK, geminiReply("completed", geminiText))
			_, err := model.GenerateContent(context.Background(), []llms.MessageContent{{Role: llms.ChatMessageTypeHuman, Parts: []llms.ContentPart{llms.ImageURLPart(tc.dataURL)}}})
			if tc.mediaType == "" {
				if err == nil || err.Error() != "provider request failed (status=unsupported_input)" || len(*requests) != 0 {
					t.Fatalf("got %v after %d requests", err, len(*requests))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var body struct {
				Input []struct {
					Content []googleContent `json:"content"`
				} `json:"input"`
			}
			if err := json.Unmarshal([]byte((*requests)[0]), &body); err != nil {
				t.Fatal(err)
			}
			image := body.Input[0].Content[0]
			if data, err := base64.StdEncoding.DecodeString(image.Data); image.MIMEType != tc.mediaType || err != nil || len(data) == 0 {
				t.Fatalf("sent %s: %v", image.MIMEType, err)
			}
		})
	}
}
