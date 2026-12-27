package graphs

import (
	"context"

	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"gorm.io/gorm"
)

// FailuresInARow is how many runs of a workflow fail one after the other before a
// person is told. A refused key is told at once, because no later run can work.
// The overview has the same rule in
// server/packages/api/src/lib/run-results/failing-workflows.ts.
const FailuresInARow = 3

// FailingWorkflow is a workflow whose latest runs all failed.
type FailingWorkflow struct {
	WorkflowID string
	// RunCount is how many runs failed since the last one that worked.
	RunCount int
	// The reason of the given run, or empty when it has none of ours.
	Reason     string
	Provider   string
	KeySetting string
}

// FindFailingWorkflow returns the workflow of a failed run when a person must
// hear about it, or nil.
func FindFailingWorkflow(ctx context.Context, db *gorm.DB, runID string) (*FailingWorkflow, error) {
	var found []FailingWorkflow
	if err := db.WithContext(ctx).Raw(`
		SELECT run.agent_graph_id::text AS workflow_id,
			coalesce(run.failure_reason, '') AS reason,
			coalesce(run.failure_provider, '') AS provider,
			coalesce(run.failure_key_setting, '') AS key_setting,
			(
				SELECT count(*) FROM agent_graph_runs failed
				WHERE failed.agent_graph_id = run.agent_graph_id AND failed.status = 'failed'
					AND coalesce(failed.finished_at, failed.started_at) > coalesce((
						SELECT max(coalesce(worked.finished_at, worked.started_at)) FROM agent_graph_runs worked
						WHERE worked.agent_graph_id = run.agent_graph_id AND worked.status = 'completed'
					), '-infinity')
			) AS run_count
		FROM agent_graph_runs run
		WHERE run.id = ? AND run.status = 'failed'`, runID).Scan(&found).Error; err != nil {
		return nil, err
	}
	if len(found) == 0 || (found[0].RunCount < FailuresInARow && found[0].Reason != providers.KeyRefused) {
		return nil, nil
	}
	return &found[0], nil
}
