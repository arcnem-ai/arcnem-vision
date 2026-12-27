package clients

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/smallnest/langgraphgo/prebuilt"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
)

const contractKey = "test-secret-key"

// Every worker and supervisor provider must pass the same contract.
type providerFixture struct {
	// unavailableHint is what the provider's 503 can also mean.
	unavailableHint string
	provider        string
	keySetting      string
	// keyHeader has the key without "Bearer"; empty means Authorization.
	keyHeader  string
	path       string
	effortJSON string // how reasoning_effort "low" appears; empty means "effort":"low"
	imageJSON  string // how the test image appears in a request
	toolCall   string // a reply that calls lookup
	toolResult string // how the tool's answer appears in the next request
	text       string // a reply that says "The total is 42."
	refusal    string
}

var providerFixtures = []providerFixture{
	{
		provider:   enums.ModelProviderOpenAI,
		keySetting: "OPENAI_API_KEY",
		path:       "/responses",
		imageJSON:  `"image_url":"data:image/png;base64,`,
		toolCall:   `{"id":"r1","status":"completed","output":[{"type":"function_call","call_id":"call1","name":"lookup","arguments":"{\"input\":\"total\"}"}],"usage":{"input_tokens":11,"output_tokens":7}}`,
		toolResult: `"call_id":"call1","output":"42"`,
		text:       `{"id":"r2","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"The total is 42."}]}],"usage":{"input_tokens":11,"output_tokens":7}}`,
		refusal:    `{"id":"r3","status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"private reason"}]}]}`,
	},
	{
		provider:   enums.ModelProviderAnthropic,
		keySetting: "ANTHROPIC_API_KEY",
		path:       "/v1/messages",
		imageJSON:  `"media_type":"image/png"`,
		toolCall:   anthropicReply("tool_use", `{"type":"thinking","thinking":"","signature":"opaque-signature"},{"type":"tool_use","id":"toolu_1","name":"lookup","input":{"input":"total"}}`),
		toolResult: `"tool_use_id":"toolu_1"`,
		text:       anthropicReply("end_turn", `{"type":"text","text":"The total is 42."}`),
		refusal:    `{"id":"msg_3","type":"message","role":"assistant","model":"m","content":[],"stop_reason":"refusal","stop_details":{"type":"refusal","category":"bio","explanation":"private reason"},"usage":{"input_tokens":11,"output_tokens":0}}`,
	},
	{
		provider:        enums.ModelProviderOpenRouter,
		keySetting:      "OPENROUTER_API_KEY",
		unavailableHint: ": the model's hosts are away, or no host follows OPENROUTER_DATA_POLICY=zdr; try again later or choose another model",
		path:            "/responses",
		imageJSON:       `"detail":"auto","image_url":"data:image/png;base64,`,
		toolCall:        `{"id":"r1","status":"completed","output":[{"type":"function_call","id":"fc1","status":"completed","call_id":"call1","name":"lookup","arguments":"{\"input\":\"total\"}"}],"usage":{"input_tokens":11,"output_tokens":7}}`,
		toolResult:      `"call_id":"call1","output":"42"`,
		text:            `{"id":"r2","status":"completed","output":[{"type":"message","id":"m1","status":"completed","role":"assistant","content":[{"type":"output_text","text":"The total is 42."}]}],"usage":{"input_tokens":11,"output_tokens":7}}`,
		refusal:         `{"id":"r3","status":"incomplete","incomplete_details":{"reason":"content_filter"},"output":[{"type":"message","content":[{"type":"refusal","refusal":"private reason"}]}]}`,
	},
	{
		provider:   enums.ModelProviderGoogle,
		keySetting: "GEMINI_API_KEY",
		keyHeader:  "x-goog-api-key",
		path:       "/v1/interactions",
		effortJSON: `"thinking_level":"low"`,
		imageJSON:  `"mime_type":"image/png"`,
		toolCall:   geminiReply("requires_action", `{"type":"thought","signature":"opaque-signature"},{"type":"function_call","id":"call1","name":"lookup","arguments":{"input":"total"}}`),
		toolResult: `{"type":"function_result","call_id":"call1","name":"lookup","result":[{"text":"42","type":"text"}]}`,
		text:       geminiReply("completed", `{"type":"model_output","content":[{"type":"text","text":"The total is 42."}]}`),
		refusal:    `{"id":"v1_3","status":"failed","steps":[],"errors":[{"code":"safety","message":"private reason"}]}`,
	},
}

func geminiReply(status string, steps string) string {
	return `{"id":"v1_1","object":"interaction","model":"m","status":"` + status + `","steps":[` + steps + `],"usage":{"total_input_tokens":11,"total_cached_tokens":3,"total_output_tokens":5,"total_thought_tokens":2,"total_tokens":18}}`
}

func (f providerFixture) authorized(header http.Header) bool {
	if f.keyHeader != "" {
		return header.Get(f.keyHeader) == contractKey && header.Get("Authorization") == ""
	}
	return header.Get("Authorization") == "Bearer "+contractKey
}

func anthropicReply(stopReason string, blocks string) string {
	return `{"id":"msg_1","type":"message","role":"assistant","model":"m","content":[` + blocks + `],"stop_reason":"` + stopReason + `","usage":{"input_tokens":11,"output_tokens":7,"cache_read_input_tokens":3,"cache_creation_input_tokens":2}}`
}

func forEachProvider(t *testing.T, run func(t *testing.T, fixture providerFixture)) {
	for _, fixture := range providerFixtures {
		t.Run(fixture.provider, func(t *testing.T) { run(t, fixture) })
	}
}

