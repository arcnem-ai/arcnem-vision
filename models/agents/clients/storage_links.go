package clients

import (
	"regexp"
	"strings"

	"github.com/tmc/langchaingo/llms"
)

// removedLink replaces a link that a model must not read.
const removedLink = "[link removed]"

// linkPattern matches a link in plain text and in JSON, where & can be written
// as \u0026 and / as \/. Text can hold JSON inside JSON, so more than one
// backslash is allowed.
var linkPattern = regexp.MustCompile(`(?i)https?:(?:/|\\+/){2}(?:[^\s"'<>\\]|\\+u[0-9a-f]{4}|\\+/)+`)

// removeStorageLinks takes out links that open a document without a login:
// signed storage links, and Replicate's links to its output. Other links, such
// as one that OCR read in a document, stay.
func removeStorageLinks(text string) string {
	return linkPattern.ReplaceAllStringFunc(text, func(link string) string {
		lower := strings.ToLower(link)
		if strings.Contains(lower, "x-amz-") || strings.Contains(lower, "replicate.delivery") {
			return removedLink
		}
		return link
	})
}

// withoutStorageLinks returns the messages as a model may read them. The
// caller's messages, which can be workflow state, do not change.
func withoutStorageLinks(messages []llms.MessageContent) []llms.MessageContent {
	cleaned := make([]llms.MessageContent, len(messages))
	for i, message := range messages {
		parts := make([]llms.ContentPart, len(message.Parts))
		for j, part := range message.Parts {
			switch value := part.(type) {
			case llms.TextContent:
				value.Text = removeStorageLinks(value.Text)
				part = value
			case llms.ToolCallResponse:
				value.Content = removeStorageLinks(value.Content)
				part = value
			}
			parts[j] = part
		}
		message.Parts = parts
		cleaned[i] = message
	}
	return cleaned
}
