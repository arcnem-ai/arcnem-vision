package jobs

import (
	"context"
	"fmt"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// documentURLTTL is how long a presigned document URL handed to a graph stays valid.
const documentURLTTL = 15 * time.Minute

// downloadPresigner makes a presigned download URL. *clients.S3Client implements it.
type downloadPresigner interface {
	PresignDownload(ctx context.Context, bucket string, key string, expiresIn time.Duration) (string, error)
}

// The graph-run functions presign document URLs inside their run-graph step,
// after the per-organization concurrency slot is acquired. A step before
// run-graph can finish long before run-graph gets a slot, so a URL made (and
// memoized) there could expire while the run waits. Step outputs therefore
// never carry a presigned URL.

func presignDocument(ctx context.Context, presigner downloadPresigner, document *dbmodels.Document) (string, error) {
	tempURL, err := presigner.PresignDownload(ctx, document.Bucket, document.ObjectKey, documentURLTTL)
	if err != nil {
		return "", fmt.Errorf("failed to produce temp url for document %s: %w", document.ID, err)
	}
	return tempURL, nil
}

// uploadInitialState builds the initial graph state of an upload run.
func uploadInitialState(ctx context.Context, presigner downloadPresigner, document *dbmodels.Document) (map[string]any, error) {
	tempURL, err := presignDocument(ctx, presigner, document)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"document_id": document.ID,
		"temp_url":    tempURL,
	}, nil
}

// workflowDocumentsState builds the document IDs and document entries of an
// explicit workflow execution, each with a fresh presigned URL.
func workflowDocumentsState(ctx context.Context, presigner downloadPresigner, documents []*dbmodels.Document) ([]string, []map[string]any, error) {
	documentIDs := make([]string, 0, len(documents))
	entries := make([]map[string]any, 0, len(documents))

	for _, document := range documents {
		tempURL, err := presignDocument(ctx, presigner, document)
		if err != nil {
			return nil, nil, err
		}

		documentIDs = append(documentIDs, document.ID)
		entries = append(entries, map[string]any{
			"id":              document.ID,
			"bucket":          document.Bucket,
			"object_key":      document.ObjectKey,
			"content_type":    document.ContentType,
			"size_bytes":      document.SizeBytes,
			"visibility":      document.Visibility,
			"organization_id": document.OrganizationID,
			"project_id":      document.ProjectID,
			"api_key_id":      document.APIKeyID,
			"created_at":      document.CreatedAt.Format(time.RFC3339),
			"temp_url":        tempURL,
		})
	}

	return documentIDs, entries, nil
}
