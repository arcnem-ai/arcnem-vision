package clients

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/tmc/langchaingo/llms"
)

const signedTestLink = "https://storage.example.com/bucket/a.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=id&X-Amz-Signature=secret"

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

type recordingModel struct{ sent []llms.MessageContent }

func (m *recordingModel) GenerateContent(_ context.Context, messages []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
	m.sent = messages
	return &llms.ContentResponse{Choices: []*llms.ContentChoice{{Content: "ok"}}}, nil
}

func (m *recordingModel) Call(context.Context, string, ...llms.CallOption) (string, error) {
	return "", nil
}

type recordingDecider struct{ sent DecisionRequest }

func (d *recordingDecider) Decide(_ context.Context, request DecisionRequest) (*DecisionResult, error) {
	d.sent = request
	return &DecisionResult{}, nil
}

func TestNoStorageLinkReachesAModel(t *testing.T) {
	messages := []llms.MessageContent{
		llms.TextParts(llms.ChatMessageTypeHuman, "Look at "+signedTestLink),
		{Role: llms.ChatMessageTypeTool, Parts: []llms.ContentPart{llms.ToolCallResponse{
			ToolCallID: "c", Name: "create_document_segmentation",
			Content: mustJSON(t, map[string]any{"segmented_document_id": "doc-2", "segmented_temp_url": signedTestLink}),
		}}},
	}
	before := mustJSON(t, messages)
	model := &recordingModel{}
	if _, err := WithProviderRetry(model, "n", "OPENROUTER", "m").GenerateContent(context.Background(), messages); err != nil {
		t.Fatal(err)
	}
	sent := mustJSON(t, model.sent)
	if strings.Contains(sent, "storage.example.com") || !strings.Contains(sent, "doc-2") {
		t.Fatalf("the model was sent %s", sent)
	}
	if mustJSON(t, messages) != before {
		t.Fatal("the workflow's own messages changed")
	}

	decider := &recordingDecider{}
	request := DecisionRequest{
		Text: signedTestLink,
		JSON: json.RawMessage(mustJSON(t, map[string]any{"id": "doc-1", "temp_url": signedTestLink})),
	}
	if _, err := WithDeciderRetry(decider, "n", "OPENAI", "m").Decide(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	if decider.sent.Text != s3.RemovedLink || string(decider.sent.JSON) != mustJSON(t, map[string]any{"id": "doc-1", "temp_url": s3.RemovedLink}) {
		t.Fatalf("the decision model was sent %s", mustJSON(t, decider.sent))
	}
}
