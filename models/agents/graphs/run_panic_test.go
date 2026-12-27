package graphs

import (
	"bytes"
	"context"
	"log"
	"slices"
	"strings"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/smallnest/langgraphgo/graph"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
)

const panicText = "secret document text"

// modelsWithAPanic routes to the billing worker, whose model panics like the
// model named "panics".
func modelsWithAPanic(_ string, modelName string, _ string) (any, error) {
	return &scriptedLLM{generate: func(context.Context, []llms.MessageContent, ...llms.CallOption) (*llms.ContentResponse, error) {
		switch modelName {
		case "router-model":
			return toolCallResponse("billing_worker"), nil
		case "billing-model", "panics":
			panic(panicText)
		}
		return textResponse(panicText), nil
	}}, nil
}

// mergePanicSnapshot has a worker that starts a list of texts and a condition
// that adds a boolean to it. langgraphgo's AppendReducer panics on that, in the
// goroutine of the graph and not in one of a node.
func mergePanicSnapshot() *Snapshot {
	snapshot := textStepSnapshot([]string{"draft"}, [2]string{"draft", "check"})
	snapshot.AgentGraph.StateSchema = stringPtr(`{"notes":"append"}`)
	snapshot.Nodes[0].Node.OutputKey = stringPtr("notes")
	snapshot.Nodes = append(snapshot.Nodes, &SnapshotNode{Node: &dbmodels.AgentGraphNode{
		NodeKey: "check", NodeType: "condition", OutputKey: stringPtr("notes"),
		Config: `{"source_key":"text","operator":"equals","value":"hello","true_target":"END","false_target":"END"}`,
	}})
	return snapshot
}

type panickingTool struct{}

func (panickingTool) Name() string                                 { return "route" }
func (panickingTool) Description() string                          { return "" }
func (panickingTool) Schema() map[string]any                       { return map[string]any{"type": "object"} }
func (panickingTool) Call(context.Context, string) (string, error) { panic(panicText) }

func TestAPanicFailsOnlyItsOwnRun(t *testing.T) {
	built := func(snapshot *Snapshot) func(*testing.T) *graph.StateRunnable[map[string]any] {
		return func(t *testing.T) *graph.StateRunnable[map[string]any] {
			runnable, err := buildGraphWithModelFactory(snapshot, nil, modelsWithAPanic, unexpectedDeciderFactory)
			if err != nil {
				t.Fatal(err)
			}
			return runnable
		}
	}
	for name, tc := range map[string]struct {
		runnable func(*testing.T) *graph.StateRunnable[map[string]any]
		// failure is the end of the run's error.
		failure string
		// lastStep starts the record of the last step; steps is how many ended.
		lastStep string
		steps    int
		// frame is a function or file that the logged stack has to name.
		frame string
	}{
		"plain worker": {
			built(textStepSnapshot([]string{"panics"}, [2]string{"panics", "END"})),
			"the agent panicked", `finish 1 panics {"error":"worker node \"panics\": the agent panicked"`, 1, "modelsWithAPanic",
		},
		"supervisor member": {
			built(supervisorRouteSnapshot()),
			"the agent panicked", `finish 2 billing_worker {"error":"member worker \"billing_worker\": the agent panicked"`, 2, "modelsWithAPanic",
		},
		"tool of a worker": {
			func(t *testing.T) *graph.StateRunnable[map[string]any] {
				model, _ := modelsWithAPanic("", "router-model", "")
				agent, err := buildAgentMap(model.(llms.Model), []tools.Tool{panickingTool{}}, 2)
				if err != nil {
					t.Fatal(err)
				}
				return singleNodeGraph(t, func(ctx context.Context, _ map[string]any) (map[string]any, error) {
					return agent.Invoke(ctx, map[string]any{"messages": []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "hello")}})
				})
			},
			"the agent panicked", `finish 1 work {"error":"the agent panicked"`, 1, "panickingTool",
		},
		"wrapper of a node": {
			func(t *testing.T) *graph.StateRunnable[map[string]any] {
				return singleNodeGraph(t, func(context.Context, map[string]any) (map[string]any, error) { panic(panicText) })
			},
			"node work panicked", `finish 1 work {"error":"node work panicked"`, 1, "run_panic_test.go",
		},
		"state merge": {
			built(mergePanicSnapshot()),
			"the graph panicked", `finish 2 check {`, 2, "AppendReducer",
		},
	} {
		t.Run(name, func(t *testing.T) {
			// The other run is inside its node while this one panics.
			started, release := make(chan struct{}), make(chan struct{})
			otherGraph := singleNodeGraph(t, func(context.Context, map[string]any) (map[string]any, error) {
				close(started)
				<-release
				return map[string]any{"summary": "ok"}, nil
			})
			otherTracker := newTestTracker(t, recordedSteps{}, time.Minute)
			tracker, written := newLoggedTracker(t, recordedSteps{}, time.Minute)
			runnable := tc.runnable(t)
			other := make(chan RunOutcome, 1)
			go func() {
				outcome, _ := InvokeRun(context.Background(), otherGraph, otherTracker, nil)
				other <- outcome
			}()
			<-started

			var logged bytes.Buffer
			previous := log.Writer()
			log.SetOutput(&logged)
			outcome, err := InvokeRun(context.Background(), runnable, tracker, map[string]any{"text": "hello", "ocr_text": "INVOICE #1048"})
			log.SetOutput(previous)
			close(release)

			if ended := <-other; ended.Status != "completed" || ended.FinalState["summary"] != "ok" {
				t.Errorf("the other run = %+v", ended)
			}
			if err != nil || outcome.Status != "failed" || !strings.HasSuffix(outcome.Error, tc.failure) || strings.Contains(outcome.Error, panicText) {
				t.Errorf("InvokeRun = %+v, %v", outcome, err)
			}
			written.mu.Lock()
			finished := slices.DeleteFunc(slices.Clone(written.entries), func(entry string) bool { return !strings.HasPrefix(entry, "finish ") })
			written.mu.Unlock()
			if len(finished) != tc.steps || !strings.HasPrefix(finished[len(finished)-1], tc.lastStep) || strings.Contains(finished[len(finished)-1], panicText) {
				t.Errorf("ended steps: %q", finished)
			}
			if !strings.Contains(logged.String(), tc.frame) {
				t.Errorf("the log has no stack with %s:\n%s", tc.frame, logged.String())
			}
		})
	}
}
