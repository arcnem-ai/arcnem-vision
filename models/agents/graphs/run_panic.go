package graphs

import (
	"context"
	"errors"
	"fmt"
	"log"
	"runtime/debug"
	"strings"

	"github.com/smallnest/langgraphgo/graph"
	"github.com/smallnest/langgraphgo/prebuilt"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
)

// panicError logs a recovered panic with its stack and returns the error that
// the run stores. The value of the panic can hold content of a document, so only
// the log gets it. Call it in the deferred function that recovers, or the stack
// no longer shows where the panic was.
func panicError(ctx context.Context, where string, cause any) error {
	logPanic(ctx, where, cause)
	return fmt.Errorf("%s panicked", where)
}

func logPanic(ctx context.Context, where string, cause any) {
	runID := ""
	if tracker, ok := ctx.Value(runTrackerKey{}).(*RunTracker); ok {
		runID = tracker.RunID()
	}
	log.Printf("graph panic run_id=%s in=%q cause=%v\n%s", runID, where, cause, debug.Stack())
}

// workerAgent is the ReAct agent of a worker. langgraphgo recovers a panic in the
// agent's own nodes and returns its value as text without a stack.
type workerAgent struct {
	*graph.StateRunnable[map[string]any]
	maxToolCalls int64
}

func (a workerAgent) Invoke(ctx context.Context, state map[string]any) (map[string]any, error) {
	ctx = context.WithValue(ctx, toolCallLimitKey{}, &toolCallLimit{max: a.maxToolCalls})
	result, err := a.StateRunnable.Invoke(ctx, state)
	// An ordinary error of a node starts with "error in node".
	if err != nil && strings.HasPrefix(err.Error(), "panic in node ") {
		log.Printf("graph worker agent_panic err=%v", err)
		return nil, errors.New("the agent panicked")
	}
	return result, err
}

// panicLoggedModel and workerTool log the stack of a panic before
// langgraphgo recovers it. They panic again because the agent would give the
// error of a tool to its model and go on.
type panicLoggedModel struct{ llms.Model }

func (m panicLoggedModel) GenerateContent(ctx context.Context, messages []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
	defer logAndPanicAgain(ctx, "the model call of an agent")
	return m.Model.GenerateContent(ctx, messages, options...)
}

type workerTool struct {
	tools.Tool
	prebuilt.ToolWithSchema
}

func (t workerTool) Call(ctx context.Context, input string) (string, error) {
	defer logAndPanicAgain(ctx, "tool "+t.Name())
	if limit, ok := ctx.Value(toolCallLimitKey{}).(*toolCallLimit); ok && limit.calls.Add(1) > limit.max {
		return "", fmt.Errorf("not called: the worker has used its %d tool calls (max_iterations)", limit.max)
	}
	return t.Tool.Call(ctx, input)
}

func logAndPanicAgain(ctx context.Context, where string) {
	if cause := recover(); cause != nil {
		logPanic(ctx, where, cause)
		panic(cause)
	}
}
