package tools

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/arcnem-ai/arcnem-vision/models/shared/pgtrips"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const (
	testUserID     = "019f0001-0000-7000-8000-000000000001"
	testOrgID      = "019f0002-0000-7000-8000-000000000001"
	testOtherOrgID = "019f0002-0000-7000-8000-000000000002"
	testProjectID  = "019f0003-0000-7000-8000-000000000001"
	testOtherProj  = "019f0003-0000-7000-8000-000000000002"
	testKeyID      = "019f0004-0000-7000-8000-000000000001"
	testChatModel  = "019f0005-0000-7000-8000-000000000001"
	testOpenAI     = "019f0005-0000-7000-8000-000000000002"
	testCLIP       = "019f0005-0000-7000-8000-000000000003"
	testGemini     = "019f0005-0000-7000-8000-000000000004"
)

func testDocumentID(n int) string    { return fmt.Sprintf("019f0006-0000-7000-8000-%012d", n) }
func testDescriptionID(n int) string { return fmt.Sprintf("019f0007-0000-7000-8000-%012d", n) }

// newSearchDatabase makes a database of its own on the TEST_DATABASE_URL server
// and applies the repository's migrations, so the checks see the real indexes.
func newSearchDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	db, _ := newCountedSearchDatabase(t)
	return db
}

// newCountedSearchDatabase also returns a counter of the client's round trips.
func newCountedSearchDatabase(t *testing.T) (*gorm.DB, *pgtrips.Counter) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run the PostgreSQL search checks")
	}
	open := func(dsn string) *gorm.DB {
		db, err := dbclient.Open(dsn)
		if err != nil {
			t.Fatal(err)
		}
		db.Logger = logger.Discard
		connection, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		// One connection, so that its index statistics can be flushed.
		connection.SetMaxOpenConns(1)
		t.Cleanup(func() { connection.Close() })
		return db
	}

	address, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	admin := open(dsn)
	name := "mcp_search_test_" + strings.ToLower(rand.Text())
	mustExec(t, admin, "CREATE DATABASE "+name)
	t.Cleanup(func() { admin.Exec("DROP DATABASE IF EXISTS " + name + " WITH (FORCE)") })
	address.Path = "/" + name
	trips := pgtrips.New(t, address.String())
	db := open(trips.URL)

	files, err := filepath.Glob("../../../server/packages/db/src/migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	slices.Sort(files)
	for _, file := range files {
		content, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		mustExec(t, db, string(content))
	}

	mustExec(t, db, fmt.Sprintf(`
		INSERT INTO users (id, name, email) VALUES ('%[1]s', 'Test', 'test@example.test');
		INSERT INTO organizations (id, name, slug) VALUES ('%[2]s', 'Org', 'org'), ('%[3]s', 'Other', 'other');
		INSERT INTO projects (id, name, slug, organization_id) VALUES
			('%[4]s', 'Harbor', 'harbor', '%[2]s'), ('%[5]s', 'Elsewhere', 'elsewhere', '%[3]s');
		INSERT INTO apikeys (id, key, name, user_id, organization_id, project_id, kind) VALUES
			('%[6]s', 'hash', 'Dockside', '%[1]s', '%[2]s', '%[4]s', 'workflow');
		INSERT INTO models (id, provider, name, type, embedding_dim) VALUES
			('%[7]s', 'OPENAI', 'test-chat', 'chat', NULL),
			('%[8]s', 'OPENAI', 'text-embedding-3-large', 'embedding', 1536),
			('%[9]s', 'REPLICATE', 'openai/clip', 'embedding', 768),
			('%[10]s', 'GOOGLE', 'gemini-embedding-2', 'embedding', 768)
		ON CONFLICT (provider, name, version, type) DO UPDATE SET id = EXCLUDED.id;
	`, testUserID, testOrgID, testOtherOrgID, testProjectID, testOtherProj, testKeyID, testChatModel, testOpenAI, testCLIP, testGemini))
	return db, trips
}

func mustExec(t *testing.T, db *gorm.DB, statement string) {
	t.Helper()
	// The migrations hold "?" and "@" characters that gorm would bind.
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := connection.Exec(statement); err != nil {
		t.Fatalf("%v\n%.300s", err, statement)
	}
}

