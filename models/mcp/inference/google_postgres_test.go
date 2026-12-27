package inference_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

// A document and its description keep one vector of each model, and a vector of
// the wrong length is recorded as a failed call and not stored.
func TestEmbeddingsOfTwoModelsPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	w.exec("INSERT INTO models (provider, name, version, type, embedding_dim, config) VALUES ('REPLICATE', 'openai/clip', '', 'embedding', 768, ?::jsonb)", storedModels["clip"].config)
	w.exec(`INSERT INTO models (provider, name, version, type, embedding_dim, config) VALUES ('GOOGLE', 'gemini-embedding-2', '', 'embedding', 768,
		'{"embedding_adapter":"google_embedding","price":[{"usd":0.5,"per":"image_token"},{"usd":0.25,"per":"text_token"}]}')`)
	// A write gives its row back, so no tool reads that row again.
	reads := map[string]int{}
	queries := w.db.Callback().Query()
	if err := queries.Before("gorm:query").Register("test:reads", func(tx *gorm.DB) { reads[tx.Statement.Table]++ }); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = queries.Remove("test:reads") })
	vector := "[" + strings.TrimSuffix(strings.Repeat("0.25,", 768), ",") + "]"

	gemini := map[string]any{"model_provider": "GOOGLE", "model_name": "gemini-embedding-2", "model_version": ""}
	call := func(tool string, model map[string]any) (*mcp.CallToolResult, string) {
		t.Helper()
		arguments := map[string]any{"document_id": testDocumentID}
		if tool == "create_description_embedding" {
			arguments = map[string]any{"document_description_id": testDescriptionID, "text": "a red car"}
		}
		for name, value := range model {
			arguments[name] = value
		}
		result, err := w.session.CallTool(context.Background(), &mcp.CallToolParams{Name: tool, Arguments: arguments})
		if err != nil {
			t.Fatal(err)
		}
		text, _ := json.Marshal(result)
		return result, string(text)
	}

	t.Setenv("GEMINI_API_KEY", "")
	if result, text := call("create_document_embedding", gemini); !result.IsError || !strings.Contains(text, "GEMINI_API_KEY is not set") || len(w.hosts.calls) != 0 {
		t.Fatalf("without a key: %s after %v", text, w.hosts.calls)
	}
	t.Setenv("GEMINI_API_KEY", "google-key")

	for tool, table := range map[string]string{
		"create_document_embedding":    "document_embeddings",
		"create_description_embedding": "document_description_embeddings",
	} {
		for _, length := range []string{"[0.25,0.5]", "[" + strings.TrimSuffix(strings.Repeat("0.25,", 3072), ",") + "]"} {
			w.exec("TRUNCATE model_inference_calls")
			w.hosts.googleVector = length
			if result, text := call(tool, gemini); !result.IsError || !strings.Contains(text, "want 768") {
				t.Fatalf("%s with a wrong length: %.300s", tool, text)
			}
			var failed string
			if err := w.db.Raw("SELECT string_agg(concat_ws(' ', status, error_code), ',') FROM model_inference_calls").Scan(&failed).Error; err != nil || failed != "failed invalid_answer" {
				t.Errorf("%s recorded %q, %v", tool, failed, err)
			}
			if w.count(table) != 0 {
				t.Fatalf("%s stored a vector of the wrong length", tool)
			}
		}

		w.exec("TRUNCATE model_inference_calls")
		w.hosts.googleVector = vector
		// The second call for a model replaces its vector.
		for _, model := range []map[string]any{nil, gemini, gemini, nil} {
			result, text := call(tool, model)
			if result.IsError {
				t.Fatalf("%s failed: %s", tool, text)
			}
			provider := "REPLICATE"
			if model != nil {
				provider = "GOOGLE"
			}
			var id string
			if err := w.db.Raw(`SELECT e.id FROM `+table+` e JOIN models m ON m.id = e.model_id WHERE m.provider = ?`, provider).Scan(&id).Error; err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(text, `"embedding_id":"`+id+`"`) {
				t.Errorf("%s did not name the stored row %s: %s", tool, id, text)
			}
		}
		if reads[table] != 0 {
			t.Errorf("%s read %s %d times", tool, table, reads[table])
		}
		var rows []string
		if err := w.db.Raw(`SELECT concat_ws(' ', m.provider, e.embedding_dim, left(e.embedding, 6)) FROM ` + table + ` e
			JOIN models m ON m.id = e.model_id ORDER BY m.provider`).Scan(&rows).Error; err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(rows, "; "); got != "GOOGLE 768 [0.25,; REPLICATE 768 [0.125" {
			t.Errorf("%s stored %s", tool, got)
		}
		var calls []string
		if err := w.db.Raw(`SELECT concat_ws(' ', c.job, c.status, c.billed_unit, c.billed_quantity, c.cost_usd) FROM model_inference_calls c
			JOIN models m ON m.id = c.model_id AND m.provider = 'GOOGLE'`).Scan(&calls).Error; err != nil {
			t.Fatal(err)
		}
		want := "embedding succeeded image_token 10 5"
		if tool == "create_description_embedding" {
			want = "embedding succeeded text_token 10 2.5"
		}
		if len(calls) != 2 || calls[0] != want {
			t.Errorf("%s recorded %q, want %q twice", tool, calls, want)
		}
	}
}
