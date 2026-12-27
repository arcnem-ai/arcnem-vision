package graphs

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/tmc/langchaingo/llms"
	"gorm.io/gorm"
)

// runLog holds what a tracker wrote and published, in order.
type runLog struct {
	mu      sync.Mutex
	entries []string
}

func (l *runLog) add(format string, values ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, fmt.Sprintf(format, values...))
}

func newLoggedTracker(t *testing.T, recorded recordedSteps, timeLeft time.Duration) (*RunTracker, *runLog) {
	t.Helper()
	tracker := newTestTracker(t, recorded, timeLeft)
	tracker.stepOrder.Store(recorded.lastOrder)
	written := &runLog{}
	if err := tracker.db.Callback().Create().Replace("gorm:create", func(tx *gorm.DB) {
		step := tx.Statement.Dest.(*dbmodels.AgentGraphRunStep)
		if step.RunID != "run-1" || step.StartedAt.IsZero() {
			t.Errorf("incomplete step row: %+v", step)
		}
		written.add("insert %d %s", step.StepOrder, step.NodeKey)
	}); err != nil {
		t.Fatal(err)
	}
	if err := tracker.db.Callback().Update().Replace("gorm:update", func(tx *gorm.DB) {
		step := tx.Statement.Model.(*dbmodels.AgentGraphRunStep)
		values := tx.Statement.Dest.(map[string]any)
		if startedAt, restarted := values["started_at"]; restarted {
			if startedAt.(time.Time).IsZero() || values["finished_at"] != nil || values["state_delta"] != nil {
				t.Errorf("a repeated step must start empty: %v", values)
			}
			written.add("restart %d %s", step.StepOrder, step.NodeKey)
			return
		}
		if finishedAt, ok := values["finished_at"].(time.Time); !ok || finishedAt.IsZero() {
			t.Errorf("a finished step has no time: %v", values)
		}
		written.add("finish %d %s %v", step.StepOrder, step.NodeKey, values["state_delta"])
	}); err != nil {
		t.Fatal(err)
	}
	publishDashboardEvent = func(_ context.Context, event realtime.DashboardEvent) error {
		if event.RunID != "run-1" {
			t.Errorf("event of another run: %+v", event)
		}
		written.add("publish %s", event.Reason)
		return nil
	}
	return tracker, written
}

func textStepSnapshot(nodeKeys []string, edges ...[2]string) *Snapshot {
	snapshot := &Snapshot{AgentGraph: &dbmodels.AgentGraph{EntryNode: nodeKeys[0]}}
	for _, key := range nodeKeys {
		snapshot.Nodes = append(snapshot.Nodes, &SnapshotNode{
			Model: fakeModel("OPENAI", key),
			Node:  &dbmodels.AgentGraphNode{NodeKey: key, NodeType: "worker", InputKey: stringPtr("text"), OutputKey: stringPtr("out_" + key), Config: `{"max_iterations":1}`},
		})
	}
	for _, edge := range edges {
		snapshot.Edges = append(snapshot.Edges, &dbmodels.AgentGraphEdge{FromNode: edge[0], ToNode: edge[1]})
	}
	return snapshot
}

// answerWithModelName gives each model its own name as the answer; the model
// named "broken" fails.
func answerWithModelName(_ string, modelName string, _ string) (any, error) {
	return &scriptedLLM{generate: func(context.Context, []llms.MessageContent, ...llms.CallOption) (*llms.ContentResponse, error) {
		if modelName == "broken" {
			return nil, errors.New("provider unavailable")
		}
		return textResponse(modelName), nil
	}}, nil
}

// langgraphgo's own tracer writes a map without a lock when nodes start
// together, which ends the process. Run this with -race.
func TestParallelNodesRecordTheirOwnSteps(t *testing.T) {
	keys := []string{"start"}
	var edges [][2]string
	for i := range 8 {
		key := fmt.Sprintf("branch_%d", i)
		keys = append(keys, key)
		edges = append(edges, [2]string{"start", key}, [2]string{key, "END"})
	}
	for range 50 {
		runnable, err := buildGraphWithModelFactory(textStepSnapshot(keys, edges...), nil, answerWithModelName, unexpectedDeciderFactory)
		if err != nil {
			t.Fatal(err)
		}
		tracker, written := newLoggedTracker(t, recordedSteps{}, time.Minute)
		outcome, err := InvokeRun(context.Background(), runnable, tracker, map[string]any{"text": "hello"})
		if err != nil || outcome.Status != "completed" {
			t.Fatalf("InvokeRun = %+v, %v", outcome, err)
		}

		events := 0
		started, finished := map[int]string{}, map[int]string{}
		for _, entry := range written.entries {
			var order int
			var node, delta string
			if entry == "publish "+realtime.DashboardReasonRunStepChanged {
				events++
			} else if _, err := fmt.Sscanf(entry, "insert %d %s", &order, &node); err == nil {
				started[order] = node
			} else if _, err := fmt.Sscanf(entry, "finish %d %s %s", &order, &node, &delta); err == nil && delta == fmt.Sprintf(`{"out_%s":"%s"}`, node, node) {
				finished[order] = node
			} else {
				t.Errorf("unexpected entry %q", entry)
			}
		}
		if events != 2*len(keys) || len(started) != len(keys) || started[1] != "start" {
			t.Fatalf("%d events, started steps %v", events, started)
		}
		for order := 1; order <= len(keys); order++ {
			if started[order] == "" || started[order] != finished[order] {
				t.Fatalf("step %d started as %q and finished as %q", order, started[order], finished[order])
			}
		}
	}
}

