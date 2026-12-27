package graphs

import (
	"context"
	"strings"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/tmc/langchaingo/llms"
)

// loopSnapshot is a worker and a condition that sends the run back to it for ever.
func loopSnapshot() *Snapshot {
	snapshot := textStepSnapshot([]string{"draft"}, [2]string{"draft", "check"})
	snapshot.Nodes = append(snapshot.Nodes, &SnapshotNode{Node: &dbmodels.AgentGraphNode{
		NodeKey: "check", NodeType: "condition",
		Config: `{"source_key":"out_draft","operator":"equals","value":"done","true_target":"END","false_target":"draft"}`,
	}})
	return snapshot
}

func TestALoopWithoutAnExitEndsAtTheStepLimit(t *testing.T) {
	runnable, err := buildGraphWithModelFactory(loopSnapshot(), nil, answerWithModelName, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	tracker, _ := newLoggedTracker(t, recordedSteps{}, 5*time.Second)
	outcome, err := InvokeRun(context.Background(), runnable, tracker, map[string]any{"text": "hello"})
	if err != nil || outcome.Status != "failed" || !strings.Contains(outcome.Error, "limit of 200 steps") {
		t.Fatalf("InvokeRun = %+v, %v", outcome, err)
	}
}

func TestAPlainWorkerHasATimeLimit(t *testing.T) {
	limited := false
	runnable, err := buildGraphWithModelFactory(
		textStepSnapshot([]string{"draft"}, [2]string{"draft", "END"}), nil,
		func(string, string, string) (any, error) {
			return &scriptedLLM{generate: func(ctx context.Context, _ []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
				_, limited = ctx.Deadline()
				return textResponse("done"), nil
			}}, nil
		}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := runnable.Invoke(context.Background(), map[string]any{"text": "hello"}); err != nil {
		t.Fatal(err)
	}
	if !limited {
		t.Error("the model call of a plain worker has no deadline")
	}
}

func TestANodePastItsTimeLimitOrInAPanicFails(t *testing.T) {
	for name, tc := range map[string]struct {
		run  nodeFunc
		want string
	}{
		"ignores its context": {func(context.Context, map[string]any) (map[string]any, error) {
			time.Sleep(time.Second)
			return nil, nil
		}, "node slow timed out after 10ms"},
		"panics": {func(context.Context, map[string]any) (map[string]any, error) { panic("broken") }, "panic in node slow: broken"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := withNodeTimeout(&NodeToAdd{Name: "slow", Fn: tc.run}, 10*time.Millisecond)(context.Background(), nil)
			if err == nil || err.Error() != tc.want {
				t.Errorf("got %v, want %q", err, tc.want)
			}
		})
	}
}

func TestSupervisorTurnsDoNotCountAsSteps(t *testing.T) {
	calls := 0
	tracker, _ := newLoggedTracker(t, recordedSteps{}, time.Minute)
	outcome, err := InvokeRun(context.Background(), buildCountedSupervisorGraph(t, &calls), tracker, map[string]any{"ocr_text": "INVOICE #1048"})
	// Only the node after the supervisor counts.
	if err != nil || outcome.Status != "completed" || tracker.steps.Load() != 1 {
		t.Fatalf("InvokeRun = %+v, %v after %d steps", outcome, err, tracker.steps.Load())
	}
}
