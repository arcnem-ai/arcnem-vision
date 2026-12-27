package inference

import (
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

func testModel(provider, name, modelType, config string) *dbmodels.Model {
	return &dbmodels.Model{Provider: provider, Name: name, Version: "v1", Type: &modelType, Config: config}
}

func TestAdapterIsChosenByTheModelRow(t *testing.T) {
	t.Setenv("REPLICATE_API_TOKEN", "test-token")
	t.Setenv("GEMINI_API_KEY", "test-key")

	for label, test := range map[string]struct {
		job    job
		model  *dbmodels.Model
		want   string
		reason []string
	}{
		"segmentation":                       {segmentationJob, testModel("REPLICATE", "a/b", "segmentation", `{"segmentation_adapter":"replicate_segmentation"}`), AdapterReplicateSegmentation, nil},
		"sam 3":                              {segmentationJob, testModel("REPLICATE", "a/b", "segmentation", `{"segmentation_adapter":"replicate_sam3"}`), AdapterReplicateSAM3, nil},
		"markdown":                           {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"text_reader_adapter":"replicate_deepseek_markdown"}`), AdapterReplicateDeepseekMarkdown, nil},
		"confidence":                         {textReaderJob, testModel("REPLICATE", "a/b", " OCR ", `{"text_reader_adapter":"replicate_dots_confidence"}`), AdapterReplicateDotsConfidence, nil},
		"gemini":                             {embeddingJob, googleTestModel(`{"embedding_adapter":"google_embedding"}`), AdapterGoogleEmbedding, nil},
		"gemini on Replicate":                {embeddingJob, testModel("REPLICATE", "gemini-embedding-2", "embedding", `{"embedding_adapter":"google_embedding"}`), "", []string{"requires provider GOOGLE"}},
		"clip":                               {embeddingJob, testModel("REPLICATE", "openai/clip", "embedding", `{"embedding_adapter":"replicate_clip"}`), AdapterReplicateCLIP, nil},
		"the new name wins over the old one": {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"ocr_adapter":"deepseek_markdown","text_reader_adapter":"replicate_dots_confidence"}`), AdapterReplicateDotsConfidence, nil},

		"today's segmentation row": {segmentationJob, testModel("REPLICATE", "a/b", "segmentation", `{"result_path":"$"}`), AdapterReplicateSegmentation, nil},
		"today's markdown row":     {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"ocr_adapter":"deepseek_markdown"}`), AdapterReplicateDeepseekMarkdown, nil},
		"today's confidence row":   {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"ocr_adapter":"dots_confidence"}`), AdapterReplicateDotsConfidence, nil},
		"today's clip row":         {embeddingJob, testModel("REPLICATE", "openai/clip", "embedding", `{}`), AdapterReplicateCLIP, nil},

		"unknown segmentation":  {segmentationJob, testModel("REPLICATE", "a/b", "segmentation", `{"segmentation_adapter":"magic"}`), "", []string{"REPLICATE/a/b", "unknown segmentation_adapter", `"magic"`}},
		"unknown reader":        {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"text_reader_adapter":"deepseek_markdown"}`), "", []string{"unknown text_reader_adapter", `"deepseek_markdown"`}},
		"unknown embedder":      {embeddingJob, testModel("REPLICATE", "openai/clip", "embedding", `{"embedding_adapter":"magic"}`), "", []string{"unknown embedding_adapter", `"magic"`}},
		"adapter of a job":      {embeddingJob, testModel("REPLICATE", "openai/clip", "embedding", `{"embedding_adapter":"replicate_segmentation"}`), "", []string{"unknown embedding_adapter"}},
		"wrong provider":        {segmentationJob, testModel("ACME", "a/b", "segmentation", `{"segmentation_adapter":"replicate_segmentation"}`), "", []string{"ACME/a/b", "requires provider REPLICATE"}},
		"wrong reader provider": {textReaderJob, testModel("MISTRAL", "a/b", "ocr", `{"ocr_adapter":"deepseek_markdown"}`), "", []string{"requires provider REPLICATE"}},
		"wrong clip provider":   {embeddingJob, testModel("OPENAI", "openai/clip", "embedding", `{"embedding_adapter":"replicate_clip"}`), "", []string{"requires provider REPLICATE"}},
		"no segmentation name":  {segmentationJob, testModel("ACME", "a/b", "segmentation", `{}`), "", []string{"has no segmentation_adapter"}},
		"no reader name":        {textReaderJob, testModel("REPLICATE", "a/b", "ocr", ``), "", []string{"has no text_reader_adapter"}},
		"no embedder name":      {embeddingJob, testModel("OPENAI", "text-embedding-3-large", "embedding", `{}`), "", []string{"has no embedding_adapter"}},
		"not a string":          {segmentationJob, testModel("REPLICATE", "a/b", "segmentation", `{"segmentation_adapter":3}`), "", []string{"non-empty string"}},
		"empty":                 {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{"text_reader_adapter":" "}`), "", []string{"non-empty string"}},
		"null":                  {embeddingJob, testModel("REPLICATE", "openai/clip", "embedding", `{"embedding_adapter":null}`), "", []string{"non-empty string"}},
		"not JSON":              {textReaderJob, testModel("REPLICATE", "a/b", "ocr", `{`), "", []string{"not valid"}},
		"wrong type":            {textReaderJob, testModel("REPLICATE", "a/b", "segmentation", `{"text_reader_adapter":"replicate_dots_confidence"}`), "", []string{"not of type ocr"}},
		"no type":               {embeddingJob, &dbmodels.Model{Provider: "REPLICATE", Name: "openai/clip"}, "", []string{"not of type embedding"}},
	} {
		t.Run(label, func(t *testing.T) {
			got, err := test.job.adapter(test.model)
			if got != test.want || (err == nil) != (test.want != "") {
				t.Fatalf("got adapter %q and error %v, want adapter %q", got, err, test.want)
			}
			for _, reason := range test.reason {
				if !strings.Contains(err.Error(), reason) {
					t.Errorf("error %q does not mention %q", err, reason)
				}
			}

			// The constructor agrees, so every listed adapter can be built.
			switch test.job.configKey {
			case segmentationJob.configKey:
				_, err = NewSegmenter(test.model)
			case textReaderJob.configKey:
				_, err = NewTextReader(test.model)
			case embeddingJob.configKey:
				_, err = NewEmbedder(test.model)
			}
			if (err == nil) != (test.want != "") {
				t.Errorf("constructor returned error %v, want adapter %q", err, test.want)
			}
		})
	}
}
