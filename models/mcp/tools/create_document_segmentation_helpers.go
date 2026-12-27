package tools

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/mcp/inference"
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

func marshalJSON(value any) (string, error) {
	body, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(body), nil
}

// findingsColumn is null when the places are not known. Findings never stop a
// result from being saved, so an error is only logged.
func findingsColumn(findings []inference.Finding, image inference.Image) *string {
	if findings == nil || image.Turned {
		return nil
	}
	encoded, err := marshalJSON(findings)
	if err != nil {
		log.Printf("findings not stored image=%s err=%v", image.Name, err)
		return nil
	}
	return &encoded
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
