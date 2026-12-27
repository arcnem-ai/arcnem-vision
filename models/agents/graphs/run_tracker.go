package graphs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"sync"
	"sync/atomic"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/smallnest/langgraphgo/graph"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Verify RunTracker implements TraceHook.
var _ graph.TraceHook = (*RunTracker)(nil)

var publishDashboardEvent = realtime.PublishDashboardEvent

// RunTracker records graph execution to the agent_graph_runs and agent_graph_run_steps tables.
type RunTracker struct {
	db             *gorm.DB
	run            *dbmodels.AgentGraphRun
	organizationID string
	stepOrder      atomic.Int32
	mu             sync.Mutex
	// steps tracks in-flight steps by span so we can update them on end. The span
	// is the same pointer at start and end, while parallel spans can share an ID.
	steps map[*graph.TraceSpan]*dbmodels.AgentGraphRunStep
	// recorded holds the steps of earlier attempts that this one has not used yet.
	recorded recordedSteps
	// deadline is when the run has used up RunTimeLimit.
	deadline time.Time
}

type RunTrackerOptions struct {
	// RunID names the run. A repeat with the same ID continues that run.
	RunID     string
	ProjectID string
	// CreateRun makes the run's row if it does not exist yet. Without it the run
	// must have been accepted before.
	CreateRun bool
}

// ErrRunNotActive means that the run is missing or already has an outcome.
var ErrRunNotActive = errors.New("run is not queued or running")

// NewRunTrackerWithOptions claims the run for this attempt and returns a tracker
// that continues after the steps earlier attempts recorded.
func NewRunTrackerWithOptions(
	db *gorm.DB,
	agentGraphID string,
	organizationID string,
	initialState map[string]any,
	options RunTrackerOptions,
) (*RunTracker, error) {
	run := &dbmodels.AgentGraphRun{
		ID:           options.RunID,
		AgentGraphID: agentGraphID,
		ProjectID:    toNullableString(options.ProjectID),
		Status:       "running",
	}
	if options.CreateRun {
		stateJSON, err := json.Marshal(initialState)
		if err != nil {
			return nil, fmt.Errorf("failed to encode initial state: %w", err)
		}
		stateStr := string(stateJSON)
		run.InitialState = &stateStr
		if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(run).Error; err != nil {
			return nil, fmt.Errorf("failed to create run record: %w", err)
		}
		run.ID = options.RunID
	}
	worked, err := claimRun(db, options.RunID)
	if err != nil {
		return nil, fmt.Errorf("failed to claim run %s: %w", options.RunID, err)
	}
	recorded, err := loadRecordedSteps(db, options.RunID)
	if err != nil {
		return nil, err
	}

	tracker := &RunTracker{
		db:             db,
		run:            run,
		organizationID: organizationID,
		steps:          make(map[*graph.TraceSpan]*dbmodels.AgentGraphRunStep),
		recorded:       recorded,
		deadline:       time.Now().Add(RunTimeLimit - worked),
	}
	tracker.stepOrder.Store(recorded.lastOrder)

	tracker.publish(realtime.DashboardReasonRunCreated)

	return tracker, nil
}

// activeRunStatuses are the statuses of a run that has not reached a terminal
// status. An accepted service execution waits as queued until its graph starts.
var activeRunStatuses = []string{"queued", "running"}

// claimRun marks a run as running when its graph starts, and returns how long
// ago that first happened. A repeat finds the run already running and succeeds.
func claimRun(db *gorm.DB, runID string) (time.Duration, error) {
	var seconds []float64
	if err := db.Raw(`
		UPDATE agent_graph_runs
		SET status = 'running', running_at = coalesce(running_at, now())
		WHERE id = ? AND status IN ?
		RETURNING extract(epoch FROM now() - running_at)::float8`,
		runID, activeRunStatuses).Scan(&seconds).Error; err != nil {
		return 0, err
	}
	if len(seconds) == 0 {
		return 0, ErrRunNotActive
	}
	return time.Duration(seconds[0] * float64(time.Second)), nil
}

