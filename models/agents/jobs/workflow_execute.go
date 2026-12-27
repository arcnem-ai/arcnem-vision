package jobs

import (
	"context"
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/agents/graphs"
	"github.com/arcnem-ai/arcnem-vision/models/agents/inputs"
	"github.com/arcnem-ai/arcnem-vision/models/agents/load"
	"github.com/inngest/inngestgo"
	"github.com/inngest/inngestgo/step"
	"gorm.io/gorm"
)

func ExecuteWorkflow(ctx context.Context, input inngestgo.Input[inputs.ExecuteWorkflowInput]) (any, error) {
	db, ok := GetDBClient(ctx)
	if !ok {
		return nil, inngestgo.NoRetryError(fmt.Errorf("db not found in context"))
	}
	executionID := input.Event.Data.ExecutionID.String()
	organizationID := input.Event.Data.OrganizationID.String()
	failRun := func(runErr error) (any, error) {
		return finishRun(ctx, db, executionID, organizationID, graphs.FailedRun(runErr))
	}
	s3Client, ok := GetS3Client(ctx)
	if !ok {
		return failRun(fmt.Errorf("s3 not found in context"))
	}
	mcpClient, ok := GetMCPClient(ctx)
	if !ok {
		return failRun(fmt.Errorf("mcp not found in context"))
	}

	payload, err := step.Run(ctx, "load-documents-and-agent-graph", func(ctx context.Context) (*load.WorkflowExecutionPayload, error) {
		payload, err := load.LoadWorkflowExecutionPayload(
			ctx,
			db,
			input.Event.Data.DocumentIDs,
			input.Event.Data.ExecutionID,
		)
		if err != nil {
			return nil, inngestgo.NoRetryError(fmt.Errorf("failed to load workflow execution payload: %w", err))
		}
		return payload, nil
	})
	if err != nil {
		return failRun(err)
	}
	if payload == nil {
		return failRun(fmt.Errorf("workflow execution payload was nil"))
	}
	if payload.GraphSnapshot == nil || payload.GraphSnapshot.AgentGraph == nil {
		return failRun(fmt.Errorf("workflow payload had no graph snapshot"))
	}
	organizationID = payload.GraphSnapshot.AgentGraph.OrganizationID
	if err := checkEventOrganization(input.Event.Data.OrganizationID, organizationID); err != nil {
		return failRun(err)
	}
	if len(payload.Documents) == 0 {
		return failRun(fmt.Errorf("workflow execution payload had no documents"))
	}

	outcome, err := step.Run(ctx, "run-graph", func(ctx context.Context) (graphs.RunOutcome, error) {
		return invokeWorkflowGraph(ctx, db, s3Client, mcpClient, input.Event.Data, payload)
	})
	if err != nil {
		// The step failed for good.
		return failRun(err)
	}

	return finishRun(ctx, db, executionID, organizationID, outcome)
}

// invokeWorkflowGraph returns an error only for a problem that a repeat can solve.
func invokeWorkflowGraph(
	ctx context.Context,
	db *gorm.DB,
	s3Client *clients.S3Client,
	mcpClient *clients.MCPClient,
	input inputs.ExecuteWorkflowInput,
	payload *load.WorkflowExecutionPayload,
) (graphs.RunOutcome, error) {
	// Presign here, inside run-graph after the concurrency slot is acquired,
	// so a run that waited for its slot still gets URLs that have not expired.
	documentIDs, documents, err := workflowDocumentsState(ctx, s3Client, payload.Documents)
	if err != nil {
		return graphs.FailedRun(err), nil
	}

	initialState := make(map[string]any, len(input.InitialState)+4)
	for key, value := range input.InitialState {
		initialState[key] = value
	}

	initialState["document_ids"] = documentIDs
	initialState["documents"] = documents
	if input.Scope != nil {
		initialState["scope"] = input.Scope
	}
	if len(documents) == 1 {
		initialState["document_id"] = documentIDs[0]
		initialState["temp_url"] = documents[0]["temp_url"]
	}

	projectID := payload.Documents[0].ProjectID
	for _, document := range payload.Documents[1:] {
		if document.ProjectID != projectID {
			return graphs.FailedRun(fmt.Errorf(
				"workflow execution %s spans multiple projects",
				input.ExecutionID.String(),
			)), nil
		}
	}

	tracker, err := graphs.NewRunTrackerWithOptions(
		db,
		payload.GraphSnapshot.AgentGraph.ID,
		payload.GraphSnapshot.AgentGraph.OrganizationID,
		initialState,
		graphs.RunTrackerOptions{
			RunID:     input.ExecutionID.String(),
			ProjectID: projectID,
		},
	)
	if err != nil {
		return graphs.RunOutcome{}, trackerError(err)
	}

	builtGraph, err := graphs.BuildGraph(payload.GraphSnapshot, mcpClient)
	if err != nil {
		return graphs.FailedRun(fmt.Errorf("failed to build graph: %w", err)), nil
	}
	if builtGraph == nil {
		return graphs.FailedRun(fmt.Errorf("built graph is nil")), nil
	}

	ctx = clients.ContextWithMCPExecutionScope(ctx, db, s3Client, payload.GraphSnapshot.AgentGraph.OrganizationID, projectID, documentIDs)
	return graphs.InvokeRun(ctx, builtGraph, tracker, initialState)
}