// addDocuments adds described documents numbered from first to last.
func addDocuments(t *testing.T, db *gorm.DB, first int, last int, org string, project string) {
	t.Helper()
	mustExec(t, db, fmt.Sprintf(`
		INSERT INTO documents (id, bucket, object_key, content_type, etag, size_bytes, last_modified_at, visibility, organization_id, project_id, created_at)
		SELECT ('019f0006-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid, 'test', 'uploads/' || n || '.png', 'image/png', n::text, 1, now(), 'org',
			'%[3]s', '%[4]s', timestamp '2026-01-01' + n * interval '1 second'
		FROM generate_series(%[1]d, %[2]d) n;
		INSERT INTO document_descriptions (id, document_id, model_id, text)
		SELECT ('019f0007-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid, ('019f0006-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid,
			'%[5]s', 'photo of crate number' || n
		FROM generate_series(%[1]d, %[2]d) n;
	`, first, last, org, project, testChatModel))
}

// addVectors gives rows first to last repeatable vectors with 12 varying
// dimensions; the rest are zero.
func addVectors(t *testing.T, db *gorm.DB, table string, model string, dim int, first int, last int) {
	t.Helper()
	column, prefix := "document_description_id", "019f0007"
	if table == "document_embeddings" {
		column, prefix = "document_id", "019f0006"
	}
	// Building an HNSW index over loaded rows is much faster than adding the
	// rows one by one, so take the vector indexes away and put them back.
	var indexes []struct{ Indexname, Indexdef string }
	if err := db.Raw("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = ? AND indexdef LIKE '%USING hnsw%'", table).Scan(&indexes).Error; err != nil {
		t.Fatal(err)
	}
	for _, index := range indexes {
		mustExec(t, db, "DROP INDEX "+index.Indexname)
	}
	mustExec(t, db, fmt.Sprintf(`
		SELECT setseed(0.25);
		INSERT INTO %[1]s (%[2]s, model_id, embedding_dim, embedding)
		SELECT ('%[3]s-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid, '%[4]s', %[5]d,
			(array_agg((random() - 0.5)::real) || array_fill(0::real, ARRAY[%[5]d - 12]))::vector
		FROM generate_series(%[6]d, %[7]d) n, generate_series(1, 12) d
		GROUP BY n;
	`, table, column, prefix, model, dim, first, last))
	for _, index := range indexes {
		mustExec(t, db, index.Indexdef)
	}
	mustExec(t, db, "ANALYZE")
}

func indexScans(t *testing.T, db *gorm.DB, index string) int64 {
	t.Helper()
	mustExec(t, db, "SELECT pg_stat_force_next_flush()")
	mustExec(t, db, "SELECT 1")
	var scans int64
	if err := db.Raw("SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = ?", index).Scan(&scans).Error; err != nil {
		t.Fatal(err)
	}
	return scans
}

func storedVector(t *testing.T, db *gorm.DB, table string, column string, id string, model string) string {
	t.Helper()
	var vector string
	if err := db.Raw("SELECT embedding::text FROM "+table+" WHERE "+column+" = ? AND model_id = ?", id, model).Scan(&vector).Error; err != nil {
		t.Fatal(err)
	}
	return vector
}

func exactIDs(t *testing.T, db *gorm.DB, query string, args ...any) []string {
	t.Helper()
	var ids []string
	if err := db.Raw(query, args...).Scan(&ids).Error; err != nil {
		t.Fatal(err)
	}
	return ids
}

func requireOverlap(t *testing.T, got []string, exact []string, atLeast int) {
	t.Helper()
	common := 0
	for _, id := range got {
		if slices.Contains(exact, id) {
			common++
		}
	}
	if common < atLeast {
		t.Fatalf("expected at least %d of the exact results, got %d\ngot   %v\nexact %v", atLeast, common, got, exact)
	}
}

// fakeOpenAI answers embedding requests without a network and counts them.
// status decides per request; nil accepts all.
func fakeOpenAI(t *testing.T, status func(inputs []string) int) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	previous := http.DefaultClient.Transport
	http.DefaultClient.Transport = roundTripper(func(request *http.Request) (*http.Response, error) {
		calls.Add(1)
		var payload openAIEmbeddingsRequest
		if err := json.NewDecoder(request.Body).Decode(&payload); err != nil {
			return nil, err
		}
		if status != nil {
			if code := status(payload.Input); code != http.StatusOK {
				return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error":{"message":"refused"}}`))}, nil
			}
		}
		type item struct {
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		}
		items := make([]item, len(payload.Input))
		for i, input := range payload.Input {
			vector := make([]float64, openAITextEmbeddingDim)
			for position, char := range input {
				vector[(int(char)*31+position)%openAITextEmbeddingDim]++
			}
			items[i] = item{Index: i, Embedding: vector}
		}
		body, err := json.Marshal(map[string]any{"data": items})
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(body))}, nil
	})
	t.Cleanup(func() { http.DefaultClient.Transport = previous })
	t.Setenv("OPENAI_API_KEY", "test")
	t.Setenv("DOCUMENT_SEARCH_MODE", "hybrid")
	return &calls
}

