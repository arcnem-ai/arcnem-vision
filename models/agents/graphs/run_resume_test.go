package graphs

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/smallnest/langgraphgo/graph"
	"github.com/tmc/langchaingo/llms"
	"gorm.io/gorm"
	gormtests "gorm.io/gorm/utils/tests"
)

func newTestTracker(t *testing.T, recorded recordedSteps, timeLeft time.Duration) *RunTracker {
	t.Helper()
	db, err := gorm.Open(gormtests.DummyDialector{}, &gorm.Config{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	previousPublisher := publishDashboardEvent
	publishDashboardEvent = func(context.Context, realtime.DashboardEvent) error { return nil }
	t.Cleanup(func() { publishDashboardEvent = previousPublisher })
	return &RunTracker{
		db: db, run: &dbmodels.AgentGraphRun{ID: "run-1"}, organizationID: "org-1",
		steps: make(map[*graph.TraceSpan]*dbmodels.AgentGraphRunStep), recorded: recorded, deadline: time.Now().Add(timeLeft),
	}
}

type stepRecord struct{ node, delta string }

type stepRecorder struct{ steps []stepRecord }

func (r *stepRecorder) OnEvent(_ context.Context, span *graph.TraceSpan) {
	if span.Event == graph.TraceEventNodeEnd {
		delta, _ := json.Marshal(span.State)
		r.steps = append(r.steps, stepRecord{span.NodeName, string(delta)})
	}
}

// buildCountedSupervisorGraph builds a graph whose supervisor and member share
// typed messages, and counts its model calls.
func buildCountedSupervisorGraph(t *testing.T, calls *int) *graph.StateRunnable[map[string]any] {
	t.Helper()
	runnable, err := buildGraphWithModelFactory(supervisorRouteSnapshot(), nil, func(_ string, modelName string, _ string) (any, error) {
		return &scriptedLLM{generate: func(_ context.Context, messages []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
			*calls++
			switch {
			case modelName == "router-model" && hasSpecialistReply(messages):
				return toolCallResponse("FINISH"), nil
			case modelName == "router-model":
				return toolCallResponse("billing_worker"), nil
			case modelName == "save-model":
				return textResponse("Saved: " + lastHumanInput(messages)), nil
			default:
				return textResponse("Billing specialist summary"), nil
			}
		}}, nil
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	return runnable
}

func TestRepeatedRunReplaysEachRecordedStep(t *testing.T) {
	initialState := func() map[string]any { return map[string]any{"ocr_text": "INVOICE #1048"} }
	calls := 0
	recorder := &stepRecorder{}
	tracer := graph.NewTracer()
	tracer.AddHook(recorder)
	runnable := buildCountedSupervisorGraph(t, &calls)
	runnable.SetTracer(tracer)
	if _, err := runnable.Invoke(context.Background(), initialState()); err != nil {
		t.Fatal(err)
	}
	total := calls
	if total != len(recorder.steps) || total < 4 {
		t.Fatalf("expected one model call per step, got %d calls and steps %v", total, recorder.steps)
	}

	// Whichever step the process died in, the repeat only runs what is missing.
	var want string
	for done := 0; done <= total; done++ {
		recorded := recordedSteps{finished: map[string][]map[string]any{}, lastOrder: int32(done)}
		for _, step := range recorder.steps[:done] {
			finishedAt := time.Now()
			delta, ok := finishedStepDelta(&dbmodels.AgentGraphRunStep{StateDelta: &step.delta, FinishedAt: &finishedAt})
			if !ok {
				t.Fatalf("step %v cannot be replayed", step)
			}
			recorded.finished[step.node] = append(recorded.finished[step.node], delta)
		}
		calls = 0
		outcome, err := InvokeRun(context.Background(), buildCountedSupervisorGraph(t, &calls), newTestTracker(t, recorded, time.Minute), initialState())
		if err != nil || outcome.Status != "completed" {
			t.Fatalf("after %d steps: %+v, %v", done, outcome, err)
		}
		if calls != total-done {
			t.Errorf("after %d steps: %d model calls, want %d", done, calls, total-done)
		}
		state, _ := json.Marshal(outcome.FinalState)
		if done == 0 {
			want = string(state)
		} else if string(state) != want {
			t.Errorf("after %d steps the final state differs:\n%s\nwant\n%s", done, state, want)
		}
	}
}

func TestRestoreMessagesKeepsToolCallsAndImages(t *testing.T) {
	messages := []llms.MessageContent{
		{Role: llms.ChatMessageTypeHuman, Parts: []llms.ContentPart{llms.ImageURLPart("data:image/png;base64,AA=="), llms.TextPart("look")}},
		{Role: llms.ChatMessageTypeAI, Parts: []llms.ContentPart{llms.ToolCall{ID: "c1", Type: "function", FunctionCall: &llms.FunctionCall{Name: "lookup", Arguments: `{"a":1}`}}}},
		{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{ToolCallID: "c1", Name: "lookup", Content: "42"}}},
		llms.TextParts(llms.ChatMessageTypeAI, "done"),
	}
	plain, err := plainJSONValue(map[string]any{"messages": messages})
	if err != nil {
		t.Fatal(err)
	}
	delta := plain.(map[string]any)
	if err := restoreMessages(delta); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(delta["messages"], messages) {
		t.Fatalf("messages changed: %#v", delta["messages"])
	}
}

func TestFinishedStepDeltaSkipsStepsThatMustRunAgain(t *testing.T) {
	text := func(value string) *string { return &value }
	for name, tc := range map[string]struct {
		delta *string
		want  bool
	}{
		"result":          {text(`{"summary":"ok"}`), true},
		"no output":       {text(`null`), true},
		"failed node":     {text(`{"error":"provider unavailable"}`), false},
		"null error":      {text(`{"error":null,"text":"ok"}`), true},
		"result not kept": {nil, false},
	} {
		if _, ok := finishedStepDelta(&dbmodels.AgentGraphRunStep{StateDelta: tc.delta}); ok != tc.want {
			t.Errorf("%s: replayed = %v, want %v", name, ok, tc.want)
		}
	}
}

func singleNodeGraph(t *testing.T, run nodeFunc) *graph.StateRunnable[map[string]any] {
	t.Helper()
	g := graph.NewStateGraph[map[string]any]()
	g.SetSchema(graph.NewMapSchema())
	g.AddNode("work", "work", withRecordedSteps("work", false, run))
	g.AddEdge("work", graph.END)
	g.SetEntryPoint("work")
	runnable, err := g.Compile()
	if err != nil {
		t.Fatal(err)
	}
	return runnable
}

func untilStopped(ctx context.Context, _ map[string]any) (map[string]any, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestInvokeRunFailsARunThatHasNoTimeLeft(t *testing.T) {
	outcome, err := InvokeRun(context.Background(), singleNodeGraph(t, untilStopped), newTestTracker(t, recordedSteps{}, 20*time.Millisecond), nil)
	if err != nil || outcome.Status != "failed" || outcome.Error != "the run reached its time limit of 30 minutes" {
		t.Fatalf("InvokeRun = %+v, %v", outcome, err)
	}

	called := false
	outcome, err = InvokeRun(context.Background(), singleNodeGraph(t, func(context.Context, map[string]any) (map[string]any, error) {
		called = true
		return nil, nil
	}), newTestTracker(t, recordedSteps{}, -time.Second), nil)
	if err != nil || outcome.Status != "failed" || called {
		t.Fatalf("a repeat after the limit must not work: %+v, %v, called %v", outcome, err, called)
	}
}

func TestInvokeRunCompletesAfterTheLimitWhenEachStepIsRecorded(t *testing.T) {
	recorded := recordedSteps{finished: map[string][]map[string]any{"work": {{"summary": "ok"}}}}
	outcome, err := InvokeRun(context.Background(), singleNodeGraph(t, untilStopped), newTestTracker(t, recorded, -time.Second), nil)
	if err != nil || outcome.Status != "completed" || outcome.FinalState["summary"] != "ok" {
		t.Fatalf("nothing is left to pay or wait for: %+v, %v", outcome, err)
	}
}

func TestInvokeRunReturnsAnInterruptedAttemptForARepeat(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	outcome, err := InvokeRun(ctx, singleNodeGraph(t, untilStopped), newTestTracker(t, recordedSteps{}, time.Minute), nil)
	if !errors.Is(err, context.Canceled) || outcome.Status != "" {
		t.Fatalf("a lost connection must not fail the run: %+v, %v", outcome, err)
	}
}
