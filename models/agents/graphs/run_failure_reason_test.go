package graphs

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// A run keeps why its provider did not work and whose key it was, not only the
// text of the error. The outcome goes through JSON, because Inngest stores it
// between the graph and the database.
func TestRefusedKeyIsTheReasonOfTheRun(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "sk-private")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"message":"Incorrect API key provided: sk-private","code":"invalid_api_key"}}`)
	}))
	t.Cleanup(server.Close)

	snapshot := &Snapshot{
		AgentGraph: &dbmodels.AgentGraph{EntryNode: "review"},
		Nodes: []*SnapshotNode{{Model: fakeModel("OPENAI", "test-model"), Node: &dbmodels.AgentGraphNode{
			NodeKey: "review", NodeType: "worker", InputKey: stringPtr("text"), OutputKey: stringPtr("answer"),
			Config: `{"input_mode":"text"}`,
		}}},
		Edges: []*dbmodels.AgentGraphEdge{{FromNode: "review", ToNode: "END"}},
	}
	runnable, err := buildGraphWithModelFactory(snapshot, nil, func(provider string, modelName string, _ string) (any, error) {
		return clients.NewModelClientAt(provider, modelName, server.URL)
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	_, runErr := runnable.Invoke(t.Context(), map[string]any{"text": "a field"})
	if runErr == nil {
		t.Fatal("the run did not fail")
	}

	encoded, err := json.Marshal(FailedRun(runErr))
	if err != nil {
		t.Fatal(err)
	}
	var outcome map[string]any
	if err := json.Unmarshal(encoded, &outcome); err != nil {
		t.Fatal(err)
	}
	failure, _ := outcome["failure"].(map[string]any)
	if failure["reason"] != "key_refused" || failure["provider"] != "OPENAI" || failure["key_setting"] != "OPENAI_API_KEY" {
		t.Fatalf("the run stores no reason: %s", encoded)
	}
}