type roundTripper func(*http.Request) (*http.Response, error)

func (fn roundTripper) RoundTrip(request *http.Request) (*http.Response, error) { return fn(request) }

func TestVectorSearchUsesItsIndexes(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	ctx := context.Background()
	const documents = exactSearchMaxDocuments + 100
	addDocuments(t, db, 1, documents, testOrgID, testProjectID)
	// The same vectors in another organization must never be returned.
	addDocuments(t, db, documents+1, documents+500, testOtherOrgID, testOtherProj)
	for _, set := range []struct {
		table, model string
		dim          int
	}{
		{"document_description_embeddings", testOpenAI, 1536},
		{"document_description_embeddings", testCLIP, 768},
		{"document_embeddings", testCLIP, 768},
		// The second model shares the index.
		{"document_embeddings", testGemini, 768},
	} {
		addVectors(t, db, set.table, set.model, set.dim, 1, documents+500)
	}

	t.Run("semantic search", func(t *testing.T) {
		vector := storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(documents+7), testOpenAI)
		before := indexScans(t, db, "document_description_embeddings_embedding_cosine_1536_idx")
		rows, err := runDescriptionSemanticSearch(ctx, db, ChatDocumentScope{OrganizationID: testOrgID}, vector, testOpenAI, 10, searchStartOf(t, db).UseIndex)
		if err != nil {
			t.Fatal(err)
		}
		if after := indexScans(t, db, "document_description_embeddings_embedding_cosine_1536_idx"); after == before {
			t.Error("semantic search did not use the 1536 index")
		}
		got := make([]string, len(rows))
		for i, row := range rows {
			got[i] = row.DocumentID
		}
		requireOverlap(t, got, exactIDs(t, db, `
			SELECT dd.document_id FROM document_description_embeddings e
			JOIN document_descriptions dd ON dd.id = e.document_description_id
			JOIN documents d ON d.id = dd.document_id
			WHERE d.organization_id = ? AND e.model_id = ? ORDER BY e.embedding <=> ?::vector LIMIT 10`, testOrgID, testOpenAI, vector), 9)
	})

	for _, tool := range []struct{ name, table, column, source, exact string }{
		{"similar descriptions", "document_description_embeddings", "document_description_id", testDescriptionID(7), `
			SELECT e.document_description_id FROM document_description_embeddings e
			JOIN document_descriptions dd ON dd.id = e.document_description_id
			JOIN documents d ON d.id = dd.document_id
			WHERE d.organization_id = ? AND e.model_id = ? AND e.document_description_id != ? ORDER BY e.embedding <=> ?::vector LIMIT 10`},
		{"similar documents", "document_embeddings", "document_id", testDocumentID(7), `
			SELECT e.document_id FROM document_embeddings e JOIN documents d ON d.id = e.document_id
			WHERE d.organization_id = ? AND e.model_id = ? AND e.document_id != ? ORDER BY e.embedding <=> ?::vector LIMIT 10`},
	} {
		t.Run(tool.name, func(t *testing.T) {
			index := tool.table + "_embedding_cosine_768_idx"
			vector := storedVector(t, db, tool.table, tool.column, tool.source, testCLIP)
			before := indexScans(t, db, index)
			matches, err := runFindSimilarEmbeddings(ctx, db, embeddingModel(t, db, EmbeddingModelInput{}), tool.table, tool.column, tool.source, 10)
			if err != nil {
				t.Fatal(err)
			}
			if after := indexScans(t, db, index); after == before {
				t.Errorf("%s did not use %s", tool.name, index)
			}
			got := make([]string, len(matches))
			for i, match := range matches {
				got[i] = match.ID
			}
			requireOverlap(t, got, exactIDs(t, db, tool.exact, testOrgID, testCLIP, tool.source, vector), 9)
		})
	}
}

func TestVectorSearchFindsASmallScopeAmongManyDocuments(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1500, testOtherOrgID, testOtherProj)
	addDocuments(t, db, 1501, 1512, testOrgID, testProjectID)
	addVectors(t, db, "document_description_embeddings", testOpenAI, 1536, 1, 1512)
	vector := storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(3), testOpenAI)

	rows, err := runDescriptionSemanticSearch(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID}, vector, testOpenAI, 10, searchStartOf(t, db).UseIndex)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 10 {
		t.Fatalf("expected 10 of the organization's 12 documents, got %d", len(rows))
	}
}

