package tools

import (
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

func TestEmbeddingVectorChecksTheLength(t *testing.T) {
	dimension := int32(3)
	model := &dbmodels.Model{Provider: "REPLICATE", Name: "openai/clip", EmbeddingDim: &dimension}

	vector, err := embeddingVector(model, []float64{0.125, -3.5e-07, 1})
	if err != nil || vector != "[0.125,-3.5e-07,1]" {
		t.Fatalf("got %q and error %v", vector, err)
	}
	if _, err := embeddingVector(model, []float64{1, 2}); err == nil || !strings.Contains(err.Error(), "length 2, want 3") {
		t.Errorf("a short vector gave error %v", err)
	}
	model.EmbeddingDim = nil
	if _, err := embeddingVector(model, []float64{1, 2, 3}); err == nil || !strings.Contains(err.Error(), "embedding_dim") {
		t.Errorf("a model without a dimension gave error %v", err)
	}
}
