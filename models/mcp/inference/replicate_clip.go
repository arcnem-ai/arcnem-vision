package inference

import (
	"context"
	"errors"
	"fmt"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

const replicateCLIPTimeout = 90 * time.Second

type replicateCLIPEmbedder struct {
	model *replicateModel
}

func newReplicateCLIPEmbedder(model *dbmodels.Model) (Embedder, error) {
	runner, err := newReplicateModel(model, replicateCLIPTimeout)
	if err != nil {
		return nil, err
	}
	return &replicateCLIPEmbedder{model: runner}, nil
}

func (e *replicateCLIPEmbedder) EmbedImage(ctx context.Context, image Image) ([]float64, CallInfo, error) {
	output, _, info, err := e.model.runOnImage(ctx, image, nil)
	if err != nil {
		return nil, info, err
	}
	values, err := parseCLIPEmbedding(output)
	return values, info, err
}

func (e *replicateCLIPEmbedder) EmbedText(ctx context.Context, text string) ([]float64, CallInfo, error) {
	output, info, err := e.model.run(ctx, map[string]any{"text": text})
	if err != nil {
		return nil, info, err
	}
	values, err := parseCLIPEmbedding(output)
	return values, info, err
}

func parseCLIPEmbedding(output any) ([]float64, error) {
	object, ok := output.(map[string]any)
	if !ok {
		return nil, InvalidAnswer(fmt.Errorf("replicate output is not an object: %T", output))
	}
	raw, ok := object["embedding"]
	if !ok {
		return nil, InvalidAnswer(errors.New("replicate output has no embedding"))
	}
	items, ok := raw.([]any)
	if !ok {
		return nil, InvalidAnswer(fmt.Errorf("replicate embedding is not an array: %T", raw))
	}
	values := make([]float64, len(items))
	for i, item := range items {
		if values[i], ok = item.(float64); !ok {
			return nil, InvalidAnswer(fmt.Errorf("replicate embedding[%d] is not a number: %T", i, item))
		}
	}
	return values, nil
}
