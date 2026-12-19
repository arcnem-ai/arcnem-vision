package jobs

import (
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/inngest/inngestgo"
	"gorm.io/gorm"
)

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
	processDocumentUploadWithContext := WithJobContext(dbClient, s3Client, mcpClient, ProcessDocumentUpload)
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:          "process-document-upload",
		Concurrency: graphRunConcurrency(orgConcurrencyLimit),
	},
		inngestgo.EventTrigger("document/process.upload", nil),
		processDocumentUploadWithContext,
	); err != nil {
		return fmt.Errorf("register process-document-upload: %w", err)
	}

	executeWorkflowWithContext := WithJobContext(dbClient, s3Client, mcpClient, ExecuteWorkflow)
	if _, err := inngestgo.CreateFunction(inngestClient, inngestgo.FunctionOpts{
		ID:          "workflow-execute",
		Concurrency: graphRunConcurrency(orgConcurrencyLimit),
	},
		inngestgo.EventTrigger("workflow/execute", nil),
		executeWorkflowWithContext,
	); err != nil {
		return fmt.Errorf("register workflow-execute: %w", err)
	}

	return nil
}
