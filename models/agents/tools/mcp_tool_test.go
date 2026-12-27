package tools

import (
	"context"
	"reflect"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/smallnest/langgraphgo/prebuilt"
	"github.com/tmc/langchaingo/llms"
)

// toolRecorder keeps the tools that an agent offers to its model.
type toolRecorder struct{ offered []llms.Tool }

func (m *toolRecorder) GenerateContent(_ context.Context, _ []llms.MessageContent, options ...llms.CallOption) (*llms.ContentResponse, error) {
	var opts llms.CallOptions
	for _, option := range options {
		option(&opts)
	}
	m.offered = opts.Tools
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{{Content: "done"}}}, nil
}

func (m *toolRecorder) Call(context.Context, string, ...llms.CallOption) (string, error) {
	return "", nil
}

func TestWorkerModelSeesTheStoredToolSchema(t *testing.T) {
	tools, err := DBToolsToLangGraphTools([]*dbmodels.Tool{{
		Name:        "find_similar_documents",
		InputSchema: `{"type":"object","properties":{"document_id":{"type":"string"}},"required":["document_id"]}`,
	}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	model := &toolRecorder{}
	agent, err := prebuilt.CreateAgentMap(model, tools, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := agent.Invoke(t.Context(), map[string]any{
		"messages": []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "Find similar documents.")},
	}); err != nil {
		t.Fatal(err)
	}

	want := map[string]any{
		"type":       "object",
		"properties": map[string]any{"document_id": map[string]any{"type": "string"}},
		"required":   []any{"document_id"},
	}
	if len(model.offered) != 1 || !reflect.DeepEqual(model.offered[0].Function.Parameters, want) {
		t.Fatalf("model was offered %#v, want the stored schema", model.offered[0].Function.Parameters)
	}
}
