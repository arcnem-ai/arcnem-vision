package graphs

import (
	"context"
	"encoding/json"
	"fmt"
	"log"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/tmc/langchaingo/llms"
	"gorm.io/gorm"
)

// recordedSteps is what earlier attempts of a run left behind, per node and in
// the order the node ran.
type recordedSteps struct {
	lastOrder int32
	// finished holds the state deltas of the steps that need not run again.
	finished map[string][]map[string]any
	// repeated holds the steps that run again: a node's first step without a usable
	// result and all its later ones. Results carry no round number, so a later one
	// would otherwise be taken for an earlier round.
	repeated map[string][]*dbmodels.AgentGraphRunStep
}

func loadRecordedSteps(db *gorm.DB, runID string) (recordedSteps, error) {
	var rows []*dbmodels.AgentGraphRunStep
	if err := db.Where("run_id = ?", runID).Order("step_order").Find(&rows).Error; err != nil {
		return recordedSteps{}, fmt.Errorf("load recorded steps: %w", err)
	}
	recorded := recordedSteps{
		finished: make(map[string][]map[string]any),
		repeated: make(map[string][]*dbmodels.AgentGraphRunStep),
	}
	rowMissing := false
	for _, row := range rows {
		// A gap in the order is a step whose row was never written. It can belong
		// to any node, so no result after it is certain to be of its round.
		rowMissing = rowMissing || row.StepOrder != recorded.lastOrder+1
		recorded.lastOrder = row.StepOrder
		delta, ok := finishedStepDelta(row)
		if !ok || rowMissing || len(recorded.repeated[row.NodeKey]) > 0 {
			recorded.repeated[row.NodeKey] = append(recorded.repeated[row.NodeKey], row)
			continue
		}
		recorded.finished[row.NodeKey] = append(recorded.finished[row.NodeKey], delta)
	}
	return recorded, nil
}

// finishedStepDelta returns the delta of a step that succeeded. A step that never
// ended has none, because its end writes both the time and the delta. A failed step
// stores its error text at "error". A node whose own output is a text at
// "error" looks the same and runs again, which costs a call but stays correct.
func finishedStepDelta(row *dbmodels.AgentGraphRunStep) (map[string]any, bool) {
	if row.StateDelta == nil {
		return nil, false
	}
	var delta map[string]any
	if err := json.Unmarshal([]byte(*row.StateDelta), &delta); err != nil {
		return nil, false
	}
	if _, failed := delta["error"].(string); failed {
		return nil, false
	}
	return delta, true
}

type runTrackerKey struct{}

// withRecordedSteps records the start and the end of a node. A repeated run takes
// the node's result from the step that an earlier attempt finished, so the
// node's model and tools are not called and paid for again. A run that has no time
// left stops at the first node without such a step.
//
// This replaces langgraphgo's Tracer, which writes a map without a lock and so
// ends the process when nodes run in parallel.
//
// inSupervisorLoop says that the node is a supervisor or its member. These write
// typed conversation messages and have their own limit of turns.
func withRecordedSteps(nodeKey string, inSupervisorLoop bool, run nodeFunc) nodeFunc {
	return func(ctx context.Context, state map[string]any) (delta map[string]any, err error) {
		tracker, tracked := ctx.Value(runTrackerKey{}).(*RunTracker)
		if !tracked {
			return run(ctx, state)
		}
		// withNodeTimeout recovers a panic in the node; this one is for the code
		// around it. langgraphgo would recover it too, but leave the step open.
		var step runningStep
		defer func() {
			if cause := recover(); cause != nil {
				delta, err = nil, panicError(ctx, "node "+nodeKey, cause)
				tracker.failStep(step, err)
			}
		}()
		if !inSupervisorLoop && tracker.steps.Add(1) > maxRunSteps {
			return nil, fmt.Errorf("the run reached its limit of %d steps; the workflow may have a loop without a way out", maxRunSteps)
		}
		if delta, ok := tracker.takeFinishedStep(nodeKey); ok {
			if inSupervisorLoop {
				if err := restoreMessages(delta); err != nil {
					return nil, fmt.Errorf("node %q: restore recorded messages: %w", nodeKey, err)
				}
			}
			if err := clients.SignRecordedLinks(ctx, delta); err != nil {
				return nil, fmt.Errorf("node %q: sign recorded links: %w", nodeKey, err)
			}
			log.Printf("graph run node_replayed run_id=%s node=%s", tracker.RunID(), nodeKey)
			return delta, nil
		}

		step = tracker.startStep(nodeKey)
		if step.row != nil {
			ctx = clients.ContextWithRunStep(ctx, clients.RunStep{
				ID: step.row.ID, RunID: tracker.RunID(), NodeKey: nodeKey, Order: step.row.StepOrder,
			})
		}
		err = ctx.Err()
		if err == nil {
			delta, err = run(ctx, state)
		}
		if err != nil {
			tracker.failStep(step, err)
			return nil, err
		}
		tracker.finishStep(step, delta)
		return delta, nil
	}
}

func restoreMessages(delta map[string]any) error {
	value, ok := delta["messages"]
	if !ok {
		return nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	var messages []llms.MessageContent
	if err := json.Unmarshal(encoded, &messages); err != nil {
		return err
	}
	delta["messages"] = messages
	return nil
}

func (t *RunTracker) takeFinishedStep(nodeKey string) (map[string]any, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	deltas := t.recorded.finished[nodeKey]
	if len(deltas) == 0 {
		return nil, false
	}
	t.recorded.finished[nodeKey] = deltas[1:]
	return deltas[0], true
}

func (t *RunTracker) takeRepeatedStep(nodeKey string) *dbmodels.AgentGraphRunStep {
	t.mu.Lock()
	defer t.mu.Unlock()
	steps := t.recorded.repeated[nodeKey]
	if len(steps) == 0 {
		return nil
	}
	t.recorded.repeated[nodeKey] = steps[1:]
	return steps[0]
}
