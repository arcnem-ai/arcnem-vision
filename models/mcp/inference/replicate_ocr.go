package inference

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

type replicateTextReader struct {
	model   *replicateModel
	adapter string
}

func newReplicateTextReader(model *dbmodels.Model, adapter string) (TextReader, error) {
	runner, err := newReplicateModel(model, replicateDefaultTimeout)
	if err != nil {
		return nil, err
	}
	return &replicateTextReader{model: runner, adapter: adapter}, nil
}

func (r *replicateTextReader) ReadText(ctx context.Context, image Image, params map[string]any) (*TextReading, CallInfo, error) {
	output, input, info, err := r.model.runOnImage(ctx, image, params)
	if err != nil {
		return nil, info, err
	}
	reading, err := normalizeOCROutput(output, r.adapter)
	if err != nil {
		return nil, info, InvalidAnswer(err)
	}
	switch r.adapter {
	case AdapterReplicateDeepseekMarkdown:
		reading.Findings = deepseekFindings(output)
	case AdapterReplicateDotsConfidence:
		reading.Findings = dotsFindings(output, image)
	}
	reading.Input = input
	return reading, info, nil
}

func normalizeOCROutput(output any, adapter string) (*TextReading, error) {
	text := strings.TrimSpace(extractOCRText(output))
	if text == "" {
		return nil, fmt.Errorf("adapter %s found no text in the model's output", adapter)
	}
	reading := &TextReading{Text: text, Raw: output}
	if adapter == AdapterReplicateDotsConfidence {
		reading.AvgConfidence = averageOCRConfidence(output)
	}
	return reading, nil
}

func extractOCRText(raw any) string {
	switch value := raw.(type) {
	case string:
		return cleanOCRText(value)
	case []byte:
		return cleanOCRText(string(value))
	case []any:
		parts := make([]string, 0, len(value))
		for _, item := range value {
			text := extractOCRText(item)
			if text == "" {
				continue
			}
			parts = append(parts, text)
		}
		return cleanOCRText(strings.Join(parts, "\n\n"))
	case map[string]any:
		for _, key := range []string{
			"markdown",
			"text",
			"full_text",
			"plain_text",
			"content",
			"transcription",
			"output_text",
			"result",
			"response",
			"pages",
			"predictions",
			"data",
		} {
			if next, ok := value[key]; ok {
				text := extractOCRText(next)
				if text != "" {
					return text
				}
			}
		}

		parts := make([]string, 0, len(value))
		for key, next := range value {
			if strings.EqualFold(strings.TrimSpace(key), "confidence") {
				continue
			}
			text := extractOCRText(next)
			if text == "" {
				continue
			}
			parts = append(parts, text)
		}
		return cleanOCRText(strings.Join(parts, "\n\n"))
	default:
		return ""
	}
}

func cleanOCRText(value string) string {
	lines := strings.Split(strings.ReplaceAll(value, "\r\n", "\n"), "\n")
	cleaned := make([]string, 0, len(lines))
	lastBlank := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			if lastBlank {
				continue
			}
			lastBlank = true
			cleaned = append(cleaned, "")
			continue
		}
		lastBlank = false
		cleaned = append(cleaned, trimmed)
	}
	return strings.TrimSpace(strings.Join(cleaned, "\n"))
}

func averageOCRConfidence(raw any) *int {
	values := make([]float64, 0, 8)
	collectOCRConfidence(raw, &values)
	if len(values) == 0 {
		return nil
	}

	sum := 0.0
	for _, value := range values {
		sum += value
	}
	average := sum / float64(len(values))
	rounded := int(math.Round(average))
	if rounded < 0 {
		rounded = 0
	}
	if rounded > 100 {
		rounded = 100
	}
	return &rounded
}

func collectOCRConfidence(raw any, out *[]float64) {
	switch value := raw.(type) {
	case map[string]any:
		for key, next := range value {
			normalizedKey := strings.ToLower(strings.TrimSpace(key))
			switch normalizedKey {
			case "confidence", "avg_confidence", "average_confidence", "mean_confidence":
				if confidence, ok := normalizeConfidenceNumber(next); ok {
					*out = append(*out, confidence)
					continue
				}
			}
			collectOCRConfidence(next, out)
		}
	case []any:
		for _, next := range value {
			collectOCRConfidence(next, out)
		}
	}
}

func normalizeConfidenceNumber(value any) (float64, bool) {
	var raw float64
	switch typed := value.(type) {
	case float64:
		raw = typed
	case float32:
		raw = float64(typed)
	case int:
		raw = float64(typed)
	case int32:
		raw = float64(typed)
	case int64:
		raw = float64(typed)
	case json.Number:
		parsed, err := typed.Float64()
		if err != nil {
			return 0, false
		}
		raw = parsed
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		if err != nil {
			return 0, false
		}
		raw = parsed
	default:
		return 0, false
	}

	if raw >= 0 && raw <= 1 {
		raw *= 100
	}
	if raw < 0 || raw > 100 {
		return 0, false
	}
	return raw, true
}
