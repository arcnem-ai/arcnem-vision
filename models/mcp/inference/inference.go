// Package inference runs the image models behind one contract per job. Each
// provider has an adapter, and the model row names the one that runs it.
package inference

import (
	"context"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// Every contract returns a CallInfo, also with an error, so a failed call can be
// recorded.

// Segmenter finds the parts of an image. Params are the model's own inputs,
// such as a text prompt; they win over the defaults in the model row.
type Segmenter interface {
	Segment(ctx context.Context, image Image, params map[string]any) (*Segmentation, CallInfo, error)
}

// TextReader reads the text in an image.
type TextReader interface {
	ReadText(ctx context.Context, image Image, params map[string]any) (*TextReading, CallInfo, error)
}

// Embedder turns images and text into vectors of one space. The caller checks
// the length against the model row's embedding_dim.
type Embedder interface {
	EmbedImage(ctx context.Context, image Image) ([]float64, CallInfo, error)
	EmbedText(ctx context.Context, text string) ([]float64, CallInfo, error)
}

type Segmentation struct {
	// Input is what the model got, without the image. A text prompt is always
	// text_prompt here, whatever the model calls it.
	Input map[string]any
	// Result is a MaskResult, or the model's own answer from replicate_segmentation.
	Result any
	// Findings are the areas in Result. It is nil when their places are not known,
	// and empty when the model found nothing.
	Findings []Finding
	// Overlay is the picture that the model drew, if it returns one.
	Overlay *OverlayImage
}

type OverlayImage struct {
	Data        []byte
	ContentType string
}

type TextReading struct {
	// Input is what the model got, without the image.
	Input map[string]any
	Text  string
	// AvgConfidence is 0 to 100, or nil when the model gives none.
	AvgConfidence *int
	Raw           any
	// Findings are the blocks of the text, or nil when the model gives no places.
	Findings []Finding
}

// NewSegmenter builds the adapter named by the model row.
func NewSegmenter(model *dbmodels.Model) (Segmenter, error) {
	adapter, err := segmentationJob.adapter(model)
	if err != nil {
		return nil, err
	}
	switch adapter {
	case AdapterReplicateSegmentation:
		return newReplicateSegmenter(model)
	case AdapterReplicateSAM3:
		return newReplicateSAM3Segmenter(model)
	default:
		return nil, segmentationJob.unknownAdapter(model, adapter)
	}
}

// NewTextReader builds the adapter named by the model row.
func NewTextReader(model *dbmodels.Model) (TextReader, error) {
	adapter, err := textReaderJob.adapter(model)
	if err != nil {
		return nil, err
	}
	switch adapter {
	case AdapterReplicateDeepseekMarkdown, AdapterReplicateDotsConfidence:
		return newReplicateTextReader(model, adapter)
	default:
		return nil, textReaderJob.unknownAdapter(model, adapter)
	}
}

// NewEmbedder builds the adapter named by the model row.
func NewEmbedder(model *dbmodels.Model) (Embedder, error) {
	adapter, err := embeddingJob.adapter(model)
	if err != nil {
		return nil, err
	}
	switch adapter {
	case AdapterReplicateCLIP:
		return newReplicateCLIPEmbedder(model)
	case AdapterGoogleEmbedding:
		return newGoogleEmbedder(model)
	default:
		return nil, embeddingJob.unknownAdapter(model, adapter)
	}
}