func embeddingModel(t *testing.T, db *gorm.DB, input EmbeddingModelInput) *dbmodels.Model {
	t.Helper()
	model, err := findEmbeddingModel(db, input)
	if err != nil {
		t.Fatal(err)
	}
	return model
}

var geminiInput = EmbeddingModelInput{ModelProvider: "GOOGLE", ModelName: "gemini-embedding-2"}

func TestSimilarityComparesVectorsOfOneModelOnly(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 6, testOrgID, testProjectID)
	// Every description also has a text vector for document search.
	addVectors(t, db, "document_description_embeddings", testOpenAI, 1536, 1, 6)
	for _, source := range []struct {
		table, column string
		id            func(int) string
	}{
		{"document_description_embeddings", "document_description_id", testDescriptionID},
		{"document_embeddings", "document_id", testDocumentID},
	} {
		addVectors(t, db, source.table, testCLIP, 768, 1, 3)
		addVectors(t, db, source.table, testGemini, 768, 1, 2)
		addVectors(t, db, source.table, testGemini, 768, 4, 5)
		for name, tc := range map[string]struct {
			model EmbeddingModelInput
			from  int
			want  []int
		}{
			"CLIP without a model":             {EmbeddingModelInput{}, 1, []int{2, 3}},
			"CLIP by name":                     {EmbeddingModelInput{ModelProvider: "REPLICATE", ModelName: "openai/clip"}, 1, []int{2, 3}},
			"Gemini":                           {geminiInput, 1, []int{2, 4, 5}},
			"no CLIP vector to compare with":   {EmbeddingModelInput{}, 4, nil},
			"no Gemini vector to compare with": {geminiInput, 3, nil},
		} {
			t.Run(source.table+" "+name, func(t *testing.T) {
				matches, err := runFindSimilarEmbeddings(context.Background(), db, embeddingModel(t, db, tc.model), source.table, source.column, source.id(tc.from), 10)
				if err != nil {
					t.Fatal(err)
				}
				var got, want []string
				for _, match := range matches {
					got = append(got, match.ID)
				}
				for _, n := range tc.want {
					want = append(want, source.id(n))
				}
				slices.Sort(got)
				if !slices.Equal(got, want) {
					t.Fatalf("got %v, want each of %v once", got, want)
				}
			})
		}
	}
}

func TestEmbeddingModelIsNamedInFull(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	mustExec(t, db, "INSERT INTO models (provider, name, type) VALUES ('GOOGLE', 'no-dimension', 'embedding')")
	for want, input := range map[string]EmbeddingModelInput{
		"choose the embedding model together": {ModelName: "gemini-embedding-2"},
		"leave out both":                      {ModelProvider: "GOOGLE"},
		"and model_version":                   {ModelVersion: "2"},
		"failed to find embedding model":      {ModelProvider: "OPENAI", ModelName: "test-chat"},
		"has no embedding_dim":                {ModelProvider: "GOOGLE", ModelName: "no-dimension"},
	} {
		if _, err := findEmbeddingModel(db, input); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+v gives %v, want %q", input, err, want)
		}
	}
}

func TestSearchDoesNotEmbedEverythingFirst(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1000, testOrgID, testProjectID)
	calls := fakeOpenAI(t, nil)
	input := SearchDocumentsInScopeInput{Query: "crate", Scope: ChatDocumentScope{OrganizationID: testOrgID}}

	matches, err := searchDocumentsInScope(context.Background(), db, input)
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) == 0 {
		t.Error("expected matches")
	}
	// One request for the query and one for a batch of descriptions.
	if got := calls.Load(); got > 2 {
		t.Errorf("one search made %d embedding requests for 1,000 descriptions", got)
	}
	var stored int64
	db.Table("document_description_embeddings").Count(&stored)
	if stored == 0 || stored > openAIEmbeddingBatchSize {
		t.Errorf("expected one saved batch, got %d vectors", stored)
	}
}

