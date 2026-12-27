package tools

import (
	"context"
	"fmt"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
	shareds3 "github.com/arcnem-ai/arcnem-vision/models/shared/s3"
)

// prepareDocumentImage opens the picture at the address that the document's row
// gives. The caller of a tool cannot name another one.
func prepareDocumentImage(ctx context.Context, s3Client *shareds3.S3Client, document *dbmodels.Document, name string) (inference.Image, error) {
	link, err := s3Client.PresignDownload(ctx, document.Bucket, document.ObjectKey, 15*time.Minute)
	if err != nil {
		return inference.Image{}, err
	}
	return inference.PrepareImage(ctx, name, link)
}

// imageToolError says which model failed on which document.
func imageToolError(job string, documentID string, model *dbmodels.Model, startedAt time.Time, err error) error {
	return fmt.Errorf(
		"%s failed for document_id=%s model=%s/%s version=%q total_duration_ms=%d: %w",
		job,
		documentID,
		model.Provider,
		model.Name,
		model.Version,
		time.Since(startedAt).Milliseconds(),
		err,
	)
}

// embeddingVector checks the length of a vector against its model row and
// writes it for pgvector. A vector of another length is never stored.
func embeddingVector(model *dbmodels.Model, values []float64) (string, error) {
	if model.EmbeddingDim == nil {
		return "", fmt.Errorf("model %s/%s has no embedding_dim", model.Provider, model.Name)
	}
	if len(values) != int(*model.EmbeddingDim) {
		return "", inference.InvalidAnswer(fmt.Errorf("model %s/%s returned a vector of length %d, want %d", model.Provider, model.Name, len(values), *model.EmbeddingDim))
	}
	return formatEmbeddingVector(values), nil
}