func toNullableString(value string) *string {
	if value == "" {
		return nil
	}

	return &value
}

// OnEvent implements graph.TraceHook.
func (t *RunTracker) OnEvent(_ context.Context, span *graph.TraceSpan) {
	switch span.Event {
	case graph.TraceEventNodeStart:
		if t.hasFinishedStep(span.NodeName) {
			// The step is recorded; withRecordedSteps returns its result.
			return
		}
		step, err := t.startStep(span)
		order := step.StepOrder
		if err != nil {
			log.Printf(
				"graph run node_start db_write_failed run_id=%s step_order=%d node=%s err=%v",
				t.run.ID,
				order,
				span.NodeName,
				err,
			)
			return
		}
		t.mu.Lock()
		t.steps[span] = step
		t.mu.Unlock()
		log.Printf(
			"graph run node_start run_id=%s step_order=%d node=%s",
			t.run.ID,
			order,
			span.NodeName,
		)
		t.publish(realtime.DashboardReasonRunStepChanged)

	case graph.TraceEventNodeEnd:
		t.mu.Lock()
		step, ok := t.steps[span]
		if ok {
			delete(t.steps, span)
		}
		t.mu.Unlock()
		if !ok {
			return
		}
		updates := map[string]any{"finished_at": span.EndTime}
		if span.State != nil {
			if deltaJSON, err := json.Marshal(span.State); err == nil {
				updates["state_delta"] = string(deltaJSON)
			}
		}
		if err := t.db.Model(step).Updates(updates).Error; err != nil {
			log.Printf(
				"graph run node_end db_write_failed run_id=%s step_order=%d node=%s err=%v",
				t.run.ID,
				step.StepOrder,
				step.NodeKey,
				err,
			)
		}
		log.Printf(
			"graph run node_end run_id=%s step_order=%d node=%s duration_ms=%d",
			t.run.ID,
			step.StepOrder,
			step.NodeKey,
			span.Duration.Milliseconds(),
		)
		t.publish(realtime.DashboardReasonRunStepChanged)

	case graph.TraceEventNodeError:
		t.mu.Lock()
		step, ok := t.steps[span]
		if ok {
			delete(t.steps, span)
		}
		t.mu.Unlock()
		updates := map[string]any{"finished_at": span.EndTime}
		errorPayload := map[string]any{}
		if span.Error != nil {
			errorPayload["error"] = span.Error.Error()
			var failure *nodeFailure
			if errors.As(span.Error, &failure) {
				maps.Copy(errorPayload, failure.record)
			}
		}
		if span.State != nil {
			errorPayload["state"] = span.State
		}
		if len(errorPayload) > 0 {
			if payloadJSON, err := json.Marshal(errorPayload); err == nil {
				updates["state_delta"] = string(payloadJSON)
			}
		}
		if ok {
			if err := t.db.Model(step).Updates(updates).Error; err != nil {
				log.Printf(
					"graph run node_error db_write_failed run_id=%s step_order=%d node=%s err=%v",
					t.run.ID,
					step.StepOrder,
					step.NodeKey,
					err,
				)
			}
		}
		stepOrder := int32(0)
		if ok {
			stepOrder = step.StepOrder
		}
		log.Printf(
			"graph run node_error run_id=%s step_order=%d node=%s duration_ms=%d",
			t.run.ID,
			stepOrder,
			span.NodeName,
			span.Duration.Milliseconds(),
		)
		// The failing node's error returns through Invoke; the job's finalize step
		// records the terminal status.
		if ok {
			t.publish(realtime.DashboardReasonRunStepChanged)
		}

	}
}

// startStep records that a node started. A round that an earlier attempt already
// recorded keeps its row, so a node's rows stay in the order of its rounds.
func (t *RunTracker) startStep(span *graph.TraceSpan) (*dbmodels.AgentGraphRunStep, error) {
	if step := t.takeRepeatedStep(span.NodeName); step != nil {
		return step, t.db.Model(step).Updates(map[string]any{
			"started_at": span.StartTime, "finished_at": nil, "state_delta": nil,
		}).Error
	}
	step := &dbmodels.AgentGraphRunStep{
		RunID:     t.run.ID,
		NodeKey:   span.NodeName,
		StepOrder: t.stepOrder.Add(1),
		StartedAt: span.StartTime,
	}
	return step, t.db.Create(step).Error
}

