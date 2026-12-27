package graphs

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

const exampleDecisionConfig = `{"input_mode":"image_url","input_prompt":"Uploaded by a customer.","questions":[
	{"name":"sharp","type":"predicate","instructions":"The image is in focus and its main subject is sharp."},
	{"name":"scene","type":"choice","instructions":"What does the image show?","choices":[{"value":"landscape"},{"value":"document","description":"A page of text"}]},
	{"name":"light","type":"score","instructions":"How bright is the image?","levels":[{"value":"dark"},{"value":"dim"},{"value":"bright"}]}
]}`

func exampleDecisionNode(provider string, modelName string, adapter string) *SnapshotNode {
	return &SnapshotNode{
		Node: &dbmodels.AgentGraphNode{
			NodeKey: "gate", NodeType: "decision", InputKey: stringPtr("temp_url"), OutputKey: stringPtr("quality"), Config: exampleDecisionConfig,
		},
		Model: &dbmodels.Model{Provider: provider, Name: modelName, Config: `{"decision_adapter":"` + adapter + `"}`},
	}
}

// runExampleDecision runs the example node on a real photo and returns the
// answers and the run record. An empty baseURL means the provider's public API.
func runExampleDecision(t *testing.T, node *SnapshotNode, baseURL string) (map[string]any, map[string]any) {
	t.Helper()
	photo, err := os.ReadFile("../../../server/scripts/fixtures/mountain-vista.jpg")
	if err != nil {
		t.Fatal(err)
	}
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(photo)
	}))
	defer images.Close()

	built, err := buildDecisionGraphNode(node, func(model *dbmodels.Model) (clients.Decider, error) {
		return clients.NewDeciderAt(model.Provider, model.Name, model.Config, baseURL)
	})
	if err != nil {
		t.Fatal(err)
	}
	delta, err := built.Fn(context.Background(), map[string]any{"temp_url": images.URL + "/photo.jpg"})
	if err != nil {
		t.Fatal(err)
	}
	return delta["quality"].(map[string]any), delta[decisionProvenanceStateKey("gate")].(map[string]any)
}

// The same example decision gives the same result through every provider.
func TestExampleDecisionThroughEachProvider(t *testing.T) {
	want := map[string]any{
		"sharp": map[string]any{"type": "predicate", "probability": 0.93},
		"scene": map[string]any{"type": "choice", "choice": "landscape", "confidence": 0.8, "probabilities": map[string]any{"landscape": 0.9, "document": 0.1}},
		"light": map[string]any{"type": "score", "score": 1.7, "confidence": 0.6, "probabilities": map[string]any{"dark": 0.1, "dim": 0.1, "bright": 0.8}},
	}
	for _, tc := range []struct{ provider, keySetting, model, version, adapter, path, reply string }{
		{"OPENAI", "OPENAI_API_KEY", "gpt-6-luna", "gpt-6-luna-2026-12-01", "openai_decisions", "/decisions", `{"model":"gpt-6-luna-2026-12-01","answers":[
			{"type":"predicate","name":"sharp","probability":0.93},
			{"type":"choice","name":"scene","choice":"landscape","confidence":0.8,"probabilities":[{"value":"landscape","probability":0.9},{"value":"document","probability":0.1}]},
			{"type":"score","name":"light","score":1.7,"confidence":0.6,"probabilities":[{"value":0,"label":"dark","probability":0.1},{"value":1,"label":"dim","probability":0.1},{"value":2,"label":"bright","probability":0.8}]}
		],"usage":{"input_tokens":300}}`},
		{"TYPESAFE", "TYPESAFE_API_KEY", "jev-1.16.0", "jev-1.16.0", "typesafe_systemone", "/v1/systemone", `{"model":"jev-1.16.0","answers":{
			"sharp":{"type":"noul","noul":0.93},
			"scene":{"type":"choice","choice":"landscape","confidence":0.8,"probabilities":{"landscape":0.9,"document":0.1}},
			"light":{"type":"score","score":1.7,"confidence":0.6,"legend":{"0":"dark","1":"dim","2":"bright"},"probabilities":{"0":0.1,"1":0.1,"2":0.8}}
		},"usage":{"input_tokens":300,"output_tokens":9}}`},
		{"GOOGLE", "GEMINI_API_KEY", "gemini-decision-2", "", "google_decisions", "/v1beta/decisions", `{"answers":{
			"sharp":{"type":"noul","noul":0.93,"confidence":0.93},
			"scene":{"type":"choice","choice":"landscape","confidence":0.8,"probabilities":{"document":0.1,"landscape":0.9}},
			"light":{"type":"score","score":1.7,"confidence":0.6,"legend":{"0":"dark","1":"dim","2":"bright"},"probabilities":{"0":0.1,"1":0.1,"2":0.8}}
		},"usage":{"total_input_tokens":300,"total_output_tokens":0}}`},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			t.Setenv(tc.keySetting, "test-key")
			var request string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ") + r.Header.Get("x-goog-api-key")
				if r.URL.Path != tc.path || key != "test-key" {
					t.Errorf("wrong endpoint or auth: %s", r.URL.Path)
				}
				body, _ := io.ReadAll(r.Body)
				request = string(body)
				_, _ = io.WriteString(w, tc.reply)
			}))
			defer server.Close()

			answers, record := runExampleDecision(t, exampleDecisionNode(tc.provider, tc.model, tc.adapter), server.URL)
			if !reflect.DeepEqual(answers, want) {
				t.Fatalf("got %v\nwant %v", answers, want)
			}
			// Google does not say which version answered.
			version, _ := record["model_version"].(string)
			if record["provider"] != tc.provider || record["model"] != tc.model || version != tc.version || record["adapter"] != tc.adapter {
				t.Fatalf("the record does not say who answered: %v", record)
			}
			if !strings.Contains(request, "Uploaded by a customer.") || !strings.Contains(request, "/9j/") {
				t.Fatal("the request misses the prompt or the photo")
			}
		})
	}
}