func TestSearchAnswersWhenDescriptionsCannotBeEmbedded(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 3, testOrgID, testProjectID)
	fakeOpenAI(t, func(inputs []string) int {
		if strings.HasPrefix(inputs[0], "photo") {
			return http.StatusTooManyRequests
		}
		return http.StatusOK
	})

	matches, err := searchDocumentsInScope(context.Background(), db, SearchDocumentsInScopeInput{
		Query: "crate", Scope: ChatDocumentScope{OrganizationID: testOrgID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 3 {
		t.Fatalf("expected the 3 text matches, got %d", len(matches))
	}
}

func TestSearchFallsBackToTextMatches(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 3, testOrgID, testProjectID)
	search := func(ctx context.Context, query string) ([]DocumentSearchMatch, error) {
		return searchDocumentsInScope(ctx, db, SearchDocumentsInScopeInput{
			Query: query, Scope: ChatDocumentScope{OrganizationID: testOrgID},
		})
	}
	wantTextMatches := func(t *testing.T) {
		t.Helper()
		matches, err := search(context.Background(), "crate")
		if err != nil {
			t.Fatal(err)
		}
		if len(matches) != 3 {
			t.Fatalf("expected the 3 text matches, got %d", len(matches))
		}
	}

	t.Run("the embedding call fails", func(t *testing.T) {
		calls := fakeOpenAI(t, func([]string) int { return http.StatusServiceUnavailable })
		wantTextMatches(t)
		if calls.Load() != 1 {
			t.Fatalf("expected no other call after the failed one, got %d calls", calls.Load())
		}
	})
	t.Run("the embedding call hangs", func(t *testing.T) {
		fakeOpenAI(t, nil)
		http.DefaultClient.Transport = roundTripper(func(request *http.Request) (*http.Response, error) {
			// Stands in for the wait, so that the test does not take that long.
			if deadline, ok := request.Context().Deadline(); !ok || time.Until(deadline) > 15*time.Second {
				t.Errorf("a person waits for this call, but it may take until %v", deadline)
			}
			return nil, context.DeadlineExceeded
		})
		wantTextMatches(t)
	})
	t.Run("nothing to fall back to", func(t *testing.T) {
		fakeOpenAI(t, func([]string) int { return http.StatusServiceUnavailable })
		if matches, err := search(context.Background(), "zeppelin"); err == nil {
			t.Fatalf("a failed search says that nothing exists: %v", matches)
		}
	})
	t.Run("no key", func(t *testing.T) {
		fakeOpenAI(t, nil)
		t.Setenv("OPENAI_API_KEY", "")
		if _, err := search(context.Background(), "crate"); !errors.Is(err, errOpenAIKeyMissing) {
			t.Fatalf("got %v, want the setting that is missing", err)
		}
	})
}

func searchStartOf(t *testing.T, db *gorm.DB) searchStart {
	t.Helper()
	start, err := loadSearchStart(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID})
	if err != nil {
		t.Fatal(err)
	}
	return start
}

func textMatches(t *testing.T, db *gorm.DB, query string) []string {
	t.Helper()
	rows, err := runLexicalQuery(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID}, query, 10, searchStartOf(t, db).UseIndex)
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, len(rows))
	for i, row := range rows {
		ids[i] = row.DocumentID
	}
	return ids
}

func TestTextSearchFollowsEveryChange(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 2, testOrgID, testProjectID)
	addDocuments(t, db, 3, 3, testOtherOrgID, testOtherProj)
	first := testDocumentID(1)
	expect := func(query string, want ...string) {
		t.Helper()
		got := textMatches(t, db, query)
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Fatalf("%q: expected %v, got %v", query, want, got)
		}
	}

	expect("crates", testDocumentID(1), testDocumentID(2))
	expect("zebra")
	mustExec(t, db, fmt.Sprintf(`INSERT INTO document_ocr_results (document_id, model_id, text, result, created_at)
		VALUES ('%s', '%s', 'zebra stamp', '{}', '2026-01-01')`, first, testChatModel))
	// One word from the description, one from OCR, one from the project name.
	expect("crate zebra harbor", first)
	mustExec(t, db, fmt.Sprintf(`INSERT INTO document_ocr_results (document_id, model_id, text, result, created_at)
		VALUES ('%s', '%s', 'walrus', '{}', '2026-01-02')`, first, testChatModel))
	expect("zebra")
	expect("walrus", first)
	mustExec(t, db, "DELETE FROM document_ocr_results WHERE text = 'walrus'")
	expect("zebra", first)
	mustExec(t, db, fmt.Sprintf("UPDATE document_descriptions SET text = 'a violin' WHERE document_id = '%s'", first))
	expect("crate", testDocumentID(2))
	expect("violin", first)
	mustExec(t, db, "UPDATE projects SET name = 'Lighthouse' WHERE name = 'Harbor'")
	expect("harbor")
	expect("violin lighthouse", first)
	expect("dockside")
	mustExec(t, db, fmt.Sprintf("UPDATE documents SET api_key_id = '%s' WHERE id = '%s'", testKeyID, first))
	expect("dockside", first)
	mustExec(t, db, "UPDATE apikeys SET name = 'Quayside' WHERE name = 'Dockside'")
	expect("quayside", first)
	mustExec(t, db, fmt.Sprintf("DELETE FROM documents WHERE id = '%s'", first))
	expect("violin")

	// Text beyond the size of a tsvector must not fail the write.
	mustExec(t, db, fmt.Sprintf(`INSERT INTO document_ocr_results (document_id, model_id, text, result)
		SELECT '%s', '%s', 'opening ' || string_agg('é' || md5(n::text) || '-ß' || n, ' '), '{}' FROM generate_series(1, 60000) n`, testDocumentID(2), testChatModel))
	expect("opening", testDocumentID(2))
}

