package inference_test

import (
	"context"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// A tool works only for the organization that the caller signed, whatever
// document its arguments name.
func TestToolsServeOnlyTheSignedOrganizationPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	w.exec("INSERT INTO models (provider, name, version, type, embedding_dim, config) VALUES ('REPLICATE', ?, '', 'embedding', 768, ?::jsonb)", storedModels["clip"].name, storedModels["clip"].migrated)
	w.exec("INSERT INTO models (provider, name, version, type, config) VALUES ('OPENAI', 'writer', '', 'chat', '{}')")
	w.exec("ALTER TABLE document_descriptions ADD COLUMN model_id uuid, ADD COLUMN text text, ADD COLUMN created_at timestamp DEFAULT now(), ADD COLUMN updated_at timestamp DEFAULT now(), ADD UNIQUE (document_id, model_id)")
	w.exec("CREATE TABLE projects (id uuid, name text)")
	w.exec("INSERT INTO projects VALUES (?, 'Project')", testDocumentID)
	w.exec("CREATE TABLE apikeys (id uuid, name text)")

	const otherOrganization = "019f0000-0000-7000-8000-0000000000ff"
	calls := []*mcp.CallToolParams{
		// First, while there is no vector to compare: the test schema has no pgvector.
		{Name: "find_similar_documents", Arguments: map[string]any{"document_id": testDocumentID}},
		{Name: "find_similar_descriptions", Arguments: map[string]any{"document_description_id": testDescriptionID}},
		w.params("create_document_ocr", testDocumentID, ""),
		w.params("create_document_segmentation", testDocumentID, ""),
		{Name: "create_document_embedding", Arguments: map[string]any{"document_id": testDocumentID}},
		{Name: "create_description_embedding", Arguments: map[string]any{"document_description_id": testDescriptionID, "text": "a car"}},
		{Name: "create_document_description", Arguments: map[string]any{"document_id": testDocumentID, "text": "a car", "model_provider": "OPENAI", "model_name": "writer", "model_version": ""}},
	}
	tables := []string{"document_ocr_results", "document_segmentations", "document_embeddings", "document_description_embeddings", "document_descriptions", "model_inference_calls"}
	before := map[string]int{}
	for _, table := range tables {
		before[table] = w.count(table)
	}

	for name, signed := range map[string]string{
		"another organization": testToken.SignOrganization(otherOrganization),
		"no signature":         testDocumentID,
		"another token":        internalauth.Token(strings.Repeat("x", 32)).SignOrganization(testDocumentID),
	} {
		t.Run(name, func(t *testing.T) {
			session := connectToolsAs(t, signed)
			for _, params := range calls {
				if result, err := session.CallTool(context.Background(), params); err == nil && !result.IsError {
					t.Errorf("%s answered", params.Name)
				}
			}
			result, err := session.CallTool(context.Background(), readContext())
			if err == nil && (result.IsError || strings.Contains(contentText(result), testDocumentID)) {
				t.Errorf("read_document_context answered %s", contentText(result))
			}
		})
	}
	if len(w.hosts.calls) != 0 {
		t.Errorf("a model was called: %v", w.hosts.calls)
	}
	for _, table := range tables {
		if got := w.count(table); got != before[table] {
			t.Errorf("%s has %d rows, want %d", table, got, before[table])
		}
	}

	for _, params := range append(calls, readContext()) {
		result, err := w.session.CallTool(context.Background(), params)
		if err != nil || result.IsError {
			t.Errorf("%s for its own organization: %v %s", params.Name, err, contentText(result))
		}
	}
	result, err := w.session.CallTool(context.Background(), readContext())
	if err != nil || !strings.Contains(contentText(result), testDocumentID) {
		t.Errorf("the own document was not read: %v %s", err, contentText(result))
	}
}

func readContext() *mcp.CallToolParams {
	return &mcp.CallToolParams{Name: "read_document_context", Arguments: map[string]any{
		"document_ids": []string{testDocumentID}, "scope": map[string]any{},
	}}
}

func contentText(result *mcp.CallToolResult) string {
	if result == nil || len(result.Content) == 0 {
		return ""
	}
	text, _ := result.Content[0].(*mcp.TextContent)
	return text.Text
}
