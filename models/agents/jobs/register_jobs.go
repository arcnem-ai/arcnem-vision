package jobs

import (
	"context"
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/arcnem-ai/arcnem-vision/models/agents/inputs"
	"github.com/inngest/inngestgo"
	"gorm.io/gorm"
)

// graphRunRepeats is how often Inngest repeats a step that failed. The time limit
// of a run is graphs.RunTimeLimit inside run-graph and not an Inngest timeout:
// that one also counts the wait for a concurrency slot, and it cancels the
// function without stopping the graph or closing the run.
const graphRunRepeats = 2

// RegisterJobs registers the agents' Inngest functions. Both graph-run
// functions share one per-organization concurrency budget of
// orgConcurrencyLimit executing steps.
func RegisterJobs(
	inngestClient inngestgo.Client,
	dbClient *gorm.DB,
	s3Client *clients.S3Client,
	mcpClient *clients.MCPClient,
	orgConcurrencyLimit int,
) error {
	processDocumentUpload := func(ctx context.Context, input inngestgo.Input[inputs.ProcessDocumentUploadInput]) (any, error) {
		return ProcessDocumentUpload(ctx, dbClient, s3Client, mcpClient, input)
	}
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:          "process-document-upload",
		Concurrency: graphRunConcurrency(orgConcurrencyLimit),
		Retries:     inngestgo.IntPtr(graphRunRepeats),
	},
		inngestgo.EventTrigger("document/process.upload", nil),
		processDocumentUpload,
	); err != nil {
		return fmt.Errorf("register process-document-upload: %w", err)
	}

	executeWorkflow := func(ctx context.Context, input inngestgo.Input[inputs.ExecuteWorkflowInput]) (any, error) {
		return ExecuteWorkflow(ctx, dbClient, s3Client, mcpClient, input)
	}
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:          "workflow-execute",
		Concurrency: graphRunConcurrency(orgConcurrencyLimit),
		Retries:     inngestgo.IntPtr(graphRunRepeats),
	},
		inngestgo.EventTrigger("workflow/execute", nil),
		executeWorkflow,
	); err != nil {
		return fmt.Errorf("register workflow-execute: %w", err)
	}

	closeFailedRun := func(ctx context.Context, input inngestgo.Input[inputs.FailedFunctionInput]) (any, error) {
		return CloseFailedRun(ctx, dbClient, input)
	}
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:      "close-failed-run",
		Retries: inngestgo.IntPtr(graphRunRepeats),
	},
		inngestgo.EventTrigger("inngest/function.failed", inngestgo.StrPtr(fmt.Sprintf(
			"event.data.function_id == '%[1]s-process-document-upload' || event.data.function_id == '%[1]s-workflow-execute'",
			inngestClient.AppID(),
		))),
		closeFailedRun,
	); err != nil {
		return fmt.Errorf("register close-failed-run: %w", err)
	}

	failStaleRuns := func(ctx context.Context, _ inngestgo.Input[map[string]any]) (any, error) {
		return FailStaleRuns(ctx, dbClient)
	}
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:      "fail-stale-runs",
		Retries: inngestgo.IntPtr(graphRunRepeats),
	},
		inngestgo.CronTrigger(staleRunSchedule),
		failStaleRuns,
	); err != nil {
		return fmt.Errorf("register fail-stale-runs: %w", err)
	}

	deleteUploads := func(ctx context.Context, _ inngestgo.Input[map[string]any]) (any, error) {
		return DeleteUnconfirmedUploads(ctx, dbClient, s3Client)
	}
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:      "delete-unconfirmed-uploads",
		Retries: inngestgo.IntPtr(graphRunRepeats),
	},
		inngestgo.CronTrigger(unconfirmedUploadSchedule),
		deleteUploads,
	); err != nil {
		return fmt.Errorf("register delete-unconfirmed-uploads: %w", err)
	}

	return nil
}