func TestTextSearchFindsAPictureByItsFileName(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 6, testOrgID, testProjectID)
	addDocuments(t, db, 7, 7, testOtherOrgID, testOtherProj)
	for n, name := range map[int]string{
		1: "IMG_12345.jpg", 2: "shelf-door (2).png", 3: "12月納品書.png", 4: "100%.png", 5: "zebracrossing.png", 7: "IMG_12345.jpg",
	} {
		mustExec(t, db, fmt.Sprintf("UPDATE documents SET file_name = '%s' WHERE id = '%s'", name, testDocumentID(n)))
	}
	mustExec(t, db, fmt.Sprintf("UPDATE document_descriptions SET text = 'a zebra' WHERE document_id = '%s'", testDocumentID(6)))

	for query, want := range map[string][]string{
		"IMG_12345.jpg": {testDocumentID(1)},
		"img_12345":     {testDocumentID(1)},
		"1234":          {testDocumentID(1)},
		"door":          {testDocumentID(2)},
		// One word from the file name, one from the description.
		"shelf crate": {testDocumentID(2)},
		"納品書":         {testDocumentID(3)},
		"0%":          {testDocumentID(4)},
		// A whole word comes before a part of a file name.
		"zebra": {testDocumentID(6), testDocumentID(5)},
	} {
		for _, useIndex := range []bool{false, true} {
			rows, err := runLexicalQuery(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID}, query, 50, useIndex)
			if err != nil {
				t.Fatalf("%q: %v", query, err)
			}
			got := make([]string, len(rows))
			for i, row := range rows {
				got[i] = row.DocumentID
			}
			if !slices.Equal(got, want) {
				t.Errorf("%q with index %t: expected %v, got %v", query, useIndex, want, got)
			}
		}
	}

	rows, err := runLexicalQuery(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID}, "door", 50, false)
	if err != nil {
		t.Fatal(err)
	}
	match := buildDocumentSearchMatches(rows, "door", "")[0]
	if match.Label != "shelf-door (2).png" || match.FileName == nil || *match.FileName != match.Label {
		t.Errorf("expected the file name as label, got %q", match.Label)
	}
}

var testDocument = dbmodels.Document{ID: testDocumentID(1), OrganizationID: testOrgID}

func testDescriptionInput(text string) CreateDocumentDescriptionInput {
	return CreateDocumentDescriptionInput{
		DocumentID: testDocumentID(1), ModelProvider: "OPENAI", ModelName: "test-chat", Text: text,
	}
}

func TestWrittenDescriptionIsEmbedded(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	status := http.StatusOK
	calls := fakeOpenAI(t, func([]string) int { return status })
	save := func(text string) {
		t.Helper()
		before := calls.Load()
		published := false
		publish := func(context.Context, dbmodels.Document, *string) {
			published = true
			if calls.Load() != before {
				t.Error("the event waited for the embedding")
			}
			var stored string
			db.Raw("SELECT text FROM document_descriptions WHERE id = ?", testDescriptionID(1)).Scan(&stored)
			if stored != text {
				t.Errorf("the event was published before the text was saved, got %q", stored)
			}
		}
		if _, err := createDocumentDescription(context.Background(), db, testDocument, testDescriptionInput(text), publish); err != nil {
			t.Fatal(err)
		}
		if !published {
			t.Error("no event was published")
		}
	}
	vector := func() string {
		return storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(1), testOpenAI)
	}

	save("first text")
	old := vector()
	if old == "" {
		t.Fatal("a written description has no vector")
	}
	save("second text")
	if now := vector(); now == "" || now == old {
		t.Fatal("a rewritten description did not get a new vector")
	}
	status = http.StatusTooManyRequests
	save("third text")
	if vector() != "" {
		t.Fatal("a description that could not be embedded kept the vector of its old text")
	}
	t.Setenv("DOCUMENT_SEARCH_MODE", "lexical")
	before := calls.Load()
	save("fourth text")
	if calls.Load() != before {
		t.Fatal("lexical mode called OpenAI")
	}
}

