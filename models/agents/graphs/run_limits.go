package graphs

import (
	"context"
	"fmt"
	"log"
	"sync/atomic"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/smallnest/langgraphgo/graph"
	"gorm.io/gorm"
)

const (
	// RunTimeLimit is how long a run may work, counted from the first start of
	// its graph and across repeats.
	RunTimeLimit = 30 * time.Minute

	// maxRunSteps is how many nodes one run may work through. The turns of a
	// supervisor and its members do not count; max_iterations limits those.
	maxRunSteps = 200

	// maxNodeIterations is the highest max_iterations that counts. A save refuses
	// more (MAX_NODE_ITERATIONS in server/packages/shared); a workflow that was
	// stored with more runs with this limit.
	maxNodeIterations = 25

	// nodeTimeLimit is how long one execution of a node may take. Supervisors and
	// their members have shorter limits.
	nodeTimeLimit = 15 * time.Minute

	// StaleRunAge is when the sweeper closes a run that has not finished. It is
	// longer than RunTimeLimit, so a run that still works is never stale.
	StaleRunAge = 2 * time.Hour

	// maxStaleRunsPerSweep bounds one sweep; the next one takes the rest.
	maxStaleRunsPerSweep = 100

	// stoppedNodeGrace is how long a stopped graph gets to record its last step.
	stoppedNodeGrace = 10 * time.Second
)

// toolCallLimit counts the tool calls of one run of a worker. One model turn can
// ask for many calls, so a limit on turns alone does not limit what they cost.
type toolCallLimit struct {
	max   int64
	calls atomic.Int64
}

type toolCallLimitKey struct{}

// InvokeRun runs the graph until it ends or the run has no time left. It returns
// an error only when the attempt itself was cut off, so a repeat can continue
// the run; every other result is an outcome to save.
func InvokeRun(ctx context.Context, builtGraph *graph.StateRunnable[map[string]any], tracker *RunTracker, initialState map[string]any) (RunOutcome, error) {
	ctx, closeSession := clients.ContextWithMCPSession(ctx)
	defer closeSession()
	runCtx, cancel := context.WithDeadline(ctx, tracker.deadline)
	defer cancel()
	graphCtx := clients.ContextWithExecutionID(context.WithValue(runCtx, runTrackerKey{}, tracker), tracker.RunID())

	type result struct {
		state map[string]any
		err   error
	}
	// In its own goroutine, so a node that ignores its context cannot hold the run open.
	done := make(chan result, 1)
	// The graph calls its routing functions and merges state in it too, outside
	// every node, so a panic there would end the process with every run in it.
	go func() {
		defer func() {
			if cause := recover(); cause != nil {
				done <- result{err: panicError(graphCtx, "the graph", cause)}
			}
		}()
		state, err := builtGraph.Invoke(graphCtx, initialState)
		done <- result{state, err}
	}()

	var ended result
	select {
	case ended = <-done:
	case <-runCtx.Done():
		select {
		case ended = <-done:
		case <-time.After(stoppedNodeGrace):
			ended.err = runCtx.Err()
		}
	}
	if ended.err != nil && ctx.Err() != nil {
		return RunOutcome{}, fmt.Errorf("graph run was interrupted: %w", ctx.Err())
	}
	if ended.err != nil && runCtx.Err() != nil {
		// Only the limit: the node that was next did nothing wrong.
		log.Printf("graph run time_limit run_id=%s err=%v", tracker.RunID(), ended.err)
		return FailedRun(fmt.Errorf("the run reached its time limit of %d minutes", int(RunTimeLimit.Minutes()))), nil
	}
	return GraphRunOutcome(ended.state, ended.err), nil
}

// StaleRun is a run that no attempt can still be working on.
type StaleRun struct {
	ID             string `json:"id"`
	OrganizationID string `json:"organization_id"`
}

// staleRuns limits a query on agent_graph_runs to stale runs. A queued run counts
// from when it was accepted and a running one from when its graph started, so a
// run that waited long and then started is not stale. Runs from before running_at
// existed have only started_at.
func staleRuns(db *gorm.DB) *gorm.DB {
	return db.Where(`(
		(agent_graph_runs.status = 'queued' AND agent_graph_runs.started_at < now() - make_interval(secs => ?)) OR
		(agent_graph_runs.status = 'running' AND coalesce(agent_graph_runs.running_at, agent_graph_runs.started_at) < now() - make_interval(secs => ?))
	)`, StaleRunAge.Seconds(), StaleRunAge.Seconds())
}

// FindStaleRuns lists the oldest stale runs.
func FindStaleRuns(ctx context.Context, db *gorm.DB) ([]StaleRun, error) {
	var runs []StaleRun
	err := staleRuns(db.WithContext(ctx).Table("agent_graph_runs")).
		Select("agent_graph_runs.id::text AS id, agent_graphs.organization_id::text AS organization_id").
		Joins("JOIN agent_graphs ON agent_graphs.id = agent_graph_runs.agent_graph_id").
		Order("agent_graph_runs.started_at").
		Limit(maxStaleRunsPerSweep).
		Scan(&runs).Error
	return runs, err
}

// FailStaleRun closes a run if it is still stale at this moment, so a run that
// started or finished after FindStaleRuns keeps its state.
func FailStaleRun(db *gorm.DB, run StaleRun) (FinalizeResult, error) {
	return finalizeRunIf(db, run.ID, run.OrganizationID,
		FailedRun(fmt.Errorf("the run did not finish within %d hours", int(StaleRunAge.Hours()))), staleRuns)
}
