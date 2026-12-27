package tools

import (
	"os"
	"testing"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
)

// TEST_DATABASE_URL enables the real PostgreSQL check. A temporary table with the
// index of the migrations shadows the application table in this transaction.
func TestModelLookupKeepsTheJobsOfOneModelApartPostgres(t *testing.T) {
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
	for _, statement := range []string{
		"SET LOCAL statement_timeout = '5s'",
		"CREATE TEMP TABLE models (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text NOT NULL, name text NOT NULL, version text NOT NULL DEFAULT '', type text, embedding_dim int, input_schema jsonb, output_schema jsonb, config jsonb NOT NULL DEFAULT '{}', created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()) ON COMMIT DROP",
		"CREATE UNIQUE INDEX models_provider_name_version_type_unique ON pg_temp.models (provider, name, version, type)",
		"INSERT INTO models (provider, name, type) VALUES ('OPENAI', 'shared', 'decision'), ('OPENAI', 'shared', 'chat')",
	} {
		if err := tx.Exec(statement).Error; err != nil {
			t.Fatal(err)
		}
	}

	for _, modelType := range []string{"chat", "decision"} {
		model, err := findModelByIdentity(tx, "OPENAI", "shared", "", modelType)
		if err != nil {
			t.Fatal(err)
		}
		if model.Type == nil || *model.Type != modelType {
			t.Errorf("found type %v, want %s", model.Type, modelType)
		}
	}

	first, err := ensureOpenAITextEmbeddingModel(tx)
	if err != nil {
		t.Fatal(err)
	}
	second, err := ensureOpenAITextEmbeddingModel(tx)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID != second.ID {
		t.Errorf("the embedding model was added twice: %s and %s", first.ID, second.ID)
	}
}
