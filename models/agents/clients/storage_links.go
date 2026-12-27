package clients

import (
	"github.com/arcnem-ai/arcnem-vision/models/shared/s3"
	"github.com/tmc/langchaingo/llms"
)

// withoutStorageLinks returns the messages as a model may read them. The
// caller's messages, which can be workflow state, do not change.
func withoutStorageLinks(messages []llms.MessageContent) []llms.MessageContent {
	cleaned := make([]llms.MessageContent, len(messages))
	for i, message := range messages {
		parts := make([]llms.ContentPart, len(message.Parts))
		for j, part := range message.Parts {
			switch value := part.(type) {
			case llms.TextContent:
				value.Text = s3.RemoveLinks(value.Text)
				part = value
			case llms.ToolCallResponse:
				value.Content = s3.RemoveLinks(value.Content)
				part = value
			}
			parts[j] = part
		}
		message.Parts = parts
		cleaned[i] = message
	}
	return cleaned
}
