package tools

import (
	"fmt"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
)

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
