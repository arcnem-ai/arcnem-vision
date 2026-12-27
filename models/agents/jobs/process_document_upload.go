package jobs

import (
	"context"
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/agents/graphs"
	"github.com/arcnem-ai/arcnem-vision/models/agents/inputs"
	"github.com/arcnem-ai/arcnem-vision/models/agents/load"
	"github.com/google/uuid"
	"github.com/inngest/inngestgo"
	"github.com/inngest/inngestgo/step"
	"github.com/oklog/ulid/v2"
)

type uploadGraphRun struct {
	RunID   string            `json:"run_id"`
	Outcome graphs.RunOutcome `json:"outcome"`
}

// uploadRunID derives the ID of an upload's run from the Inngest run, so every
// repeat continues the same run and CloseFailedRun can find it. A ULID and a
// UUIDv7 both start with a 48-bit time in milliseconds; the rest is random.
func uploadRunID(inngestRunID string) (string, error) {
	id, err := ulid.Parse(inngestRunID)
	if err != nil {
		return "", fmt.Errorf("invalid Inngest run ID %q: %w", inngestRunID, err)
	}
	id[6] = id[6]&0x0f | 0x70 // version 7
	id[8] = id[8]&0x3f | 0x80 // RFC 9562 variant
	return uuid.UUID(id).String(), nil
}

func ProcessDocumentUpload(ctx context.Context, input inngestgo.Input[inputs.ProcessDocumentUploadInput]) (any, error) {
	db, ok := GetDBClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("db not found in context"))
	}
	s3Client, ok := GetS3Client(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("s3 not found in context"))
	}
	mcpClient, ok := GetMCPClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("mcp not found in context"))
	}

	if input.Event.Data.OrganizationID == uuid.Nil {
		return nil, inngestgo.NoRetryError(fmt.Errorf(
			"document %s upload event has no organization_id",
			input.Event.Data.DocumentID,
		))
	}

	result, err := step.Run(ctx, "load-document-and-agent-graph", func(ctx context.Context) (*load.DocumentAndAgentGraph, error) {
		return load.LoadDocumentAndAgentGraph(
			ctx,
			db,
			input.Event.Data.DocumentID,
			input.Event.Data.AgentGraphID,
		)
	})
	if err != nil {
		return nil, inngestgo.NoRetryError(
			fmt.Errorf("failed to load document and agent graph: %w", err),
		)
	}
	if result == nil {
		return nil, inngestgo.NoRetryError(
			fmt.Errorf("document and agent graph payload was nil"),
		)
	}
	if result.Document == nil {
		return nil, inngestgo.NoRetryError(fmt.Errorf("document payload was nil"))
	}
	if result.GraphSnapshot == nil || result.GraphSnapshot.AgentGraph == nil {
		if input.Event.Data.AgentGraphID != nil {
			return nil, inngestgo.NoRetryError(
				fmt.Errorf(
					"document %s could not access requested workflow %s",
					input.Event.Data.DocumentID,
					input.Event.Data.AgentGraphID,
				),
			)
		}
		return nil, inngestgo.NoRetryError(
			fmt.Errorf("document %s has no workflow assigned", input.Event.Data.DocumentID),
		)
	}

	if err := checkEventOrganization(input.Event.Data.OrganizationID, result.Document.OrganizationID); err != nil {
		return nil, inngestgo.NoRetryError(
			fmt.Errorf("document %s: %w", input.Event.Data.DocumentID, err),
		)
	}

	organizationID := result.GraphSnapshot.AgentGraph.OrganizationID
	runID, err := uploadRunID(input.InputCtx.RunID)
	if err != nil {
		return nil, inngestgo.NoRetryError(err)
	}

	run, err := step.Run(ctx, "run-graph", func(ctx context.Context) (*uploadGraphRun, error) {
		// Presign here, after the concurrency slot is acquired, so a run that
		// waited for its slot still gets a URL that has not expired.
		initialState, err := uploadInitialState(ctx, s3Client, result.Document)
		if err != nil {
			return nil, inngestgo.NoRetryError(err)
		}

		tracker, err := graphs.NewRunTrackerWithOptions(
			db,
			result.GraphSnapshot.AgentGraph.ID,
			organizationID,
			initialState,
			graphs.RunTrackerOptions{
				RunID:      runID,
				ProjectID:  result.Document.ProjectID,
				DocumentID: result.Document.ID,
				CreateRun:  true,
				Snapshot:   result.GraphSnapshot,
			},
		)
		if err != nil {
			return nil, trackerError(err)
		}

		// Build after the tracker made the run, so a workflow that cannot be
		// built is a failed run that a person can see.
		builtGraph, err := graphs.BuildGraph(result.GraphSnapshot, mcpClient)
		if err != nil {
			return &uploadGraphRun{RunID: tracker.RunID(), Outcome: graphs.FailedRun(err)}, nil
		}

		ctx = clients.ContextWithMCPExecutionScope(ctx, db, s3Client, result.Document.OrganizationID, result.Document.ProjectID, []string{result.Document.ID})
		outcome, err := graphs.InvokeRun(ctx, builtGraph, tracker, initialState)
		if err != nil {
			return nil, err
		}
		return &uploadGraphRun{RunID: tracker.RunID(), Outcome: outcome}, nil
	})
	if err != nil {
		// The step failed for good. Close the run that an attempt may have left open.
		return finishRun(ctx, db, runID, organizationID, graphs.FailedRun(err))
	}
	if run == nil {
		return nil, inngestgo.NoRetryError(fmt.Errorf("graph run result was nil"))
	}

	return finishRun(ctx, db, run.RunID, organizationID, run.Outcome)
}
