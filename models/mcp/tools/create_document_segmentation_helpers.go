package tools

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// segmentationToolResult is the text that a model reads. It has no signed link;
// a workflow's tool node takes that from the structured output.
func segmentationToolResult(out CreateDocumentSegmentationOutput) *mcp.CallToolResult {
	out.SegmentedTempURL = ""
	outJSON, _ := json.Marshal(out)
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: string(outJSON)}},
	}
}

func cloneMap(input map[string]any) map[string]any {
	if len(input) == 0 {
		return map[string]any{}
	}
	cloned := make(map[string]any, len(input))
	for key, value := range input {
		cloned[key] = value
	}
	return cloned
}

func normalizeDerivedImageContentType(contentType string, data []byte) string {
	normalized := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	if strings.HasPrefix(normalized, "image/") {
		return normalized
	}

	detected := strings.ToLower(strings.TrimSpace(strings.Split(http.DetectContentType(data), ";")[0]))
	if strings.HasPrefix(detected, "image/") {
		return detected
	}

	return "image/png"
}

func buildSegmentedObjectKey(
	sourceDocumentID string,
	provider string,
	modelName string,
	version string,
	contentType string,
) string {
	extension := ".png"
	switch strings.ToLower(strings.TrimSpace(contentType)) {
	case "image/jpeg":
		extension = ".jpg"
	case "image/webp":
		extension = ".webp"
	case "image/gif":
		extension = ".gif"
	case "image/png":
		extension = ".png"
	}

	modelSlug := sanitizeObjectKeySegment(provider + "-" + modelName)
	versionSlug := sanitizeObjectKeySegment(strings.TrimSpace(version))
	if versionSlug == "" {
		versionSlug = "unversioned"
	}

	return fmt.Sprintf(
		"derived/segmentations/%s/%s-%s-%d%s",
		sourceDocumentID,
		modelSlug,
		versionSlug,
		time.Now().UnixNano(),
		extension,
	)
}

func sanitizeObjectKeySegment(value string) string {
	replacer := strings.NewReplacer(
		"/", "-",
		"\\", "-",
		":", "-",
		" ", "-",
		".", "-",
		"_", "-",
	)
	sanitized := replacer.Replace(strings.ToLower(strings.TrimSpace(value)))
	sanitized = strings.Trim(sanitized, "-")
	if sanitized == "" {
		return "value"
	}
	return sanitized
}
