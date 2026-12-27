package tools

import (
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSegmentationTextHasNoSignedLink(t *testing.T) {
	out := CreateDocumentSegmentationOutput{
		SegmentationID:      "seg-1",
		SegmentedDocumentID: "doc-2",
		SegmentedTempURL:    "https://storage.example.com/a.png?X-Amz-Signature=secret",
	}
	text := segmentationToolResult(out).Content[0].(*mcp.TextContent).Text
	if strings.Contains(text, "https://") || strings.Contains(text, "segmented_temp_url") || !strings.Contains(text, "doc-2") {
		t.Fatalf("unexpected text %s", text)
	}
	if out.SegmentedTempURL == "" {
		t.Fatal("the structured output needs the link for later steps")
	}
}