// The first save is still embedding its text when a second one replaces it.
func TestTwoSavesAtOnceKeepTheVectorOfTheSavedText(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	save := func(text string) {
		t.Helper()
		if _, err := createDocumentDescription(context.Background(), db, testDocument, testDescriptionInput(text), func(context.Context, dbmodels.Document, *string) {}); err != nil {
			t.Error(err)
		}
	}
	vector := func() string {
		return storedVector(t, db, "document_description_embeddings", "document_description_id", testDescriptionID(1), testOpenAI)
	}
	embedNew := false
	fakeOpenAI(t, func(inputs []string) int {
		if inputs[0] == "old text" {
			save("new text")
		} else if !embedNew {
			return http.StatusTooManyRequests
		}
		return http.StatusOK
	})

	save("old text")
	if vector() != "" {
		t.Fatal("the description has the vector of its old text")
	}
	embedNew = true
	save("new text")
	if vector() == "" {
		t.Fatal("the description has no vector")
	}
}

// A rewrite that is not committed yet must not get past the check either.
func TestAVectorWaitsForARewriteOfItsText(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 1, testOrgID, testProjectID)
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	connection.SetMaxOpenConns(3)

	rewrite := db.Begin()
	if err := rewrite.Exec("UPDATE document_descriptions SET text = 'new text'").Error; err != nil {
		t.Fatal(err)
	}
	saved := make(chan error, 1)
	go func() {
		saved <- saveDescriptionEmbeddings(context.Background(), db, testOpenAI,
			[]missingDescriptionEmbeddingRow{{DocumentDescriptionID: testDescriptionID(1), Text: "photo of crate number1"}},
			[]string{formatEmbeddingVector(make([]float64, openAITextEmbeddingDim))})
	}()
	deadline := time.Now().Add(10 * time.Second)
	for waiting := 0; waiting == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			rewrite.Rollback()
			t.Fatal("the vector did not wait for the rewrite")
		}
		db.Raw("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'").Scan(&waiting)
	}
	if err := rewrite.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := <-saved; err != nil {
		t.Fatal(err)
	}
	var vectors int64
	db.Table("document_description_embeddings").Count(&vectors)
	if vectors != 0 {
		t.Fatal("the vector of the old text was saved")
	}
}

func TestOneRefusedDescriptionDoesNotStopTheOthers(t *testing.T) {
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 70, testOrgID, testProjectID)
	mustExec(t, db, fmt.Sprintf("UPDATE document_descriptions SET text = 'photo refused' WHERE id = '%s'", testDescriptionID(70)))
	fakeOpenAI(t, func(inputs []string) int {
		if slices.Contains(inputs, "photo refused") {
			return http.StatusBadRequest
		}
		return http.StatusOK
	})

	for range 2 {
		if _, err := searchDocumentsInScope(context.Background(), db, SearchDocumentsInScopeInput{
			Query: "crate", Scope: ChatDocumentScope{OrganizationID: testOrgID},
		}); err != nil {
			t.Fatal(err)
		}
	}
	if missing := exactIDs(t, db, `
		SELECT id FROM document_descriptions dd WHERE NOT EXISTS (
			SELECT 1 FROM document_description_embeddings e WHERE e.document_description_id = dd.id)`); !slices.Equal(missing, []string{testDescriptionID(70)}) {
		t.Fatalf("expected only the refused description without a vector, got %d: %v", len(missing), missing)
	}
}

// The text search that parsed every text for each question. What it finds, its
// scores and its order are the reference. Texts here do not end with a stop word:
// the stored English form does not count one at the end, which can change a score
// a little when a match spans two texts.
const parsedTextSearch = `
	SELECT content.id AS document_id, GREATEST(
		ts_rank_cd(to_tsvector('english', content.text), websearch_to_tsquery('english', @query)),
		ts_rank_cd(to_tsvector('simple', content.text), websearch_to_tsquery('simple', @query))
	) AS score
	FROM (
		SELECT d.id, d.created_at,
			COALESCE((SELECT text FROM document_descriptions WHERE document_id = d.id ORDER BY created_at DESC LIMIT 1), '') || ' ' ||
			COALESCE((SELECT text FROM document_ocr_results WHERE document_id = d.id ORDER BY created_at DESC LIMIT 1), '') || ' ' ||
			d.object_key || ' ' || p.name || ' ' || COALESCE(ak.name, '') AS text
		FROM documents d
		JOIN projects p ON p.id = d.project_id
		LEFT JOIN apikeys ak ON ak.id = d.api_key_id
		WHERE d.organization_id = @organization
			AND NOT EXISTS (SELECT 1 FROM document_segmentations WHERE segmented_document_id = d.id)
	) content
	WHERE to_tsvector('english', content.text) OPERATOR(pg_catalog.@@) websearch_to_tsquery('english', @query)
		OR to_tsvector('simple', content.text) OPERATOR(pg_catalog.@@) websearch_to_tsquery('simple', @query)
	ORDER BY score DESC, content.created_at DESC
	LIMIT 50`

