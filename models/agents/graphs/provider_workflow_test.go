package graphs

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

const exampleDescription = `{"summary":"A red door","people":0}`

// The example workflow reads an image into structured JSON, then lets a
// supervisor hand that JSON to a writer. It needs no tools or embeddings.
func exampleWorkflowSnapshot(provider string, modelName string) *Snapshot {
	model := fakeModel(provider, modelName)
	if provider == "OPENROUTER" {
		model.Config = openRouterCapableConfig
	}
	return &Snapshot{
		AgentGraph: &dbmodels.AgentGraph{EntryNode: "describe"},
		Nodes: []*SnapshotNode{
			{Model: model, Node: &dbmodels.AgentGraphNode{
				NodeKey: "describe", NodeType: "worker", InputKey: stringPtr("temp_url"), OutputKey: stringPtr("description"),
				Config: `{"input_mode":"image_url","input_prompt":"Describe the image as JSON.","reasoning_effort":"low","provider_strict_output":true,"output_schema":{"type":"object","required":["summary","people"],"additionalProperties":false,"properties":{"summary":{"type":"string","minLength":1},"people":{"type":"integer","minimum":0}}}}`,
			}},
			{Model: model, Node: &dbmodels.AgentGraphNode{
				NodeKey: "review", NodeType: "supervisor", InputKey: stringPtr("description"), OutputKey: stringPtr("caption"),
				Config: `{"members":["writer"],"input_prompt":"Ask the writer for a caption, then finish.","reasoning_effort":"low","max_iterations":4}`,
			}},
			{Model: model, Node: &dbmodels.AgentGraphNode{
				NodeKey: "writer", NodeType: "worker",
				Config: `{"system_message":"You write captions of one short sentence.","reasoning_effort":"low","max_iterations":2}`,
			}},
		},
		Edges: []*dbmodels.AgentGraphEdge{{FromNode: "describe", ToNode: "review"}},
	}
}

func checkExampleWorkflow(t *testing.T, provider string, modelName string, baseURL string, imageURL string) map[string]any {
	t.Helper()
	runnable, err := buildGraphWithModelFactory(exampleWorkflowSnapshot(provider, modelName), nil, func(provider string, modelName string, _ string) (any, error) {
		return clients.NewModelClientAt(provider, modelName, baseURL)
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	result, err := runnable.Invoke(context.Background(), map[string]any{"temp_url": imageURL})
	if err != nil {
		t.Fatal(err)
	}
	var description struct {
		Summary string `json:"summary"`
		People  *int   `json:"people"`
	}
	if err := json.Unmarshal([]byte(fmt.Sprint(result["description"])), &description); err != nil || description.Summary == "" || description.People == nil {
		t.Fatalf("invalid description %v: %v", result["description"], err)
	}
	if caption, _ := result["caption"].(string); strings.TrimSpace(caption) == "" {
		t.Fatalf("invalid caption %v", result["caption"])
	}
	return result
}

// Each fake server knows the wire format of one provider and rejects what the
// real API rejects, so the same workflow proves every adapter.
func TestExampleWorkflowRunsOnEachProvider(t *testing.T) {
	imageServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_ = png.Encode(w, image.NewGray(image.Rect(0, 0, 8, 8)))
	}))
	t.Cleanup(imageServer.Close)

	for _, tc := range []struct {
		provider, keySetting string
		reply                func(t *testing.T, body map[string]any, raw string) string
	}{
		{"OPENAI", "OPENAI_API_KEY", openAIExampleReply},
		{"ANTHROPIC", "ANTHROPIC_API_KEY", claudeExampleReply},
		{"GOOGLE", "GEMINI_API_KEY", geminiExampleReply},
		{"OPENROUTER", "OPENROUTER_API_KEY", openRouterExampleReply},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			// Only this provider has a key.
			t.Setenv("OPENAI_API_KEY", "")
			t.Setenv("ANTHROPIC_API_KEY", "")
			t.Setenv("GEMINI_API_KEY", "")
			t.Setenv("OPENROUTER_API_KEY", "")
			t.Setenv(tc.keySetting, "test-key")
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				raw, _ := io.ReadAll(r.Body)
				var body map[string]any
				if err := json.Unmarshal(raw, &body); err != nil {
					t.Errorf("invalid request: %v", err)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.reply(t, body, string(raw)))
			}))
			t.Cleanup(server.Close)

			result := checkExampleWorkflow(t, tc.provider, "test-model", server.URL, imageServer.URL+"/door.png")
			if result["description"] != `{"people":0,"summary":"A red door"}` || result["caption"] != "A red door, closed." {
				t.Fatalf("unexpected result: %v / %v", result["description"], result["caption"])
			}
			if calls != 4 {
				t.Fatalf("expected describe, route, write and finish, got %d calls", calls)
			}
			for _, nodeKey := range []string{"describe", "review", "writer"} {
				record := result[modelRecordStateKey(nodeKey)]
				if tc.provider != "OPENROUTER" {
					if record != nil {
						t.Errorf("%s: a direct provider must add no record: %v", nodeKey, record)
					}
					continue
				}
				encoded, _ := json.Marshal(record)
				want := `{"calls":[{"cost_usd":0.25,"host":"Host A","input_tokens":10,"model":"test-model-2026","output_tokens":5}],"cost_usd":0.25,"model":"test-model","provider":"OPENROUTER"}`
				if string(encoded) != want {
					t.Errorf("%s: unexpected record %s", nodeKey, encoded)
				}
			}
		})
	}
}