// contractModel serves the replies in order and records the request bodies.
func contractModel(t *testing.T, fixture providerFixture, status int, replies ...string) (llms.Model, *[]string) {
	t.Helper()
	t.Setenv(fixture.keySetting, contractKey)
	requests := &[]string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != fixture.path || !fixture.authorized(r.Header) {
			t.Errorf("wrong endpoint or auth: %s", r.URL.Path)
		}
		body, _ := io.ReadAll(r.Body)
		*requests = append(*requests, string(body))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, replies[min(len(*requests), len(replies))-1])
	}))
	t.Cleanup(server.Close)
	client, err := NewModelClientAt(fixture.provider, "test-model", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return WithProviderRetry(client.(llms.Model), "worker", fixture.provider, "test-model"), requests
}

func pngDataURL(t *testing.T, width int, height int) string {
	t.Helper()
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buffer.Bytes())
}

func TestProviderContractImageAndToolLoop(t *testing.T) {
	forEachProvider(t, func(t *testing.T, fixture providerFixture) {
		model, requests := contractModel(t, fixture, http.StatusOK, fixture.toolCall, fixture.text)
		agent, err := prebuilt.CreateAgentMap(model, []tools.Tool{responseTestTool{}}, 5, prebuilt.WithSystemMessage("Read receipts."))
		if err != nil {
			t.Fatal(err)
		}
		dataURL := pngDataURL(t, 4, 4)
		result, err := agent.Invoke(WithGeneration(context.Background(), GenerationConfig{ReasoningEffort: "low"}), map[string]any{
			"messages": []llms.MessageContent{{Role: llms.ChatMessageTypeHuman, Parts: []llms.ContentPart{llms.ImageURLPart(dataURL), llms.TextPart("Find the total.")}}},
		})
		if err != nil {
			t.Fatal(err)
		}
		messages := result["messages"].([]llms.MessageContent)
		if got := messages[len(messages)-1].Parts[0].(llms.TextContent).Text; got != "The total is 42." {
			t.Fatalf("unexpected answer %q", got)
		}
		if len(*requests) != 2 {
			t.Fatalf("expected two requests, got %d", len(*requests))
		}
		first, second := (*requests)[0], (*requests)[1]
		_, encoded, _ := strings.Cut(dataURL, ",")
		effort := fixture.effortJSON
		if effort == "" {
			effort = `"effort":"low"`
		}
		for _, want := range []string{fixture.imageJSON, encoded, `"name":"lookup"`, "Read receipts.", effort} {
			if !strings.Contains(first, want) {
				t.Errorf("first request misses %q: %s", want, first)
			}
		}
		if !strings.Contains(second, fixture.toolResult) || !strings.Contains(second, "42") {
			t.Errorf("tool result missing: %s", second)
		}
	})
}

func TestProviderContractRecordsTokens(t *testing.T) {
	forEachProvider(t, func(t *testing.T, fixture providerFixture) {
		model, _ := contractModel(t, fixture, http.StatusOK, fixture.text)
		response, err := model.GenerateContent(context.Background(), []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "total?")})
		if err != nil {
			t.Fatal(err)
		}
		encoded, _ := json.Marshal(response.Choices[0].GenerationInfo["usage"])
		var usage struct {
			Input  int `json:"input_tokens"`
			Output int `json:"output_tokens"`
		}
		if err := json.Unmarshal(encoded, &usage); err != nil || usage.Input != 11 || usage.Output != 7 {
			t.Fatalf("unexpected token record %s: %v", encoded, err)
		}
	})
}

func TestProviderContractFailures(t *testing.T) {
	const errorBody = `{"type":"error","error":{"type":"some_error","message":"private body test-secret-key"}}`
	forEachProvider(t, func(t *testing.T, fixture providerFixture) {
		for _, tc := range []struct {
			name   string
			status int
			reply  string
			calls  int
			want   string
		}{
			{"refusal", 200, fixture.refusal, 1, "provider request failed (status=refused)"},
			{"rate_limit", 429, errorBody, providerRetry.Attempts, "provider request failed (status=429)"},
			{"wrong_key", 401, errorBody, 1, "provider request failed (status=401): the provider refused the key in " + fixture.keySetting},
			{"unavailable", 503, errorBody, providerRetry.Attempts, "provider request failed (status=503)" + fixture.unavailableHint},
			{"overloaded", 529, errorBody, providerRetry.Attempts, "provider request failed (status=529)"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				model, requests := contractModel(t, fixture, tc.status, tc.reply)
				_, err := model.GenerateContent(context.Background(), []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "total?")})
				if err == nil || err.Error() != tc.want {
					t.Fatalf("got error %v, want %q", err, tc.want)
				}
				if len(*requests) != tc.calls {
					t.Fatalf("got %d requests, want %d", len(*requests), tc.calls)
				}
			})
		}
	})
}

func TestProviderContractMissingKeyNamesTheSetting(t *testing.T) {
	forEachProvider(t, func(t *testing.T, fixture providerFixture) {
		t.Setenv(fixture.keySetting, "")
		// Another provider's key is never used instead.
		for _, other := range providerFixtures {
			if other.provider != fixture.provider {
				t.Setenv(other.keySetting, contractKey)
			}
		}
		_, err := NewModelClient(fixture.provider, "test-model")
		if err == nil || err.Error() != fixture.keySetting+" not set" {
			t.Fatalf("unexpected error: %v", err)
		}
	})
}
