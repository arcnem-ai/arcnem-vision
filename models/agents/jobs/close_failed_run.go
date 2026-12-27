package jobs

import (
	"context"
	"errors"
	"fmt"
	"log"

	"github.com/arcnem-ai/arcnem-vision/models/agents/graphs"
	"github.com/arcnem-ai/arcnem-vision/models/agents/inputs"
	"github.com/inngest/inngestgo"
)

// CloseFailedRun closes the run of a graph-run function that Inngest gave up on.
// The functions close their own run when a step returned its last error, but when
// the agents died in every attempt Inngest does not call the function again. A run
// that is already closed keeps its outcome, and its webhook is not sent twice.
func CloseFailedRun(ctx context.Context, input inngestgo.Input[inputs.FailedFunctionInput]) (any, error) {
	db, ok := GetDBClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("db not found in context"))
	}
	failed := input.Event.Data
	var runID string
	if failed.Event.Data.ExecutionID != nil {
		runID = failed.Event.Data.ExecutionID.String()
	} else {
		var err error
		if runID, err = uploadRunID(failed.RunID); err != nil {
			return nil, inngestgo.NoRetryError(err)
		}
	}
	// Inngest's text is about its call to the agents, so it goes to the log and not
	// to the clients that read the run.
	log.Printf("graph run function_failed run_id=%s err=%q", runID, failed.Error.Message)
	return nil, saveOutcome(ctx, db, runID, failed.Event.Data.OrganizationID.String(),
		graphs.FailedRun(errors.New("the agents stopped before the run finished")))
}
