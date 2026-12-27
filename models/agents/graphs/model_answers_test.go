package graphs

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/smallnest/langgraphgo/graph"
	"github.com/tmc/langchaingo/llms"
	"gorm.io/gorm"
	gormtests "gorm.io/gorm/utils/tests"
)

// failedStepDelta runs a graph that must fail and returns what the RunTracker
// stored for its last step.
func failedStepDelta(t *testing.T, snapshot *Snapshot, baseURL string, state map[string]any) map[string]any {
	t.Helper()
	db, err := gorm.Open(gormtests.DummyDialector{}, &gorm.Config{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	stored := ""
	if err := db.Callback().Update().Replace("gorm:update", func(tx *gorm.DB) {
		if values, ok := tx.Statement.Dest.(map[string]any); ok {
			stored, _ = values["state_delta"].(string)
		}
		tx.RowsAffected = 1
	}); err != nil {
		t.Fatal(err)
	}
	previousPublisher := publishDashboardEvent
	publishDashboardEvent = func(context.Context, realtime.DashboardEvent) error { return nil }
	t.Cleanup(func() { publishDashboardEvent = previousPublisher })

	runnable, err := buildGraphWithModelFactory(snapshot, nil, func(provider string, modelName string, _ string) (any, error) {
		return clients.NewModelClientAt(provider, modelName, baseURL)
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	tracer := graph.NewTracer()
	tracer.AddHook(&RunTracker{db: db, run: &dbmodels.AgentGraphRun{ID: "run-1"}, organizationID: "org-1", steps: map[*graph.TraceSpan]*dbmodels.AgentGraphRunStep{}})
	runnable.SetTracer(tracer)
	if _, err := runnable.Invoke(context.Background(), state); err == nil {
		t.Fatal("the graph must fail")
	}
	var delta map[string]any
	if err := json.Unmarshal([]byte(stored), &delta); err != nil {
		t.Fatalf("invalid state delta %q: %v", stored, err)
	}
	return delta
}

func TestFailedStepKeepsItsModelRecord(t *testing.T) {
	const answered = `{"id":"g","model":"m-2026","status":"completed","usage":{"input_tokens":10,"output_tokens":5,"cost":0.25},"output":[%]}`
	text := strings.Replace(answered, "%", `{"type":"message","content":[{"type":"output_text","text":"no JSON"}]}`, 1)
	badRoute := strings.Replace(answered, "%", `{"type":"function_call","call_id":"c","name":"route","arguments":"{\"next\":\"nobody\"}"}`, 1)
	goodRoute := strings.Replace(badRoute, "nobody", "writer", 1)
	toolCall := strings.Replace(answered, "%", `{"type":"function_call","call_id":"c","name":"missing","arguments":"{}"}`, 1)

	model := fakeModel("OPENROUTER", "m")
	model.Config = openRouterCapableConfig
	worker := func(config string) *Snapshot {
		return &Snapshot{AgentGraph: &dbmodels.AgentGraph{EntryNode: "step"}, Nodes: []*SnapshotNode{
			{Model: model, Node: &dbmodels.AgentGraphNode{NodeKey: "step", NodeType: "worker", InputKey: stringPtr("text"), OutputKey: stringPtr("out"), Config: config}},
		}, Edges: []*dbmodels.AgentGraphEdge{{FromNode: "step", ToNode: "END"}}}
	}
	supervisor := func(memberConfig string, supervisorConfig string) *Snapshot {
		return &Snapshot{AgentGraph: &dbmodels.AgentGraph{EntryNode: "review"}, Nodes: []*SnapshotNode{
			{Model: model, Node: &dbmodels.AgentGraphNode{NodeKey: "review", NodeType: "supervisor", InputKey: stringPtr("text"), Config: supervisorConfig}},
			{Model: model, Node: &dbmodels.AgentGraphNode{NodeKey: "writer", NodeType: "worker", Config: memberConfig}},
		}}
	}
	const jsonOutput = `{"output_schema":{"type":"object","required":["a"],"properties":{"a":{"type":"string"}}}}`

	for _, tc := range []struct {
		name     string
		snapshot *Snapshot
		nodeKey  string
		replies  []string
		calls    int
	}{
		{"worker with a wrong answer", worker(jsonOutput), "step", []string{text}, 1},
		{"worker whose second call fails", worker(`{}`), "step", []string{toolCall, ""}, 1},
		{"supervisor with a wrong route", supervisor(`{}`, `{"members":["writer"]}`), "review", []string{badRoute}, 1},
		{"supervisor member", supervisor(jsonOutput, `{"members":["writer"]}`), "writer", []string{goodRoute, text}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("OPENROUTER_API_KEY", "test-key")
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				reply := tc.replies[min(calls, len(tc.replies)-1)]
				calls++
				if reply == "" {
					w.WriteHeader(http.StatusBadRequest)
					reply = `{"error":{"code":400}}`
				}
				_, _ = io.WriteString(w, reply)
			}))
			t.Cleanup(server.Close)
			delta := failedStepDelta(t, tc.snapshot, server.URL, map[string]any{"text": "hello"})
			checkFailedRecord(t, delta, tc.nodeKey, tc.calls)
		})
	}

	t.Run("a step that runs out of time", func(t *testing.T) {
		t.Setenv("OPENROUTER_API_KEY", "test-key")
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, text) }))
		t.Cleanup(server.Close)
		client, err := clients.NewModelClientAt("OPENROUTER", "m", server.URL)
		if err != nil {
			t.Fatal(err)
		}
		release := make(chan struct{})
		t.Cleanup(func() { close(release) })
		slow := &NodeToAdd{Name: "slow", Fn: func(ctx context.Context, _ map[string]any) (map[string]any, error) {
			_, err := client.(llms.Model).GenerateContent(ctx, []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "hello")})
			<-release
			return nil, err
		}}
		node := &SnapshotNode{Model: model, Node: &dbmodels.AgentGraphNode{NodeKey: "slow"}}
		_, err = withModelRecord(node, withNodeTimeout(slow, 300*time.Millisecond))(context.Background(), nil)
		var failure *nodeFailure
		if !errors.As(err, &failure) || !strings.Contains(err.Error(), "timed out") || failure.record[modelRecordStateKey("slow")] == nil {
			t.Fatalf("a timeout must keep the record: %v", err)
		}
	})
}

func checkFailedRecord(t *testing.T, delta map[string]any, nodeKey string, calls int) {
	t.Helper()
	record, _ := delta[modelRecordStateKey(nodeKey)].(map[string]any)
	answers, _ := record["calls"].([]any)
	if delta["error"] == nil || len(answers) != calls || record["cost_usd"] != 0.25*float64(calls) {
		t.Fatalf("unexpected state delta %v", delta)
	}
}
