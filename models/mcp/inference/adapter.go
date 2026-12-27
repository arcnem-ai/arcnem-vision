package inference

import (
	"encoding/json"
	"fmt"
	"strings"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
)

const (
	AdapterReplicateSegmentation     = "replicate_segmentation"
	AdapterReplicateSAM3             = "replicate_sam3"
	AdapterReplicateDeepseekMarkdown = "replicate_deepseek_markdown"
	AdapterReplicateDotsConfidence   = "replicate_dots_confidence"
	AdapterReplicateCLIP             = "replicate_clip"
	AdapterGoogleEmbedding           = "google_embedding"
)

const (
	providerReplicate = providers.Replicate
	providerGoogle    = providers.Google
)

// job is what a model row must say to do one kind of work: its type, the config
// key that names the adapter, and the provider that each adapter belongs to.
type job struct {
	modelType string
	configKey string
	providers map[string]string
	// beforeMigration names the adapter of a row that has no configKey yet, or
	// returns "". Migration model-inference-adapters writes the key, but the MCP service can start
	// before the API's deploy has run it. Remove this one release later.
	beforeMigration func(model *dbmodels.Model, config map[string]any) string
}

var segmentationJob = job{
	modelType: "segmentation",
	configKey: "segmentation_adapter",
	providers: map[string]string{
		AdapterReplicateSegmentation: providerReplicate,
		AdapterReplicateSAM3:         providerReplicate,
	},
	beforeMigration: func(model *dbmodels.Model, _ map[string]any) string {
		if model.Provider == providerReplicate {
			return AdapterReplicateSegmentation
		}
		return ""
	},
}

var textReaderJob = job{
	modelType: "ocr",
	configKey: "text_reader_adapter",
	providers: map[string]string{
		AdapterReplicateDeepseekMarkdown: providerReplicate,
		AdapterReplicateDotsConfidence:   providerReplicate,
	},
	beforeMigration: func(_ *dbmodels.Model, config map[string]any) string {
		name, _ := config["ocr_adapter"].(string)
		switch strings.ToLower(strings.TrimSpace(name)) {
		case "deepseek_markdown":
			return AdapterReplicateDeepseekMarkdown
		case "dots_confidence":
			return AdapterReplicateDotsConfidence
		}
		return ""
	},
}

var embeddingJob = job{
	modelType: "embedding",
	configKey: "embedding_adapter",
	providers: map[string]string{
		AdapterReplicateCLIP:   providerReplicate,
		AdapterGoogleEmbedding: providerGoogle,
	},
	beforeMigration: func(model *dbmodels.Model, _ map[string]any) string {
		if model.Provider == providerReplicate && model.Name == "openai/clip" {
			return AdapterReplicateCLIP
		}
		return ""
	},
}

// adapter returns the adapter that the model row names, after checking that the
// row is for this job and that the adapter belongs to the row's provider. There
// is no fallback to another adapter.
func (j job) adapter(model *dbmodels.Model) (string, error) {
	if model.Type == nil || !strings.EqualFold(strings.TrimSpace(*model.Type), j.modelType) {
		return "", fmt.Errorf("model %s is not of type %s", modelLabel(model), j.modelType)
	}
	config := map[string]any{}
	if err := decodeConfig(model, &config); err != nil {
		return "", err
	}

	value, ok := config[j.configKey]
	if !ok {
		if value = j.beforeMigration(model, config); value == "" {
			return "", fmt.Errorf("the config of model %s has no %s", modelLabel(model), j.configKey)
		}
	}
	name, ok := value.(string)
	if !ok || strings.TrimSpace(name) == "" {
		return "", fmt.Errorf("the config of model %s must have a non-empty string as %s", modelLabel(model), j.configKey)
	}
	name = strings.TrimSpace(name)

	provider, known := j.providers[name]
	if !known {
		return "", j.unknownAdapter(model, name)
	}
	if model.Provider != provider {
		return "", fmt.Errorf("model %s names the %s %q, which requires provider %s", modelLabel(model), j.configKey, name, provider)
	}
	return name, nil
}

func (j job) unknownAdapter(model *dbmodels.Model, name string) error {
	return fmt.Errorf("model %s names an unknown %s %q", modelLabel(model), j.configKey, name)
}

func decodeConfig(model *dbmodels.Model, into any) error {
	raw := strings.TrimSpace(model.Config)
	if raw == "" {
		raw = "{}"
	}
	if err := json.Unmarshal([]byte(raw), into); err != nil {
		return fmt.Errorf("the config of model %s is not valid: %w", modelLabel(model), err)
	}
	return nil
}

func modelLabel(model *dbmodels.Model) string {
	return fmt.Sprintf("%s/%s version=%q", model.Provider, model.Name, model.Version)
}
