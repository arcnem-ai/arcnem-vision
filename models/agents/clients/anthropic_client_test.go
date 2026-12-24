package clients

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/tmc/langchaingo/llms"
)

func claudeFixture() providerFixture { return providerFixtures[1] }

func decodeRequest(t *testing.T, raw string) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func routeOptions() []llms.CallOption {
	return []llms.CallOption{
		llms.WithTools([]llms.Tool{{Type: "function", Function: &llms.FunctionDefinition{Name: "route", Parameters: map[string]any{
			"type":       "object",
			"properties": map[string]any{"next": map[string]any{"type": "string", "enum": []any{"writer", "FINISH"}}},
			"required":   []string{"next"},
		}}}}),
		llms.WithToolChoice(llms.ToolChoice{Type: "function", Function: &llms.FunctionReference{Name: "route"}}),
	}
}

// The current models answer 400 to a forced tool_choice, so routing must work
// without one and still return the tool call the supervisor reads.
func TestClaudeForcedToolUsesItsSchema(t *testing.T) {
	model, requests := contractModel(t, claudeFixture(), http.StatusOK, anthropicReply("end_turn", `{"type":"text","text":"{\"next\":\"writer\"}"}`))
	response, err := model.GenerateContent(WithGeneration(context.Background(), GenerationConfig{}), []llms.MessageContent{
		llms.TextParts(llms.ChatMessageTypeSystem, "Route."),
		llms.TextParts(llms.ChatMessageTypeHuman, "Start."),
		{Role: llms.ChatMessageTypeAI, Parts: []llms.ContentPart{llms.ToolCall{ID: "call_a", Type: "function", FunctionCall: &llms.FunctionCall{Name: "lookup", Arguments: `{"input":"a"}`}}, llms.ToolCall{ID: "call_b", Type: "function", FunctionCall: &llms.FunctionCall{Name: "lookup", Arguments: `{"input":"b"}`}}}},
		{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "call_a", Content: "1"}}},
		{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "call_b", Content: "2"}}},
		llms.TextParts(llms.ChatMessageTypeAI, "Done."),
	}, routeOptions()...)
	if err != nil {
		t.Fatal(err)
	}
	call := response.Choices[0].ToolCalls[0]
	if call.FunctionCall.Name != "route" || call.FunctionCall.Arguments != `{"next":"writer"}` {
		t.Fatalf("unexpected call %+v", call.FunctionCall)
	}

	body := decodeRequest(t, (*requests)[0])
	if got := body["tool_choice"].(map[string]any)["type"]; got != "none" {
		t.Fatalf("tool_choice = %v", got)
	}
	if len(body["tools"].([]any)) != 1 {
		t.Fatal("tools must stay declared")
	}
	schema := body["output_config"].(map[string]any)["format"].(map[string]any)["schema"].(map[string]any)
	if schema["additionalProperties"] != false || !reflect.DeepEqual(schema["required"], []any{"next"}) {
		t.Fatalf("unexpected route schema %v", schema)
	}
	if body["system"].([]any)[0].(map[string]any)["text"] != "Route." {
		t.Fatal("system prompt missing")
	}
	turns := body["messages"].([]any)
	roles := make([]any, len(turns))
	for i, turn := range turns {
		roles[i] = turn.(map[string]any)["role"]
	}
	// Both tool results share a turn, and the request does not end with Claude.
	if !reflect.DeepEqual(roles, []any{"user", "assistant", "user", "assistant", "user"}) {
		t.Fatalf("unexpected turns %v", roles)
	}
	if results := turns[2].(map[string]any)["content"].([]any); len(results) != 2 {
		t.Fatalf("tool results were split: %v", results)
	}
}

// Thinking is only valid after an unchanged prefix, so each request must extend
// the previous one, and another run must not see it.
func TestClaudeSessionOnlyAppends(t *testing.T) {
	fixture := claudeFixture()
	model, requests := contractModel(t, fixture, http.StatusOK, fixture.toolCall, fixture.text, fixture.text, fixture.text)
	human := llms.TextParts(llms.ChatMessageTypeHuman, "Find the total.")
	ctx := WithGeneration(context.Background(), GenerationConfig{})
	messages := []llms.MessageContent{human}
	generate := func(ctx context.Context) llms.MessageContent {
		t.Helper()
		response, err := model.GenerateContent(ctx, messages)
		if err != nil {
			t.Fatal(err)
		}
		ai := llms.MessageContent{Role: llms.ChatMessageTypeAI}
		if text := response.Choices[0].Content; text != "" {
			ai.Parts = append(ai.Parts, llms.TextPart(text))
		}
		for _, call := range response.Choices[0].ToolCalls {
			ai.Parts = append(ai.Parts, call)
		}
		return ai
	}
	messages = append(messages, generate(ctx), llms.MessageContent{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "toolu_1", Content: "42"}}})
	messages = append(messages, generate(ctx), llms.TextParts(llms.ChatMessageTypeHuman, "Only the number."))
	generate(ctx)

	previous := []any{}
	for i, raw := range *requests {
		turns := decodeRequest(t, raw)["messages"].([]any)
		if len(turns) <= len(previous) || !reflect.DeepEqual(turns[:len(previous)], previous) {
			t.Fatalf("request %d changed earlier turns: %s", i+1, raw)
		}
		previous = turns
	}
	replayed := previous[1].(map[string]any)["content"].([]any)[0]
	if !reflect.DeepEqual(replayed, map[string]any{"type": "thinking", "thinking": "", "signature": "opaque-signature"}) {
		t.Fatalf("thinking was not returned unchanged: %v", replayed)
	}

	messages = []llms.MessageContent{human}
	generate(WithGeneration(context.Background(), GenerationConfig{}))
	if strings.Contains((*requests)[3], "opaque-signature") {
		t.Fatal("thinking leaked into another invocation")
	}
}

