package tools

import (
	"context"
	"testing"
)

func TestAHybridSearchMakesFourDatabaseTrips(t *testing.T) {
	db, trips := newCountedSearchDatabase(t)
	addDocuments(t, db, 1, 3, testOrgID, testProjectID)
	addVectors(t, db, "document_description_embeddings", testOpenAI, openAITextEmbeddingDim, 1, 3)
	fakeOpenAI(t, nil)

	made := trips.During(func() {
		matches, err := searchDocumentsInScope(context.Background(), db, SearchDocumentsInScopeInput{
			Query: "crate", Scope: ChatDocumentScope{OrganizationID: testOrgID},
		})
		if err != nil || len(matches) != 3 {
			t.Fatalf("got %d matches, %v, want 3", len(matches), err)
		}
	})
	if made > 4 {
		t.Errorf("a hybrid search made %d database trips, want at most 4", made)
	}
}

func TestSavingADescriptionMakesSevenDatabaseTrips(t *testing.T) {
	db, trips := newCountedSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	fakeOpenAI(t, nil)
	t.Setenv("REDIS_URL", "")
	ctx := context.WithValue(context.Background(), organizationKey{}, testOrgID)

	made := trips.During(func() {
		document, err := findDocument(ctx, db, testDocumentID(1))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := createDocumentDescription(ctx, db, *document, testDescriptionInput("a new text"), publishDashboardDescriptionEvent); err != nil {
			t.Fatal(err)
		}
	})
	if made > 7 {
		t.Errorf("saving a description made %d database trips, want at most 7", made)
	}
	if storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(1), testOpenAI) == "" {
		t.Error("the description has no vector")
	}
}
