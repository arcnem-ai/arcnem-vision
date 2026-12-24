package tools

import (
	"context"
	"strings"
	"testing"
)

func TestSemanticSearchWithoutOpenAIKeySaysWhatNeedsIt(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "")

	_, err := buildSemanticQueryEmbedding(context.Background(), "overdue invoices")
	if err == nil {
		t.Fatal("expected missing OPENAI_API_KEY to return an error")
	}
	for _, want := range []string{"OPENAI_API_KEY", "embeddings", "DOCUMENT_SEARCH_MODE=lexical"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q does not mention %q", err, want)
		}
	}
}