func TestClaudeStructuredOutputSchema(t *testing.T) {
	model, requests := contractModel(t, claudeFixture(), http.StatusOK, anthropicReply("end_turn", `{"type":"text","text":"{\"count\":2}"}`))
	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"count": map[string]any{"type": "integer", "minimum": 0, "description": "How many"},
			"tags":  map[string]any{"type": "array", "maxItems": 3, "items": map[string]any{"type": "string", "minLength": 1}},
			"state": map[string]any{"type": []any{"string", "null"}, "enum": []any{"open", "closed", nil}},
		},
		"required":             []any{"count", "tags", "state"},
		"additionalProperties": false,
	}
	ctx := WithGeneration(context.Background(), GenerationConfig{StructuredOutput: &StructuredOutputConfig{Name: "worker_output", Schema: schema}})
	response, err := model.GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "Count.")})
	if err != nil {
		t.Fatal(err)
	}
	if response.Choices[0].Content != `{"count":2}` {
		t.Fatalf("unexpected content %q", response.Choices[0].Content)
	}
	format := decodeRequest(t, (*requests)[0])["output_config"].(map[string]any)["format"].(map[string]any)
	want := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"count": map[string]any{"type": "integer", "description": "How many (minimum: 0)"},
			"tags":  map[string]any{"type": "array", "description": "(maxItems: 3)", "items": map[string]any{"type": "string", "minLength": float64(1)}},
			"state": map[string]any{"anyOf": []any{map[string]any{"enum": []any{"open", "closed"}}, map[string]any{"type": "null"}}},
		},
		"required":             []any{"count", "tags", "state"},
		"additionalProperties": false,
	}
	if format["type"] != "json_schema" || !reflect.DeepEqual(format["schema"], want) {
		t.Fatalf("unexpected format %v", format)
	}
	if _, kept := schema["properties"].(map[string]any)["count"].(map[string]any)["minimum"]; !kept {
		t.Fatal("the caller's schema was modified")
	}
}

func TestClaudeRejectsUnusableReplies(t *testing.T) {
	text := `{"type":"text","text":"partial"}`
	call := `{"type":"tool_use","id":"toolu_1","name":"lookup","input":{}}`
	for _, tc := range []struct{ name, reply, want string }{
		{"max_tokens", anthropicReply("max_tokens", text), "status=incomplete"},
		{"cut_off_tool_call", anthropicReply("max_tokens", call), "status=incomplete"},
		{"schema_not_matched", anthropicReply("schema_enforcement_failed", text), "status=incomplete"},
		{"empty", anthropicReply("end_turn", ""), "status=invalid_response"},
		{"stray_tool_call", anthropicReply("end_turn", call), "status=invalid_response"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model, requests := contractModel(t, claudeFixture(), http.StatusOK, tc.reply)
			_, err := model.GenerateContent(context.Background(), []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "Hi")})
			if err == nil || !strings.Contains(err.Error(), tc.want) || len(*requests) != 1 {
				t.Fatalf("got %v after %d requests, want %q", err, len(*requests), tc.want)
			}
		})
	}
}

func TestClaudeEffortIsCheckedBeforeARun(t *testing.T) {
	model, _ := contractModel(t, claudeFixture(), http.StatusOK, "")
	for effort, valid := range map[string]bool{"": true, "low": true, "max": true, "none": false, "minimal": false} {
		if err := ValidateGeneration(model, GenerationConfig{ReasoningEffort: effort}); (err == nil) != valid {
			t.Errorf("effort %q: %v", effort, err)
		}
	}
	openAI, _ := contractModel(t, providerFixtures[0], http.StatusOK, "")
	if err := ValidateGeneration(openAI, GenerationConfig{ReasoningEffort: "minimal"}); err != nil {
		t.Errorf("OpenAI must keep accepting minimal: %v", err)
	}
}

func TestClaudeImageLimits(t *testing.T) {
	block, err := anthropicImage(pngDataURL(t, 8100, 10))
	if err != nil {
		t.Fatal(err)
	}
	if got := string(block.OfImage.Source.OfBase64.MediaType); got != "image/jpeg" {
		t.Fatalf("oversized image was not resized: %s", got)
	}
	for _, invalid := range []string{"data:image/tiff;base64,AAAA", "http://example.com/a.png", "data:image/png,AAAA", "data:image/png;base64,?"} {
		if _, err := anthropicImage(invalid); err == nil {
			t.Errorf("%q was accepted", invalid)
		}
	}
}
