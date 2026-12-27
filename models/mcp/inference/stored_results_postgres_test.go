package inference_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"

	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	"github.com/arcnem-ai/arcnem-vision/models/mcp/tools"
	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

const (
	testDocumentID    = "019f0000-0000-7000-8000-00000000000a"
	testDescriptionID = "019f0000-0000-7000-8000-00000000000b"
	// The document that a segmentation creates gets its ID from the database.
	testSchema = "image_tools_stored_results"
)

// storedModel is a model row. Today is its config before the model-inference-adapters
// migration and migrated its config after it.
type storedModel struct {
	name, version, modelType string
	embeddingDim             any
	today, migrated          string
}

var storedModels = map[string]storedModel{
	"clip": {
		name: "openai/clip", modelType: "embedding", embeddingDim: 768,
		today:    `{}`,
		migrated: `{"embedding_adapter":"replicate_clip"}`,
	},
	"semantic": {
		name: "cjwbw/semantic-segment-anything", version: "v-semantic", modelType: "segmentation",
		today:    `{"input_image_field":"image","input_defaults":{"output_json":true},"result_path":"json_out","result_source":"url_json","output_image_path":"img_out"}`,
		migrated: `{"input_image_field":"image","input_defaults":{"output_json":true},"result_path":"json_out","result_source":"url_json","output_image_path":"img_out","segmentation_adapter":"replicate_segmentation"}`,
	},
	"lang": {
		name: "tmappdev/lang-segment-anything", version: "v-lang", modelType: "segmentation",
		today:    `{"input_image_field":"image","input_defaults":{},"result_path":"$","result_source":"raw","output_image_path":"$"}`,
		migrated: `{"input_image_field":"image","input_defaults":{},"result_path":"$","result_source":"raw","output_image_path":"$","segmentation_adapter":"replicate_segmentation"}`,
	},
	"deepseek": {
		name: "lucataco/deepseek-ocr", version: "v-deepseek", modelType: "ocr",
		today:    `{"input_image_field":"image","input_defaults":{"task_type":"Convert to Markdown"},"ocr_adapter":"deepseek_markdown"}`,
		migrated: `{"input_image_field":"image","input_defaults":{"task_type":"Convert to Markdown"},"ocr_adapter":"deepseek_markdown","text_reader_adapter":"replicate_deepseek_markdown"}`,
	},
	"dots": {
		name: "mind-ware/dots-ocr-with-confidence", version: "v-dots", modelType: "ocr",
		today:    `{"input_image_field":"image","input_defaults":{"return_confidence":true,"confidence_threshold":0.7},"ocr_adapter":"dots_confidence"}`,
		migrated: `{"input_image_field":"image","input_defaults":{"return_confidence":true,"confidence_threshold":0.7},"ocr_adapter":"dots_confidence","text_reader_adapter":"replicate_dots_confidence"}`,
	},
}

// fakeHosts stands in for Replicate, its file host and the object storage.
type fakeHosts struct {
	t    *testing.T
	jpeg []byte
	// answer replaces the answer to a request to Replicate when it returns a status
	// that is not 0.
	answer func(r *http.Request) (int, string)
	// beforePrediction runs before a prediction is answered, if it is set.
	beforePrediction func()

	// mu guards the fields below; tool calls can overlap.
	mu           sync.Mutex
	calls        []string
	stored       map[string]string
	googleVector string
}

func (f *fakeHosts) record(call string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
}

func (f *fakeHosts) answered(r *http.Request, reply func(int, string)) bool {
	if f.answer == nil {
		return false
	}
	status, body := f.answer(r)
	if status != 0 {
		f.record(r.Method + " " + r.URL.Path)
		reply(status, body)
	}
	return status != 0
}

const testVectorHead = "0.125,-3.5e-07,1,0.1234567890123"

func testVectorJSON() string {
	return "[" + testVectorHead + strings.Repeat(",0.5", 764) + "]"
}

