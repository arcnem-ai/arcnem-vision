package tools

import (
	"context"
	"os"
	"testing"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
)

// TEST_DATABASE_URL enables the real PostgreSQL check. Temporary tables
// shadow the application tables only in this rollback transaction.
func TestReadDocumentContextStaysInsideTheSelectionPostgres(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	t.Setenv("DATABASE_URL", databaseURL)
	db, err := dbclient.NewPGClient()
	if err != nil {
		t.Fatal(err)
	}
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	defer tx.Rollback()

	const organization = "019f1111-1111-7111-8111-111111111111"
	const project = "019f2222-2222-7222-8222-222222222222"
	const selected = "019f0000-0000-7000-8000-00000000000a"
	const unselected = "019f0000-0000-7000-8000-00000000000b"
	for _, statement := range []string{
		"SET LOCAL statement_timeout = '5s'",
		"CREATE TEMP TABLE projects (id uuid PRIMARY KEY, name text) ON COMMIT DROP",
		"CREATE TEMP TABLE apikeys (id uuid PRIMARY KEY, name text) ON COMMIT DROP",
		"CREATE TEMP TABLE models (id uuid PRIMARY KEY, provider text, name text) ON COMMIT DROP",
		"CREATE TEMP TABLE documents (id uuid PRIMARY KEY, organization_id uuid, project_id uuid, api_key_id uuid, object_key text, file_name text, created_at timestamp DEFAULT now()) ON COMMIT DROP",
		"CREATE TEMP TABLE document_descriptions (document_id uuid, text text, created_at timestamp) ON COMMIT DROP",
		"CREATE TEMP TABLE document_ocr_results (document_id uuid, model_id uuid, text text, created_at timestamp) ON COMMIT DROP",
		"CREATE TEMP TABLE document_segmentations (id uuid, source_document_id uuid, segmented_document_id uuid, model_id uuid, input jsonb, created_at timestamp) ON COMMIT DROP",
	} {
		if err := tx.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Exec("INSERT INTO projects VALUES (?, 'Context Project')", project).Error; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{selected, unselected} {
		if err := tx.Exec("INSERT INTO documents (id, organization_id, project_id, object_key) VALUES (?, ?, ?, 'test.png')", id, organization, project).Error; err != nil {
			t.Fatal(err)
		}
	}

	if err := tx.Exec(`INSERT INTO document_segmentations VALUES (?, ?, NULL, NULL, '{"text_prompt":"forklift"}', now())`, project, selected).Error; err != nil {
		t.Fatal(err)
	}

	read := func(id string) []DocumentContextItem {
		t.Helper()
		items, err := readDocumentContext(context.Background(), tx, ReadDocumentContextInput{
			DocumentIDs: []string{id},
			Scope:       ChatDocumentScope{OrganizationID: organization, DocumentIDs: []string{selected}},
		})
		if err != nil {
			t.Fatal(err)
		}
		return items
	}
	if items := read(selected); len(items) != 1 || items[0].DocumentID != selected {
		t.Fatalf("selected document was not returned: %+v", items)
	}
	if excerpts := read(selected)[0].SegmentationExcerpts; len(excerpts) != 1 || excerpts[0].Prompt != "forklift" {
		t.Errorf("the prompt of the segmentation is missing: %+v", excerpts)
	}
	if items := read(unselected); len(items) != 0 {
		t.Fatalf("read a document outside the selection: %s", items[0].DocumentID)
	}
}