func TestTextSearchEqualsParsingEveryText(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, 300, testOrgID, testProjectID)
	addDocuments(t, db, 301, 330, testOtherOrgID, testOtherProj)
	mustExec(t, db, fmt.Sprintf(`
		SELECT setseed(0.5);
		CREATE FUNCTION words(n int) RETURNS text LANGUAGE sql VOLATILE AS $$
			SELECT string_agg((ARRAY['the','of','red','crate','crates','shipping','ships','harbor','zebra','walrus','well-known',
				'scan-12','dock.','running','a','12.5','https://example.test/a?b=1&c=2','übergröße','violin','dockside'])[1 + floor(20 * power(random(), 1.5))::int], ' ')
				|| ' end' FROM generate_series(1, 5 + n %% 20) $$;
		UPDATE document_descriptions SET text = words(1 + right(id::text, 4)::int) WHERE right(id::text, 4)::int %% 9 > 0;
		INSERT INTO document_ocr_results (document_id, model_id, text, result, created_at)
			SELECT d.id, '%[1]s', words(1 + right(d.id::text, 4)::int), '{}', timestamp '2026-01-01' + g * interval '1 hour'
			FROM documents d, generate_series(1, 2) g WHERE right(d.id::text, 4)::int %% 3 > 0;
		INSERT INTO document_descriptions (document_id, model_id, text, created_at)
			SELECT id, '%[2]s', words(4), '2020-01-01' FROM documents WHERE right(id::text, 4)::int %% 5 = 0;
		UPDATE documents SET api_key_id = '%[3]s' WHERE organization_id = '%[4]s' AND right(id::text, 4)::int %% 2 = 0;
		INSERT INTO document_segmentations (source_document_id, segmented_document_id, model_id, result)
			SELECT '%[5]s', id, '%[1]s', '{}' FROM documents WHERE right(id::text, 4)::int BETWEEN 40 AND 60;
		ANALYZE;
	`, testChatModel, testCLIP, testKeyID, testOrgID, testDocumentID(1)))

	found := 0
	for _, query := range []string{
		"crate", "crates", "red crate", "red crate zebra violin", `"red crate"`, `"crate shipping" walrus`, "zebra or walrus",
		"crate -red", "-crate", "red or -crate", "-the", "the", "the of", "the zebra", "harbor", "dockside", "zebra dockside", "violin harbor dockside",
		"well-known", "scan-12", "12.5", "https://example.test/a?b=1&c=2", "example.test", "uploads/12.png", "png", "12.png", "übergröße",
		"runs", `"the red"`, "missing", "missing or zebra", "", "!!", `"`, "a'b", "it's & (red | crate)", "T", "'T'", `\'`, "red <crate>",
	} {
		var want []documentSearchRow
		if err := db.Raw(parsedTextSearch, map[string]any{"query": query, "organization": testOrgID}).Scan(&want).Error; err != nil {
			t.Fatalf("%q: %v", query, err)
		}
		found += len(want)
		for _, useIndex := range []bool{false, true} {
			got, err := runLexicalQuery(context.Background(), db, ChatDocumentScope{OrganizationID: testOrgID}, query, 50, useIndex)
			if err != nil {
				t.Fatalf("%q: %v", query, err)
			}
			if !slices.EqualFunc(got, want, func(a, b documentSearchRow) bool {
				return a.DocumentID == b.DocumentID && math.Abs(a.Score-b.Score) < 1e-6
			}) {
				t.Errorf("%q with index %t: got %d rows, expected %d, or another order or score", query, useIndex, len(got), len(want))
			}
		}
	}
	if found < 500 {
		t.Fatalf("the questions found only %d rows, so they compare little", found)
	}
}

func TestTextSearchUsesItsIndexesInALargeScope(t *testing.T) {
	t.Parallel()
	db := newSearchDatabase(t)
	addDocuments(t, db, 1, exactSearchMaxDocuments+1, testOrgID, testProjectID)
	// Vacuum also moves the new rows into the index, as autovacuum does.
	mustExec(t, db, "VACUUM ANALYZE")
	before := indexScans(t, db, "document_descriptions_text_search_idx")
	if got := textMatches(t, db, "number77"); !slices.Equal(got, []string{testDocumentID(77)}) {
		t.Fatalf("expected document 77, got %v", got)
	}
	if after := indexScans(t, db, "document_descriptions_text_search_idx"); after == before {
		t.Error("text search did not use its index")
	}
}