func (f *fakeHosts) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	reply := func(status int, value string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, value)
	}
	switch host := r.Header.Get("X-Test-Host"); {
	case host == "":
		switch {
		case r.Method == http.MethodPut:
			f.mu.Lock()
			f.stored[r.URL.Path] = string(body)
			f.mu.Unlock()
			w.Header().Set("ETag", `"etag-1"`)
		case strings.HasPrefix(r.URL.Path, "/bucket/") && strings.HasSuffix(r.URL.Path, ".jpg"):
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(f.jpeg)
		default:
			f.t.Errorf("unexpected storage request %s %s", r.Method, r.URL.Path)
		}
	case host == "files.example.com" && r.URL.Path == "/segments.json":
		reply(200, `{"segments":[{"class_name":"car","score":0.5}]}`)
	case host == "files.example.com":
		w.Header().Set("Content-Type", "image/png")
		_, _ = io.WriteString(w, "png-bytes")
	case host == "generativelanguage.googleapis.com":
		f.record(r.URL.Path)
		reply(200, `{"embedding":{"values":`+f.googleVector+`},"usageMetadata":{"promptTokenCount":10}}`)
	case host != "api.replicate.com":
		f.t.Errorf("unexpected host %s", host)
	case r.Header.Get("Authorization") != "Bearer test-token":
		f.t.Errorf("request %s has no token", r.URL.Path)
	case f.answered(r, reply):
	case r.Method == http.MethodPost && r.URL.Path == "/v1/files":
		if !bytes.Contains(body, f.jpeg) {
			f.t.Error("the uploaded file is not the source image")
		}
		f.record("upload")
		reply(201, `{"id":"file-1","urls":{"get":"https://api.replicate.com/v1/files/file-1"}}`)
	case r.Method == http.MethodDelete && r.URL.Path == "/v1/files/file-1":
		f.record("delete")
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodGet && r.URL.Path == "/v1/predictions/dots-1":
		f.record("poll")
		reply(200, `{"id":"dots-1","status":"succeeded","created_at":"2026-12-24T03:00:00.5Z","started_at":"2026-12-24T03:00:02Z","metrics":{"predict_time":4.5},"output":{"text":"Total  12 ","avg_confidence":0.84,"word_confidences":[{"word":"Total","confidence":0.9}]}}`)
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/predictions"):
		f.record(r.URL.Path + " wait=" + r.Header.Get("Prefer") + " " + string(body))
		if f.beforePrediction != nil {
			f.beforePrediction()
		}
		switch {
		case strings.Contains(r.URL.Path, "openai/clip"):
			reply(201, `{"id":"clip-1","status":"succeeded","metrics":{"predict_time":0.5},"output":{"embedding":`+testVectorJSON()+`}}`)
		case strings.Contains(r.URL.Path, "semantic"):
			reply(201, `{"id":"semantic-1","status":"succeeded","output":{"img_out":"https://files.example.com/out.png","json_out":"https://files.example.com/segments.json"}}`)
		case strings.Contains(r.URL.Path, "lang"):
			reply(201, `{"id":"lang-1","status":"succeeded","output":"https://files.example.com/out.png"}`)
		case strings.Contains(r.URL.Path, "deepseek"):
			reply(201, `{"id":"deepseek-1","status":"succeeded","output":"# Title\r\n\r\n\r\n  body "}`)
		default:
			reply(201, `{"id":"dots-1","status":"processing"}`)
		}
	default:
		f.t.Errorf("unexpected Replicate request %s %s", r.Method, r.URL.Path)
	}
}

// toServer sends every request for another host to the fake server.
type toServer struct {
	server *url.URL
	base   http.RoundTripper
}

func (s toServer) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != s.server.Host {
		r = r.Clone(r.Context())
		r.Header.Set("X-Test-Host", r.URL.Host)
		r.URL.Scheme, r.URL.Host, r.Host = "http", s.server.Host, s.server.Host
	}
	return s.base.RoundTrip(r)
}

// startFakeHosts sends the tools' requests to a fake server and their rows to
// databaseURL.
func startFakeHosts(t *testing.T, databaseURL string) *fakeHosts {
	t.Helper()
	var source bytes.Buffer
	if err := jpeg.Encode(&source, image.NewRGBA(image.Rect(0, 0, 8, 6)), nil); err != nil {
		t.Fatal(err)
	}
	hosts := &fakeHosts{t: t, jpeg: source.Bytes(), stored: map[string]string{}}
	server := httptest.NewServer(hosts)
	t.Cleanup(server.Close)
	serverURL, _ := url.Parse(server.URL)
	realTransport := http.DefaultTransport
	http.DefaultTransport = toServer{server: serverURL, base: realTransport}
	t.Cleanup(func() { http.DefaultTransport = realTransport })

	for name, value := range map[string]string{
		"DATABASE_URL":         databaseURL,
		"REPLICATE_API_TOKEN":  "test-token",
		"REDIS_URL":            "",
		"S3_ACCESS_KEY_ID":     "test",
		"S3_SECRET_ACCESS_KEY": "test",
		"S3_BUCKET":            "bucket",
		"S3_ENDPOINT":          server.URL,
		"S3_REGION":            "auto",
		"S3_USE_PATH_STYLE":    "true",
	} {
		t.Setenv(name, value)
	}
	return hosts
}

