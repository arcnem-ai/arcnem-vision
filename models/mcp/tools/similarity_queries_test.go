package tools

import (
	"strings"
	"testing"
)

func TestSimilarityStaysWithinSourceProjectAndModel(t *testing.T) {
	for _, target := range []struct{ table, column string }{
		{"document_description_embeddings", "document_description_id"},
		{"document_embeddings", "document_id"},
	} {
		for _, useIndex := range []bool{true, false} {
			query := buildEmbeddingSimilarityQuery(target.table, target.column, 768, useIndex)
			for _, fragment := range []string{
				target.table + " target",
				"target.model_id = ?",
				"target.embedding_dim = 768",
				"target." + target.column + " != ?",
				"d.organization_id = ? AND d.project_id = ?",
			} {
				if !strings.Contains(query, fragment) {
					t.Fatalf("expected query to contain %q, got:\n%s", fragment, query)
				}
			}
		}
	}
}