func TestRunRecordsAndPublishesEachStepInOrder(t *testing.T) {
	chain := func(second string) *Snapshot {
		return textStepSnapshot([]string{"first", second}, [2]string{"first", second}, [2]string{second, "END"})
	}
	for name, tc := range map[string]struct {
		snapshot *Snapshot
		recorded recordedSteps
		timeLeft time.Duration
		status   string
		want     []string
	}{
		"completed": {chain("second"), recordedSteps{}, time.Minute, "completed", []string{
			`insert 1 first`, "publish run-step-changed",
			`finish 1 first {"out_first":"first"}`, "publish run-step-changed",
			`insert 2 second`, "publish run-step-changed",
			`finish 2 second {"out_second":"second"}`, "publish run-step-changed",
		}},
		"failed node": {chain("broken"), recordedSteps{}, time.Minute, "failed", []string{
			`insert 1 first`, "publish run-step-changed",
			`finish 1 first {"out_first":"first"}`, "publish run-step-changed",
			`insert 2 broken`, "publish run-step-changed",
			`finish 2 broken {"error":"worker node \"broken\": error in node agent: provider request failed (status=error)","state":null}`, "publish run-step-changed",
		}},
		"replayed node": {
			chain("second"),
			recordedSteps{lastOrder: 1, finished: map[string][]map[string]any{"first": {{"out_first": "first"}}}},
			time.Minute, "completed", []string{
				`insert 2 second`, "publish run-step-changed",
				`finish 2 second {"out_second":"second"}`, "publish run-step-changed",
			},
		},
		"repeated node": {
			chain("second"),
			recordedSteps{lastOrder: 2, repeated: map[string][]*dbmodels.AgentGraphRunStep{"first": {{ID: "step-2", RunID: "run-1", NodeKey: "first", StepOrder: 2}}}},
			time.Minute, "completed", []string{
				`restart 2 first`, "publish run-step-changed",
				`finish 2 first {"out_first":"first"}`, "publish run-step-changed",
				`insert 3 second`, "publish run-step-changed",
				`finish 3 second {"out_second":"second"}`, "publish run-step-changed",
			},
		},
		"no time left": {chain("second"), recordedSteps{}, -time.Second, "failed", []string{
			`insert 1 first`, "publish run-step-changed",
			`finish 1 first {"error":"context deadline exceeded","state":null}`, "publish run-step-changed",
		}},
	} {
		t.Run(name, func(t *testing.T) {
			runnable, err := buildGraphWithModelFactory(tc.snapshot, nil, answerWithModelName, unexpectedDeciderFactory)
			if err != nil {
				t.Fatal(err)
			}
			tracker, written := newLoggedTracker(t, tc.recorded, tc.timeLeft)
			outcome, err := InvokeRun(context.Background(), runnable, tracker, map[string]any{"text": "hello"})
			if err != nil || outcome.Status != tc.status {
				t.Fatalf("InvokeRun = %+v, %v", outcome, err)
			}
			if !slices.Equal(written.entries, tc.want) {
				t.Errorf("written:\n%q\nwant:\n%q", written.entries, tc.want)
			}
		})
	}
}

func TestSupervisorRunRecordsAndPublishesEachStepInOrder(t *testing.T) {
	calls := 0
	tracker, written := newLoggedTracker(t, recordedSteps{}, time.Minute)
	outcome, err := InvokeRun(context.Background(), buildCountedSupervisorGraph(t, &calls), tracker, map[string]any{"ocr_text": "INVOICE #1048"})
	if err != nil || outcome.Status != "completed" {
		t.Fatalf("InvokeRun = %+v, %v", outcome, err)
	}
	want := []string{
		`insert 1 ocr_review_supervisor`, "publish run-step-changed",
		`finish 1 ocr_review_supervisor {"__supervisor_iteration":1,"__supervisor_next":"billing_worker","messages":[{"role":"human","parts":[{"text":"Route this OCR text to the best specialist.","type":"text"},{"text":"INVOICE #1048","type":"text"}]},{"role":"ai","text":"[supervisor] routing to: billing_worker"}]}`, "publish run-step-changed",
		`insert 2 billing_worker`, "publish run-step-changed",
		`finish 2 billing_worker {"messages":[{"role":"ai","text":"Billing specialist summary"}]}`, "publish run-step-changed",
		`insert 3 ocr_review_supervisor`, "publish run-step-changed",
		`finish 3 ocr_review_supervisor {"__supervisor_iteration":2,"__supervisor_next":"FINISH","messages":[{"role":"ai","text":"[supervisor] routing to: FINISH"}],"ocr_review_summary":"Billing specialist summary"}`, "publish run-step-changed",
		`insert 4 save_review_summary`, "publish run-step-changed",
		`finish 4 save_review_summary {"saved_summary":"Saved: Billing specialist summary"}`, "publish run-step-changed",
	}
	if !slices.Equal(written.entries, want) {
		t.Errorf("written:\n%q\nwant:\n%q", written.entries, want)
	}
}