// newToolsDatabase makes a schema with the tables of the image tools, and sends
// the tools' requests to a fake server. NewPGClient connects once per process, so
// every test here uses this schema.
func newToolsDatabase(t *testing.T) (*gorm.DB, func(string, ...any), *fakeHosts) {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	separator := "?"
	if strings.Contains(databaseURL, "?") {
		separator = "&"
	}

	hosts := startFakeHosts(t, databaseURL+separator+"search_path="+testSchema)
	db, err := dbclient.NewPGClient()
	if err != nil {
		t.Fatal(err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if err := db.Exec(statement, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	// A schema of its own: the tools open their own connections, so temporary
	// tables would not reach them.
	exec("DROP SCHEMA IF EXISTS " + testSchema + " CASCADE")
	exec("CREATE SCHEMA " + testSchema)
	t.Cleanup(func() { exec("DROP SCHEMA " + testSchema + " CASCADE") })
	const times = ", created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())"
	const id = " (id uuid PRIMARY KEY DEFAULT uuidv7(), "
	exec("CREATE TABLE models" + id + "provider text, name text, version text, type text, embedding_dim int, input_schema jsonb, output_schema jsonb, config jsonb" + times)
	exec("CREATE TABLE documents" + id + "bucket text, object_key text, file_name text, content_type text, etag text, size_bytes bigint, last_modified_at timestamp, visibility text, organization_id uuid, project_id uuid, api_key_id uuid" + times)
	exec("CREATE TABLE document_segmentations" + id + "source_document_id uuid, segmented_document_id uuid, model_id uuid, input jsonb, result jsonb" + times)
	exec("CREATE TABLE document_ocr_results" + id + "document_id uuid, model_id uuid, input jsonb, text text, avg_confidence int, result jsonb" + times)
	exec("CREATE TABLE document_embeddings" + id + "document_id uuid, model_id uuid, embedding_dim int, embedding text, UNIQUE (document_id, model_id, embedding_dim)" + times)
	exec("CREATE TABLE document_description_embeddings" + id + "document_description_id uuid, model_id uuid, embedding_dim int, embedding text, UNIQUE (document_description_id, model_id, embedding_dim)" + times)
	exec("CREATE TABLE agent_graph_runs (id uuid PRIMARY KEY)")
	exec("CREATE TABLE document_descriptions" + id + "document_id uuid)")
	exec("INSERT INTO document_descriptions (id, document_id) VALUES (?, ?)", testDescriptionID, testDocumentID)
	for _, statement := range toolMigrations(t) {
		exec(statement)
	}
	return db, exec, hosts
}

var toolStatement = regexp.MustCompile(`"document_(ocr_results|segmentations)".*"idempotency_key"|ALTER TABLE "document_(ocr_results|segmentations)" ADD (COLUMN|CONSTRAINT "[a-z_]*agent_graph_run_id)|CREATE TABLE "model_inference_calls"`)

// toolMigrations returns the statements of the repository's migrations that keep a
// repeated call from writing twice and that make the table of the calls, so the
// checks run with the real ones.
func toolMigrations(t *testing.T) (statements []string) {
	t.Helper()
	files, err := filepath.Glob("../../../server/packages/db/src/migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	for _, file := range files {
		content, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for statement := range strings.SplitSeq(string(content), "--> statement-breakpoint") {
			if toolStatement.MatchString(statement) {
				// The search path leads to the tables of the test, not to the real ones.
				statements = append(statements, strings.ReplaceAll(statement, `"public".`, ""))
			}
		}
	}
	return statements
}

// The expected calls and rows below are what the tools sent and stored before
// the providers moved behind this package. They must not change with the rows'
// adapter names, so the check runs with the rows of both sides of the release.
func TestToolsStoreTheSameResultsPostgres(t *testing.T) {
	db, exec, hosts := newToolsDatabase(t)
	session := connectTools(t)
	for _, rows := range []string{"rows as they are today", "rows after the migration"} {
		t.Run(rows, func(t *testing.T) {
			hosts.t = t
			exec("TRUNCATE models, documents, document_segmentations, document_ocr_results, document_embeddings, document_description_embeddings, model_inference_calls")
			for _, model := range storedModels {
				config := model.today
				if rows != "rows as they are today" {
					config = model.migrated
				}
				// A model can also have a row for another job, which must not be used.
				exec("INSERT INTO models (provider, name, version, type, config) VALUES ('REPLICATE', ?, ?, 'chat', '{}')", model.name, model.version)
				exec("INSERT INTO models (provider, name, version, type, embedding_dim, config) VALUES ('REPLICATE', ?, ?, ?, ?, ?::jsonb)",
					model.name, model.version, model.modelType, model.embeddingDim, config)
			}
			exec("INSERT INTO documents (id, bucket, object_key, content_type, etag, size_bytes, last_modified_at, visibility, organization_id, project_id) VALUES (?, 'bucket', 'source.jpg', 'image/jpeg', 'e', 1, now(), 'org', ?, ?)",
				testDocumentID, testDocumentID, testDocumentID)
			checkStoredResults(t, db, session, hosts)
		})
	}
}

const testToken = internalauth.Token("test-token-test-token-test-token-1")

// connectTools calls the tools for the organization of the test documents.
func connectTools(t *testing.T) *mcp.ClientSession {
	t.Helper()
	return connectToolsAs(t, testToken.SignOrganization(testDocumentID))
}

// connectToolsAs sends signed as the organization of every call.
func connectToolsAs(t *testing.T, signed string) *mcp.ClientSession {
	t.Helper()
	server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "1.0.0"}, nil)
	server.AddReceivingMiddleware(tools.WithOrganization(testToken))
	for _, register := range []func(*mcp.Server) error{
		tools.RegisterCreateDocumentEmbedding,
		tools.RegisterCreateDescriptionEmbedding,
		tools.RegisterCreateDocumentOCR,
		tools.RegisterCreateDocumentSegmentation,
		tools.RegisterCreateDocumentDescription,
		tools.RegisterFindSimilarDocuments,
		tools.RegisterFindSimilarDescriptions,
		tools.RegisterReadDocumentContext,
	} {
		if err := register(server); err != nil {
			t.Fatal(err)
		}
	}
	serverSide, clientSide := mcp.NewInMemoryTransports()
	if _, err := server.Connect(context.Background(), serverSide, nil); err != nil {
		t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1.0.0"}, nil)
	client.AddSendingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if params, ok := req.GetParams().(*mcp.CallToolParams); ok {
				if params.Meta == nil {
					params.Meta = mcp.Meta{}
				}
				params.Meta[internalauth.OrganizationMeta] = signed
			}
			return next(ctx, method, req)
		}
	})
	session, err := client.Connect(context.Background(), clientSide, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func checkStoredResults(t *testing.T, db *gorm.DB, session *mcp.ClientSession, hosts *fakeHosts) {
	const fileURL = `"https://api.replicate.com/v1/files/file-1"`
	imageTool := func(model string, params map[string]any) map[string]any {
		arguments := map[string]any{
			"document_id":    testDocumentID,
			"model_provider": "REPLICATE", "model_name": storedModels[model].name, "model_version": storedModels[model].version,
		}
		if params != nil {
			arguments["input_params"] = params
		}
		return arguments
	}
	vector := "[" + testVectorHead + strings.Repeat(",0.5", 764) + "]"
	const segmentation = "SELECT json_build_object('input', s.input, 'result', s.result, 'document', (SELECT json_build_object('content_type', d.content_type, 'etag', d.etag, 'size', d.size_bytes, 'visibility', d.visibility, 'key', d.object_key) FROM documents d WHERE d.id = s.segmented_document_id))::text FROM document_segmentations s JOIN models m ON m.id = s.model_id AND m.type <> 'chat' WHERE m.name = ?"
	const ocr = "SELECT json_build_object('input', o.input, 'text', o.text, 'confidence', o.avg_confidence, 'result', o.result)::text FROM document_ocr_results o JOIN models m ON m.id = o.model_id WHERE m.name = ?"

	for _, check := range []struct {
		label, tool, model string
		arguments          map[string]any
		calls              []string
		query, row         string
	}{
		{
			"image embedding", "create_document_embedding", "clip",
			map[string]any{"document_id": testDocumentID},
			[]string{"upload", `/v1/models/openai/clip/predictions wait=wait=60 {"input":{"image":` + fileURL + `}}`, "delete"},
			"SELECT e.embedding_dim || e.embedding FROM document_embeddings e JOIN models m ON m.id = e.model_id WHERE m.name = ?",
			"768" + vector,
		},
		{
			"text embedding", "create_description_embedding", "clip",
			map[string]any{"document_description_id": testDescriptionID, "text": " a red car\n"},
			[]string{`/v1/models/openai/clip/predictions wait=wait=60 {"input":{"text":"a red car"}}`},
			"SELECT e.embedding_dim || e.embedding FROM document_description_embeddings e JOIN models m ON m.id = e.model_id WHERE m.name = ?",
			"768" + vector,
		},
		{
			"semantic segmentation", "create_document_segmentation", "semantic", imageTool("semantic", nil),
			[]string{"upload", `/v1/models/cjwbw/semantic-segment-anything/versions/v-semantic/predictions wait=wait=60 {"input":{"image":` + fileURL + `,"output_json":true}}`, "delete"},
			segmentation,
			`{"document":{"content_type":"image/png","etag":"etag-1","key":"derived/segmentations/` + testDocumentID + `/replicate-cjwbw-semantic-segment-anything-v-semantic-N.png","size":9,"visibility":"org"},"input":{"output_json":true},"result":{"segments":[{"class_name":"car","score":0.5}]}}`,
		},
		{
			"segmentation with a prompt", "create_document_segmentation", "lang", imageTool("lang", map[string]any{"text_prompt": "car", "image": "ignored"}),
			[]string{"upload", `/v1/models/tmappdev/lang-segment-anything/versions/v-lang/predictions wait=wait=60 {"input":{"image":` + fileURL + `,"text_prompt":"car"}}`, "delete"},
			segmentation,
			`{"document":{"content_type":"image/png","etag":"etag-1","key":"derived/segmentations/` + testDocumentID + `/replicate-tmappdev-lang-segment-anything-v-lang-N.png","size":9,"visibility":"org"},"input":{"text_prompt":"car"},"result":"https://files.example.com/out.png"}`,
		},
		{
			"ocr as markdown", "create_document_ocr", "deepseek", imageTool("deepseek", nil),
			[]string{"upload", `/v1/models/lucataco/deepseek-ocr/versions/v-deepseek/predictions wait=wait=60 {"input":{"image":` + fileURL + `,"task_type":"Convert to Markdown"}}`, "delete"},
			ocr,
			`{"confidence":null,"input":{"task_type":"Convert to Markdown"},"result":"# Title\r\n\r\n\r\n  body ","text":"# Title\n\nbody"}`,
		},
		{
			"ocr with confidence", "create_document_ocr", "dots", imageTool("dots", map[string]any{"confidence_threshold": 0.9}),
			[]string{"upload", `/v1/models/mind-ware/dots-ocr-with-confidence/versions/v-dots/predictions wait=wait=60 {"input":{"confidence_threshold":0.9,"image":` + fileURL + `,"return_confidence":true}}`, "poll", "delete"},
			ocr,
			`{"confidence":87,"input":{"confidence_threshold":0.9,"return_confidence":true},"result":{"avg_confidence":0.84,"text":"Total  12 ","word_confidences":[{"confidence":0.9,"word":"Total"}]},"text":"Total  12"}`,
		},
	} {
		t.Run(check.label, func(t *testing.T) {
			hosts.t, hosts.calls = t, nil
			result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: check.tool, Arguments: check.arguments})
			if err != nil {
				t.Fatal(err)
			}
			if result.IsError {
				t.Fatalf("tool failed: %s", result.Content[0].(*mcp.TextContent).Text)
			}
			if got, want := strings.Join(hosts.calls, "\n"), strings.Join(check.calls, "\n"); got != want {
				t.Errorf("Replicate calls\n got: %s\nwant: %s", got, want)
			}
			var rows []string
			if err := db.Raw(check.query, storedModels[check.model].name).Scan(&rows).Error; err != nil {
				t.Fatal(err)
			}
			if len(rows) != 1 {
				t.Fatalf("%d stored rows, want 1", len(rows))
			}
			if got := normalizeRow(t, rows[0]); got != check.row {
				t.Errorf("stored row\n got: %s\nwant: %s", got, check.row)
			}
		})
	}
	for key, body := range hosts.stored {
		if body != "png-bytes" {
			t.Errorf("stored object %s has %d bytes", key, len(body))
		}
	}
}

var timestampInKey = regexp.MustCompile(`-\d{19}\.png`)

// normalizeRow sorts the JSON keys and hides the time in the object key.
func normalizeRow(t *testing.T, row string) string {
	t.Helper()
	if !strings.HasPrefix(row, "{") {
		return row
	}
	var value any
	if err := json.Unmarshal([]byte(row), &value); err != nil {
		t.Fatal(fmt.Errorf("stored row is not JSON: %w", err))
	}
	sorted, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return timestampInKey.ReplaceAllString(string(sorted), "-N.png")
}
