package tools

import (
	"context"
	"fmt"

	"gorm.io/gorm"
)

const defaultFindSimilarLimit = 5

// The dimension that the vector indexes for CLIP are built for.
const clipEmbeddingDim = 768

const similarityScopeFilters = "d.organization_id = ? AND d.project_id = ?"

type similaritySource struct {
	Embedding      string `gorm:"column:embedding"`
	ModelID        string `gorm:"column:model_id"`
	OrganizationID string `gorm:"column:organization_id"`
	ProjectID      string `gorm:"column:project_id"`
}

// similarityOwnerTables is the FROM clause that leads from an embedding's
// owner column to its document d, and that owner column.
func similarityOwnerTables(idColumn string) (string, string) {
	if idColumn == "document_description_id" {
		return "document_descriptions dd JOIN documents d ON d.id = dd.document_id", "dd.id"
	}
	return "documents d", "d.id"
}

// buildSimilaritySourceQuery reads the CLIP vector to compare with. A
// description can also have a text vector of another model for document search;
// distances of two models do not belong in one ranking.
func buildSimilaritySourceQuery(tableName, idColumn string) string {
	ownerTables, ownerID := similarityOwnerTables(idColumn)
	return fmt.Sprintf(`
		SELECT source.embedding::text AS embedding, source.model_id, d.organization_id, d.project_id
		FROM %s
		JOIN %s source ON source.%s = %s
		JOIN models m ON m.id = source.model_id
		WHERE source.%s = ?
			AND source.embedding_dim = %d
			AND m.provider = 'REPLICATE' AND m.name = 'openai/clip' AND m.version = ''
	`, ownerTables, tableName, idColumn, ownerID, idColumn, clipEmbeddingDim)
}

func buildEmbeddingSimilarityQuery(tableName, idColumn string, useIndex bool) string {
	ownerTables, ownerID := similarityOwnerTables(idColumn)
	if useIndex {
		return fmt.Sprintf(`
			SELECT target.%[1]s AS id, target.embedding::vector(%[2]d) <=> ?::vector(%[2]d) AS distance
			FROM %[3]s target
			WHERE target.model_id = ?
				AND target.embedding_dim = %[2]d
				AND target.%[1]s != ?
				AND (SELECT TRUE FROM %[4]s WHERE %[5]s = target.%[1]s AND %[6]s)
			ORDER BY distance
			LIMIT ?
		`, idColumn, clipEmbeddingDim, tableName, ownerTables, ownerID, similarityScopeFilters)
	}
	return fmt.Sprintf(`
		SELECT target.%[1]s AS id, target.embedding <=> ?::vector AS distance
		FROM %[4]s
		JOIN %[3]s target ON target.%[1]s = %[5]s
		WHERE target.model_id = ?
			AND target.embedding_dim = %[2]d
			AND target.%[1]s != ?
			AND %[6]s
		ORDER BY distance
		LIMIT ?
	`, idColumn, clipEmbeddingDim, tableName, ownerTables, ownerID, similarityScopeFilters)
}

func runFindSimilarEmbeddings(
	ctx context.Context,
	db *gorm.DB,
	tableName string,
	idColumn string,
	sourceID string,
	limit int,
) ([]SimilarMatch, error) {
	var sources []similaritySource
	if err := db.WithContext(ctx).Raw(buildSimilaritySourceQuery(tableName, idColumn), sourceID).Scan(&sources).Error; err != nil {
		return nil, fmt.Errorf("similarity source query failed: %w", err)
	}
	if len(sources) == 0 {
		return nil, nil
	}
	source := sources[0]

	return runVectorSearch(
		ctx,
		db,
		similarityScopeFilters,
		[]any{source.OrganizationID, source.ProjectID},
		limit,
		func(tx *gorm.DB, useIndex bool) ([]SimilarMatch, error) {
			var results []SimilarMatch
			if err := tx.Raw(
				buildEmbeddingSimilarityQuery(tableName, idColumn, useIndex),
				source.Embedding,
				source.ModelID,
				sourceID,
				source.OrganizationID,
				source.ProjectID,
				limit,
			).Scan(&results).Error; err != nil {
				return nil, fmt.Errorf("similarity query failed: %w", err)
			}
			return results, nil
		},
	)
}