func nextRoute(raw string) string {
	if strings.Contains(raw, "A red door, closed.") {
		return `{\"next\":\"FINISH\"}`
	}
	return `{\"next\":\"writer\"}`
}

func openAIExampleReply(_ *testing.T, body map[string]any, raw string) string {
	text := func(value string) string {
		encoded, _ := json.Marshal(value)
		return `{"id":"r","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":` + string(encoded) + `}]}]}`
	}
	switch {
	case body["tool_choice"] != nil:
		return `{"id":"r","status":"completed","output":[{"type":"function_call","call_id":"c","name":"route","arguments":"` + nextRoute(raw) + `"}]}`
	case body["text"] != nil:
		return text(exampleDescription)
	default:
		return text("A red door, closed.")
	}
}

const openRouterCapableConfig = `{"openrouter":{"input_modalities":["text","image"],"hosts":[{"name":"Host A","supports":["tools","forced_tool","structured_output","reasoning"]}]}}`

func openRouterExampleReply(t *testing.T, body map[string]any, raw string) string {
	provider, _ := body["provider"].(map[string]any)
	if provider["zdr"] != true || provider["data_collection"] != "deny" || provider["require_parameters"] != true {
		t.Errorf("the request must ask for the strict hosts: %v", provider)
	}
	if body["store"] != false {
		t.Error("OpenRouter rejects stored responses")
	}
	for _, item := range body["input"].([]any) {
		message := item.(map[string]any)
		if message["role"] == "assistant" && (message["id"] == nil || message["status"] == nil) {
			t.Errorf("OpenRouter needs an id and status on assistant messages: %v", message)
		}
	}
	reply := openAIExampleReply(t, body, raw)
	return strings.Replace(reply, `"id":"r",`, `"id":"gen-1","model":"test-model-2026","usage":{"input_tokens":10,"output_tokens":5,"cost":0.25},"openrouter_metadata":{"endpoints":{"available":[{"provider":"Host B","selected":false},{"provider":"Host A","selected":true}]}},`, 1)
}

