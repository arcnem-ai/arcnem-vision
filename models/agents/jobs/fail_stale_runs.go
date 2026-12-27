package jobs

import (
	"context"
	"errors"
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/graphs"
	"github.com/inngest/inngestgo"
	"github.com/inngest/inngestgo/step"
)

const staleRunSchedule = "*/10 * * * *"

// FailStaleRuns closes the runs that no attempt can still finish: their event was
// lost, or the agents died until the repeats were used up. Each run is closed in
// its own step. A replayed step returns the deliveries that are still pending, so
// a webhook is neither lost nor sent twice.
func FailStaleRuns(ctx context.Context, _ inngestgo.Input[map[string]any]) (any, error) {
	db, ok := GetDBClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("db not found in context"))
	}
	runs, err := step.Run(ctx, "find-stale-runs", func(ctx context.Context) ([]graphs.StaleRun, error) {
		return graphs.FindStaleRuns(ctx, db)
	})
	if err != nil {
		return nil, err
	}

	var deliveries []graphs.WebhookDispatch
	var failures []error
	var closed []string
	for _, run := range runs {
		result, err := step.Run(ctx, "fail-stale-run", func(context.Context) (graphs.FinalizeResult, error) {
			return graphs.FailStaleRun(db, run)
		})
		if err != nil {
			// One run that cannot be closed must not keep the others open.
			failures = append(failures, fmt.Errorf("close stale run %s: %w", run.ID, err))
			continue
		}
		if result.Transitioned {
			closed = append(closed, run.ID)
		}
		deliveries = append(deliveries, result.Deliveries...)
	}
	if len(deliveries) > 0 {
		if err := requestWebhookDeliveries(ctx, deliveries); err != nil {
			return nil, err
		}
	}
	if len(closed) > 0 {
		reportFailedRuns(ctx, db, closed)
	}
	if len(failures) > 0 {
		return nil, inngestgo.NoRetryError(errors.Join(failures...))
	}
	return map[string]any{"closed": len(closed)}, nil
}