func terminalRunUpdates(outcome RunOutcome) (map[string]any, error) {
	if outcome.Status != "completed" && outcome.Status != "failed" {
		return nil, fmt.Errorf("invalid terminal run status %q", outcome.Status)
	}
	if outcome.Status == "failed" && outcome.Error == "" {
		return nil, fmt.Errorf("failed run requires an error")
	}

	updates := map[string]any{
		"status":      outcome.Status,
		"finished_at": time.Now(),
		"error":       nil,
	}
	if outcome.Error != "" {
		updates["error"] = outcome.Error
	}
	if outcome.FinalState != nil {
		stateJSON, err := json.Marshal(outcome.FinalState)
		if err == nil {
			updates["final_state"] = string(stateJSON)
		}
	}

	return updates, nil
}

func updateActiveRun(db *gorm.DB, runID string, updates map[string]any) *gorm.DB {
	return db.Model(&dbmodels.AgentGraphRun{}).
		Where("id = ? AND status IN ?", runID, activeRunStatuses).
		Updates(updates)
}

// FinalizeResult reports whether this call made the terminal transition and which
// webhook deliveries still need a send request.
type FinalizeResult struct {
	Transitioned bool
	Deliveries   []WebhookDispatch
}

// FinalizeRun atomically transitions a queued or running run once, queues its webhook
// deliveries in the same transaction, and publishes its terminal event.
// A run that is already terminal keeps its first outcome.
func FinalizeRun(db *gorm.DB, runID string, organizationID string, outcome RunOutcome) (FinalizeResult, error) {
	return finalizeRunIf(db, runID, organizationID, outcome, func(run *gorm.DB) *gorm.DB { return run })
}

// finalizeRunIf is FinalizeRun for a run that also matches the given condition
// at the moment of the transition.
func finalizeRunIf(db *gorm.DB, runID string, organizationID string, outcome RunOutcome, condition func(*gorm.DB) *gorm.DB) (FinalizeResult, error) {
	updates, err := terminalRunUpdates(outcome)
	if err != nil {
		return FinalizeResult{}, err
	}
	finishedAt := updates["finished_at"].(time.Time)

	var result FinalizeResult
	if err := db.Transaction(func(tx *gorm.DB) error {
		update := updateActiveRun(condition(tx), runID, updates)
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected == 0 {
			return nil
		}
		deliveries, err := queueWebhookDeliveries(tx, runID, outcome.Status, finishedAt)
		if err != nil {
			return err
		}
		result = FinalizeResult{Transitioned: true, Deliveries: deliveries}
		return nil
	}); err != nil {
		return FinalizeResult{}, err
	}
	if !result.Transitioned {
		deliveries, err := pendingWebhookDispatches(db, runID)
		return FinalizeResult{Deliveries: deliveries}, err
	}

	event := realtime.NewDashboardEvent(realtime.DashboardReasonRunFinished, organizationID)
	event.RunID = runID
	if err := publishDashboardEvent(context.Background(), event); err != nil {
		log.Printf(
			"graph run realtime_publish_failed run_id=%s reason=%s err=%v",
			runID,
			realtime.DashboardReasonRunFinished,
			err,
		)
	}

	return result, nil
}

// RunID returns the ID of the tracked run.
func (t *RunTracker) RunID() string {
	return t.run.ID
}

func (t *RunTracker) publish(reason string) {
	event := realtime.NewDashboardEvent(reason, t.organizationID)
	event.RunID = t.run.ID

	if err := publishDashboardEvent(context.Background(), event); err != nil {
		log.Printf(
			"graph run realtime_publish_failed run_id=%s reason=%s err=%v",
			t.run.ID,
			reason,
			err,
		)
	}
}