func claudeExampleReply(t *testing.T, body map[string]any, raw string) string {
	turns := body["messages"].([]any)
	if turns[len(turns)-1].(map[string]any)["role"] != "user" {
		t.Error("a Claude request must end with a user turn")
	}
	if body["max_tokens"] == nil || body["temperature"] != nil {
		t.Errorf("invalid Claude settings: %s", raw)
	}
	for _, keyword := range []string{`"minimum":`, `"type":"any"`, `"type":"tool"`} {
		if strings.Contains(raw, keyword) {
			t.Errorf("the Claude API rejects %s", keyword)
		}
	}
	reply := `"A red door, closed."`
	config, _ := body["output_config"].(map[string]any)
	switch {
	case body["tool_choice"] != nil:
		reply = `"` + nextRoute(raw) + `"`
	case config["format"] != nil:
		encoded, _ := json.Marshal(exampleDescription)
		reply = string(encoded)
	}
	return `{"id":"msg_1","type":"message","role":"assistant","model":"test-model","content":[{"type":"thinking","thinking":"","signature":"s"},{"type":"text","text":` + reply + `}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`
}

func geminiExampleReply(t *testing.T, body map[string]any, raw string) string {
	if body["store"] != false {
		t.Error("Google keeps a request unless store is false")
	}
	steps := body["input"].([]any)
	if steps[len(steps)-1].(map[string]any)["type"] == "model_output" {
		t.Error("a Gemini request must not end with the model's turn")
	}
	for _, keyword := range []string{`"top_k"`, `"strict"`} {
		if strings.Contains(raw, keyword) {
			t.Errorf("the Interactions API refuses %s", keyword)
		}
	}
	status, step := "completed", `{"type":"model_output","content":[{"type":"text","text":"A red door, closed."}]}`
	config, _ := body["generation_config"].(map[string]any)
	switch {
	case config["tool_choice"] != nil:
		allowed := config["tool_choice"].(map[string]any)["allowed_tools"].(map[string]any)
		if allowed["mode"] != "any" || fmt.Sprint(allowed["tools"]) != "[route]" {
			t.Errorf("the route tool is not forced: %v", allowed)
		}
		status, step = "requires_action", `{"type":"function_call","id":"c","name":"route","arguments":`+strings.ReplaceAll(nextRoute(raw), `\`, "")+`}`
	case body["response_format"] != nil:
		encoded, _ := json.Marshal(exampleDescription)
		step = `{"type":"model_output","content":[{"type":"text","text":` + string(encoded) + `}]}`
	}
	return `{"id":"v1_1","model":"test-model","status":"` + status + `","steps":[{"type":"thought","signature":"s"},` + step + `],"usage":{"total_input_tokens":1,"total_output_tokens":1}}`
}

func TestUnsupportedEffortFailsBeforeTheRun(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "test-key")
	t.Setenv("GEMINI_API_KEY", "test-key")
	for _, tc := range []struct{ provider, config, effort, want string }{
		{"ANTHROPIC", "", "minimal", `reasoning_effort "minimal"`},
		{"GOOGLE", "", "none", `reasoning_effort "none"`},
		// The record of a model can say more than its provider.
		{"GOOGLE", `{"reasoning_efforts":["low","high"]}`, "medium", `reasoning_effort "medium" is not available for GOOGLE/test-model; use low, high`},
		{"GOOGLE", `{"reasoning_efforts":["low","medium"]}`, "medium", ""},
	} {
		for _, nodeKey := range []string{"describe", "review", "writer"} {
			snapshot := exampleWorkflowSnapshot(tc.provider, "test-model")
			for _, node := range snapshot.Nodes {
				if tc.config != "" {
					node.Model.Config = tc.config
				}
				if node.Node.NodeKey == nodeKey {
					node.Node.Config = strings.Replace(node.Node.Config, `"reasoning_effort":"low"`, `"reasoning_effort":"`+tc.effort+`"`, 1)
				}
			}
			_, err := BuildGraph(snapshot, nil)
			if tc.want == "" {
				if err != nil {
					t.Errorf("%s %s: %v", tc.provider, nodeKey, err)
				}
				continue
			}
			if err == nil || !strings.Contains(err.Error(), nodeKey) || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("%s %s: unexpected error %v", tc.provider, nodeKey, err)
			}
		}
	}
}
