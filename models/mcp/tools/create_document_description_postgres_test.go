package tools

import (
	"context"
	"fmt"
	"testing"
	"time"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

func TestADescriptionEventNamesTheDocumentItWasCutFrom(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 3, testOrgID, testProjectID)
	mustExec(t, db, fmt.Sprintf(`INSERT INTO document_segmentations (source_document_id, segmented_document_id, model_id, result, created_at) VALUES
		('%[1]s', '%[2]s', '%[4]s', '{}', '2026-01-01'), ('%[3]s', '%[2]s', '%[4]s', '{}', '2026-01-02')`,
		testDocumentID(2), testDocumentID(1), testDocumentID(3), testChatModel))
	fakeOpenAI(t, nil)

	for document, want := range map[string]string{testDocumentID(1): testDocumentID(3), testDocumentID(2): ""} {
		input := testDescriptionInput("a text")
		got := "no event"
		_, err := createDocumentDescription(context.Background(), db, dbmodels.Document{ID: document}, input,
			func(_ context.Context, _ dbmodels.Document, source *string) {
				got = ""
				if source != nil {
					got = *source
				}
			})
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("the event of %s names the source %q, want %q", document, got, want)
		}
	}
}

// The vector of the old text is not committed yet when the rewrite starts.
func TestARewriteRemovesAVectorThatItWaitedFor(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	t.Setenv("DOCUMENT_SEARCH_MODE", "lexical")
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	connection.SetMaxOpenConns(3)

	saving := db.Begin()
	defer saving.Rollback()
	if err := saveDescriptionEmbeddings(context.Background(), saving, testOpenAI,
		[]missingDescriptionEmbeddingRow{{DocumentDescriptionID: testDescriptionID(1), Text: "photo of crate number1"}},
		[]string{formatEmbeddingVector(append(make([]float64, openAITextEmbeddingDim-1), 1))}); err != nil {
		t.Fatal(err)
	}
	rewritten := make(chan error, 1)
	go func() {
		_, err := saveDocumentDescription(context.Background(), db, testDocumentID(1), testDescriptionInput("new text"))
		rewritten <- err
	}()
	deadline := time.Now().Add(10 * time.Second)
	for waiting := 0; waiting == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the rewrite did not wait for the vector")
		}
		db.Raw("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'").Scan(&waiting)
	}
	if err := saving.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := <-rewritten; err != nil {
		t.Fatal(err)
	}
	if storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(1), testOpenAI) != "" {
		t.Fatal("the rewritten description kept the vector of its old text")
	}
}

func TestSearchAndDescriptionAddTheTextModelWhenItIsMissing(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	fakeOpenAI(t, nil)
	for name, work := range map[string]func() error{
		"search": func() error {
			_, err := searchDocumentsInScope(context.Background(), db, SearchDocumentsInScopeInput{Query: "crate", Scope: ChatDocumentScope{OrganizationID: testOrgID}})
			return err
		},
		"description": func() error {
			_, err := createDocumentDescription(context.Background(), db, testDocument, testDescriptionInput("a text"), func(context.Context, dbmodels.Document, *string) {})
			return err
		},
	} {
		mustExec(t, db, "DELETE FROM document_description_embeddings; DELETE FROM models WHERE name = 'text-embedding-3-large'")
		if err := work(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var vectors int64
		db.Table("document_description_embeddings").Count(&vectors)
		if vectors != 1 {
			t.Errorf("%s stored %d vectors, want 1", name, vectors)
		}
	}
}
