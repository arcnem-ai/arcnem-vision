package graphs

import (
	"context"
	"strings"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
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
		"panics": {func(context.Context, map[string]any) (map[string]any, error) { panic("broken") }, "node slow panicked"},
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

type countingTool struct{ calls int }

func (*countingTool) Name() string           { return "read" }
func (*countingTool) Description() string    { return "Reads a document." }
func (*countingTool) Schema() map[string]any { return map[string]any{"type": "object"} }
func (c *countingTool) Call(context.Context, string) (string, error) {
	c.calls++
	return "text", nil
}

// The model asks for four tools in each turn, so a limit on turns alone would
// allow four times as many paid calls.
func TestMaxIterationsLimitsTheToolCallsOfAWorker(t *testing.T) {
	for config, limit := range map[string]int{
		`{}`:                    defaultWorkerMaxIterations,
		`{"max_iterations":0}`:  defaultWorkerMaxIterations,
		`{"max_iterations":1}`:  1,
		`{"max_iterations":6}`:  6,
		`{"max_iterations":40}`: maxNodeIterations,
	} {
		t.Run(config, func(t *testing.T) {
			_, maxIterations, opts, err := parseWorkerConfig(&SnapshotNode{Node: &dbmodels.AgentGraphNode{NodeKey: "work", Config: config}})
			if err != nil {
				t.Fatal(err)
			}
			turns, tool := 0, &countingTool{}
			var lastResult string
			model := &scriptedLLM{generate: func(_ context.Context, messages []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
				turns++
				if response, ok := messages[len(messages)-1].Parts[0].(llms.ToolCallResponse); ok {
					lastResult = response.Content
				}
				calls := make([]llms.ToolCall, 4)
				for i := range calls {
					calls[i] = llms.ToolCall{ID: "c", Type: "function", FunctionCall: &llms.FunctionCall{Name: "read", Arguments: `{}`}}
				}
				return &llms.ContentResponse{Choices: []*llms.ContentChoice{{ToolCalls: calls}}}, nil
			}}
			agent, err := buildAgentMap(model, []tools.Tool{tool}, maxIterations, opts...)
			if err != nil {
				t.Fatal(err)
			}
			// Each run of the worker has the whole limit.
			for run := 1; run <= 2; run++ {
				result, err := agent.Invoke(context.Background(), map[string]any{
					"messages": []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "hello")},
				})
				if err != nil {
					t.Fatal(err)
				}
				messages, _ := loadResultMessages(result)
				if output, _ := extractLastAIMessage(messages); !isMaxIterationsMessage(output) {
					t.Errorf("the worker ended with %q", output)
				}
				if turns != run*limit || tool.calls != run*limit {
					t.Errorf("after run %d: %d turns and %d tool calls, want %d of each", run, turns, tool.calls, run*limit)
				}
			}
			if limit > 1 && !strings.Contains(lastResult, "max_iterations") {
				t.Errorf("the model was not told about the limit: %q", lastResult)
			}
		})
	}
}
