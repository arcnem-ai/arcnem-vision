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
	"github.com/smallnest/langgraphgo/graph"
)

type uploadGraphRun struct {
	RunID   string            `json:"run_id"`
	Outcome graphs.RunOutcome `json:"outcome"`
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

	run, err := step.Run(ctx, "run-graph", func(ctx context.Context) (*uploadGraphRun, error) {
		builtGraph, err := graphs.BuildGraph(result.GraphSnapshot, mcpClient)
		if err != nil {
			return nil, inngestgo.NoRetryError(fmt.Errorf("failed to build graph: %w", err))
		}
		if builtGraph == nil {
			return nil, inngestgo.NoRetryError(fmt.Errorf("built graph is nil"))
		}

		// Presign here, after the concurrency slot is acquired, so a run that
		// waited for its slot still gets a URL that has not expired.
		initialState, err := uploadInitialState(ctx, s3Client, result.Document)
		if err != nil {
			return nil, inngestgo.NoRetryError(err)
		}

		tracker, err := graphs.NewRunTrackerWithOptions(
			db,
			result.GraphSnapshot.AgentGraph.ID,
			result.GraphSnapshot.AgentGraph.OrganizationID,
			initialState,
			graphs.RunTrackerOptions{
				ProjectID: result.Document.ProjectID,
			},
		)
		if err != nil {
			return nil, fmt.Errorf("failed to create run tracker: %w", err)
		}

		tracer := graph.NewTracer()
		tracer.AddHook(tracker)
		// Attach tracer directly to the compiled runnable so node-level events fire.
		builtGraph.SetTracer(tracer)
		ctx = clients.ContextWithMCPExecutionScope(ctx, db, s3Client, result.Document.OrganizationID, result.Document.ProjectID, []string{result.Document.ID})
		graphState, graphErr := builtGraph.Invoke(clients.ContextWithExecutionID(ctx, tracker.RunID()), initialState)
		return &uploadGraphRun{
			RunID:   tracker.RunID(),
			Outcome: graphs.GraphRunOutcome(graphState, graphErr),
		}, nil
	})
	if err != nil {
		return nil, err
	}
	if run == nil {
		return nil, inngestgo.NoRetryError(fmt.Errorf("graph run result was nil"))
	}

	return finishRun(ctx, db, run.RunID, result.GraphSnapshot.AgentGraph.OrganizationID, run.Outcome)
}
