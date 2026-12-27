package graphs

import (
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"sync"
	"sync/atomic"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/realtime"
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var publishDashboardEvent = realtime.PublishDashboardEvent

// RunTracker records graph execution to the agent_graph_runs and agent_graph_run_steps tables.
type RunTracker struct {
	db             *gorm.DB
	run            *dbmodels.AgentGraphRun
	organizationID string
	documentID     string
	stepOrder      atomic.Int32
	// steps counts towards maxRunSteps. Steps that a repeat takes from the
	// record count too, so a run has the same limit however often it repeats.
	steps atomic.Int32
	// mu guards recorded, which nodes that run in parallel share.
	mu sync.Mutex
	// recorded holds the steps of earlier attempts that this one has not used yet.
	recorded recordedSteps
	// deadline is when the run has used up RunTimeLimit.
	deadline time.Time
}

type RunTrackerOptions struct {
	// RunID names the run. A repeat with the same ID continues that run.
	RunID     string
	ProjectID string
	// DocumentID names the only document of the run. It stays empty for several.
	DocumentID string
	// CreateRun makes the run's row if it does not exist yet. Without it the run
	// must have been accepted before.
	CreateRun bool
	// Snapshot is the workflow that a new run stores. An accepted run has its own.
	Snapshot *Snapshot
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
		stateStr, err := encodeState(initialState)
		if err != nil {
			return nil, fmt.Errorf("failed to encode initial state: %w", err)
		}
		run.InitialState = &stateStr
		if options.Snapshot != nil {
			// The run can work without it. It only has no version then.
			if content, hash, err := PinSnapshot(options.Snapshot); err != nil {
				log.Printf("graph run pin_failed run_id=%s err=%v", options.RunID, err)
			} else {
				run.GraphSnapshot, run.GraphSnapshotHash = &content, &hash
			}
		}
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
		documentID:     options.DocumentID,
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

// runningStep is one execution of a node, from its start to its end.
type runningStep struct {
	nodeKey   string
	startedAt time.Time
	// row is nil when the start could not be written.
	row *dbmodels.AgentGraphRunStep
}

// startStep records and publishes that a node started. The caller ends the step
// with finishStep or failStep.
func (t *RunTracker) startStep(nodeKey string) runningStep {
	step := runningStep{nodeKey: nodeKey, startedAt: time.Now()}
	row, err := t.writeStepStart(step)
	if err != nil {
		log.Printf(
			"graph run node_start db_write_failed run_id=%s step_order=%d node=%s err=%v",
			t.run.ID,
			row.StepOrder,
			nodeKey,
			err,
		)
		return step
	}
	step.row = row
	log.Printf(
		"graph run node_start run_id=%s step_order=%d node=%s",
		t.run.ID,
		row.StepOrder,
		nodeKey,
	)
	t.publish(realtime.DashboardReasonRunStepChanged)
	return step
}

// writeStepStart stores the start of a step. A round that an earlier attempt already
// recorded keeps its row, so a node's rows stay in the order of its rounds.
func (t *RunTracker) writeStepStart(step runningStep) (*dbmodels.AgentGraphRunStep, error) {
	if row := t.takeRepeatedStep(step.nodeKey); row != nil {
		return row, t.db.Model(row).Updates(map[string]any{
			"started_at": step.startedAt, "finished_at": nil, "state_delta": nil,
		}).Error
	}
	row := &dbmodels.AgentGraphRunStep{
		RunID:     t.run.ID,
		NodeKey:   step.nodeKey,
		StepOrder: t.stepOrder.Add(1),
		StartedAt: step.startedAt,
	}
	return row, t.db.Create(row).Error
}

// finishStep records and publishes the result of a node.
func (t *RunTracker) finishStep(step runningStep, delta map[string]any) {
	t.endStep("node_end", step, delta)
}

// failStep records and publishes the error of a node, with the model record that
// the error carries. The error itself returns through Invoke; the job's finalize
// step records the terminal status.
func (t *RunTracker) failStep(step runningStep, err error) {
	// A failed node has no state. The key stays because stored steps have it.
	payload := map[string]any{"error": s3.RemoveLinks(err.Error()), "state": nil}
	var failure *nodeFailure
	if errors.As(err, &failure) {
		maps.Copy(payload, failure.record)
	}
	t.endStep("node_error", step, payload)
}

func (t *RunTracker) endStep(event string, step runningStep, stateDelta map[string]any) {
	finishedAt := time.Now()
	if step.row == nil {
		log.Printf("graph run %s not_recorded run_id=%s node=%s", event, t.run.ID, step.nodeKey)
		return
	}
	updates := map[string]any{"finished_at": finishedAt}
	if deltaJSON, err := encodeState(stateDelta); err == nil {
		updates["state_delta"] = deltaJSON
	}
	if err := t.db.Model(step.row).Updates(updates).Error; err != nil {
		log.Printf(
			"graph run %s db_write_failed run_id=%s step_order=%d node=%s err=%v",
			event,
			t.run.ID,
			step.row.StepOrder,
			step.nodeKey,
			err,
		)
	}
	log.Printf(
		"graph run %s run_id=%s step_order=%d node=%s duration_ms=%d",
		event,
		t.run.ID,
		step.row.StepOrder,
		step.nodeKey,
		finishedAt.Sub(step.startedAt).Milliseconds(),
	)
	t.publish(realtime.DashboardReasonRunStepChanged)
}

func terminalRunUpdates(outcome RunOutcome) (map[string]any, error) {
	if outcome.Status != "completed" && outcome.Status != "failed" {
		return nil, fmt.Errorf("invalid terminal run status %q", outcome.Status)
	}
	if outcome.Status == "failed" && outcome.Error == "" {
		return nil, fmt.Errorf("failed run requires an error")
	}

	updates := map[string]any{
		"status": outcome.Status,
		// started_at is the database's default, so the end comes from the same
		// clock. The agents' clock can be behind it, and the table refuses a run
		// that ends before it starts.
		"finished_at": gorm.Expr("now()"),
		"error":       nil,
	}
	if outcome.Error != "" {
		updates["error"] = outcome.Error
	}
	if failure := outcome.Failure; failure != nil {
		updates["failure_reason"] = failure.Reason
		updates["failure_provider"] = failure.Provider
		updates["failure_key_setting"] = failure.KeySetting
	}
	if outcome.FinalState != nil {
		stateJSON, err := encodeState(outcome.FinalState)
		if err == nil {
			updates["final_state"] = stateJSON
		}
	}

	return updates, nil
}

// finishedRun is what the terminal event says about a run besides its ID.
type finishedRun struct {
	AgentGraphID string
	// DocumentID is the only document of the run, or nil.
	DocumentID *string
	FinishedAt time.Time
}

func (finishedRun) TableName() string { return dbmodels.TableNameAgentGraphRun }

// returnFinishedRun reads the run with the update itself. The API names the
// documents of a run by the same rule, in review-rule.ts.
var returnFinishedRun = clause.Returning{Columns: []clause.Column{
	{Name: "agent_graph_id"},
	{Name: "finished_at"},
	{Raw: true, Name: `(
		SELECT CASE WHEN run.ids ->> 1 IS NULL THEN run.ids ->> 0 END
		FROM (SELECT coalesce(
			initial_state #> '{scope,documentIds}',
			initial_state -> 'document_ids',
			jsonb_build_array(initial_state ->> 'document_id')
		) AS ids) run
	) AS document_id`},
}}

func updateActiveRun(db *gorm.DB, finished *finishedRun, runID string, updates map[string]any) *gorm.DB {
	return db.Model(finished).
		Clauses(returnFinishedRun).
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
	var result FinalizeResult
	var finished finishedRun
	if err := db.Transaction(func(tx *gorm.DB) error {
		update := updateActiveRun(condition(tx), &finished, runID, updates)
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected == 0 {
			return nil
		}
		deliveries, err := queueWebhookDeliveries(tx, runID, outcome.Status, finished.FinishedAt)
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
	event.WorkflowID = finished.AgentGraphID
	if finished.DocumentID != nil {
		event.DocumentID = *finished.DocumentID
	}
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
	event.WorkflowID = t.run.AgentGraphID
	event.DocumentID = t.documentID

	if err := publishDashboardEvent(context.Background(), event); err != nil {
		log.Printf(
			"graph run realtime_publish_failed run_id=%s reason=%s err=%v",
			t.run.ID,
			reason,
			err,
		)
	}
}
