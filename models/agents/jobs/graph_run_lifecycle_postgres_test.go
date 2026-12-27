package jobs

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbclient "github.com/arcnem-ai/arcnem-vision/models/db/client"
	"github.com/arcnem-ai/arcnem-vision/models/shared/pgtrips"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// migratedTestDatabase creates a database on the TEST_DATABASE_URL server with
// the repository's migrations applied, and drops it when the test ends. The counter
// sees every round trip of the returned client.
func migratedTestDatabase(t *testing.T) (*gorm.DB, *pgtrips.Counter) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run the PostgreSQL run lifecycle checks")
	}
	open := func(dsn string) *gorm.DB {
		db, err := dbclient.Open(dsn)
		if err != nil {
			t.Fatal(err)
		}
		db.Logger = logger.Discard
		t.Cleanup(func() {
			if connection, err := db.DB(); err == nil {
				_ = connection.Close()
			}
		})
		return db
	}
	admin := open(dsn)
	name := "agents_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	mustExec(t, admin, "CREATE DATABASE "+name)
	t.Cleanup(func() { admin.Exec("DROP DATABASE " + name + " WITH (FORCE)") })

	target, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	target.Path = "/" + name
	trips := pgtrips.New(t, target.String())
	db := open(trips.URL)
	migrations, err := filepath.Glob("../../../server/packages/db/src/migrations/*.sql")
	if err != nil || len(migrations) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	slices.Sort(migrations)
	for _, migration := range migrations {
		content, err := os.ReadFile(migration)
		if err != nil {
			t.Fatal(err)
		}
		for statement := range strings.SplitSeq(string(content), "--> statement-breakpoint") {
			if err := db.Exec(statement).Error; err != nil {
				t.Fatalf("%s: %v", filepath.Base(migration), err)
			}
		}
	}
	return db, trips
}

func mustExec(t *testing.T, db *gorm.DB, sql string, values ...any) {
	t.Helper()
	if err := db.Exec(sql, values...).Error; err != nil {
		t.Fatal(err)
	}
}

const (
	lifecycleOrg      = "019f1111-1111-7111-8111-111111111111"
	lifecycleProject  = "019f2222-2222-7222-8222-222222222222"
	lifecycleGraph    = "019f3333-3333-7333-8333-333333333333"
	lifecycleKey      = "019f4444-4444-7444-8444-444444444444"
	lifecycleDocument = "019f5555-5555-7555-8555-555555555555"
	lifecycleModel    = "019f7777-7777-7777-8777-777777777777"
)

// lifecycle runs the registered Inngest functions against a real database, a
// fake model API and a small executor that speaks Inngest's HTTP protocol.
type lifecycle struct {
	db      *gorm.DB
	trips   *pgtrips.Counter
	handler http.Handler

	mu sync.Mutex
	// modelCalls lists the node of each model call, in order.
	modelCalls []string
	// killNode is the node whose next call never gets an answer.
	killNode string
	killed   chan struct{}
	events   []map[string]any
	// answer replaces the answer of the model API when it is set.
	answer func(body string) string
	// refusal replaces the status of the model API when it is set.
	refusal int
	// toolCalls lists the arguments of each OCR call that reached the MCP service.
	toolCalls []map[string]any
}

type redirectTransport struct {
	next   http.RoundTripper
	target *url.URL
}

func (r redirectTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Host == "api.openai.com" {
		request = request.Clone(request.Context())
		request.URL.Scheme, request.URL.Host, request.Host = r.target.Scheme, r.target.Host, r.target.Host
	}
	return r.next.RoundTrip(request)
}

// No storage runs at this address. A test that needs one sets its own.
const defaultStorageEndpoint = "http://localhost:9000"

var storageEndpoint = defaultStorageEndpoint

func newLifecycle(t *testing.T) *lifecycle {
	t.Helper()
	db, trips := migratedTestDatabase(t)
	l := &lifecycle{db: db, trips: trips}

	// The graph has two paid nodes: describe, then summarize.
	mustExec(t, l.db, "INSERT INTO organizations (id, name, slug) VALUES (?, 'Org', 'org')", lifecycleOrg)
	mustExec(t, l.db, "INSERT INTO projects (id, name, slug, organization_id) VALUES (?, 'Project', 'project', ?)", lifecycleProject, lifecycleOrg)
	mustExec(t, l.db, "INSERT INTO models (id, provider, name) VALUES (?, 'OPENAI', 'test-model')", lifecycleModel)
	mustExec(t, l.db, "INSERT INTO agent_graphs (id, name, entry_node, organization_id) VALUES (?, 'Graph', 'describe', ?)", lifecycleGraph, lifecycleOrg)
	mustExec(t, l.db, `INSERT INTO agent_graph_nodes (node_key, node_type, input_key, output_key, config, agent_graph_id, model_id) VALUES
		('describe', 'worker', 'document_id', 'description', '{"system_message":"node:describe","input_mode":"text"}', ?, ?),
		('summarize', 'worker', 'description', 'summary', '{"system_message":"node:summarize","input_mode":"text"}', ?, ?)`,
		lifecycleGraph, lifecycleModel, lifecycleGraph, lifecycleModel)
	mustExec(t, l.db, `INSERT INTO agent_graph_edges (from_node, to_node, agent_graph_id) VALUES
		('describe', 'summarize', ?), ('summarize', 'END', ?)`, lifecycleGraph, lifecycleGraph)
	mustExec(t, l.db, "INSERT INTO users (id, name, email) VALUES (?, 'User', 'user@example.com')", lifecycleOrg)
	mustExec(t, l.db, "INSERT INTO apikeys (id, key, user_id, organization_id, project_id, agent_graph_id) VALUES (?, 'hash', ?, ?, ?, ?)",
		lifecycleKey, lifecycleOrg, lifecycleOrg, lifecycleProject, lifecycleGraph)
	mustExec(t, l.db, "INSERT INTO webhook_endpoints (api_key_id, project_id, url, signing_secret_ciphertext) VALUES (?, ?, 'https://example.com', 'x')",
		lifecycleKey, lifecycleProject)
	mustExec(t, l.db, `INSERT INTO documents (id, bucket, object_key, content_type, etag, size_bytes, last_modified_at, visibility, organization_id, project_id, api_key_id)
		VALUES (?, 'bucket', 'a.png', 'image/png', 'etag', 1, now(), 'org', ?, ?, ?)`,
		lifecycleDocument, lifecycleOrg, lifecycleProject, lifecycleKey)

	modelAPI := httptest.NewServer(http.HandlerFunc(l.answerModelCall))
	t.Cleanup(modelAPI.Close)
	target, err := url.Parse(modelAPI.URL)
	if err != nil {
		t.Fatal(err)
	}
	previousTransport := http.DefaultTransport
	http.DefaultTransport = redirectTransport{next: previousTransport, target: target}
	t.Cleanup(func() { http.DefaultTransport = previousTransport })

	mcpServer := mcp.NewServer(&mcp.Implementation{Name: "lifecycle", Version: "1"}, nil)
	mcp.AddTool(mcpServer, &mcp.Tool{Name: "create_document_ocr"}, func(_ context.Context, _ *mcp.CallToolRequest, args map[string]any) (*mcp.CallToolResult, map[string]any, error) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.toolCalls = append(l.toolCalls, args)
		return nil, map[string]any{"text": "INVOICE #1048"}, nil
	})
	mcpAPI := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return mcpServer }, &mcp.StreamableHTTPOptions{Stateless: true}))
	t.Cleanup(mcpAPI.Close)

	eventAPI := httptest.NewServer(http.HandlerFunc(l.acceptEvents))
	t.Cleanup(eventAPI.Close)
	for key, value := range map[string]string{
		"INNGEST_DEV": eventAPI.URL, "INNGEST_APP_ID": "lifecycle", "INNGEST_SERVE_ORIGIN": "http://localhost",
		"INNGEST_EVENT_KEY": "test", "INNGEST_SIGNING_KEY": "", "REDIS_URL": "",
		"S3_ACCESS_KEY_ID": "test", "S3_SECRET_ACCESS_KEY": "test", "S3_BUCKET": "bucket",
		"S3_ENDPOINT": storageEndpoint, "S3_REGION": "auto",
		"OPENAI_API_KEY": "test-key", "MCP_SERVER_URL": mcpAPI.URL, "MCP_INTERNAL_TOKEN": "test-token-test-token-test-token-1",
	} {
		t.Setenv(key, value)
	}
	client, err := clients.NewInngestClient()
	if err != nil {
		t.Fatal(err)
	}
	s3Client, err := clients.NewS3Client(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	mcpClient, err := clients.NewMCPClient()
	if err != nil {
		t.Fatal(err)
	}
	if err := RegisterJobs(client, l.db, s3Client, mcpClient, 1); err != nil {
		t.Fatal(err)
	}
	if l.handler, err = clients.NewInngestHandler(client); err != nil {
		t.Fatal(err)
	}
	return l
}

func (l *lifecycle) answerModelCall(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	node := "describe"
	if strings.Contains(string(raw), "node:summarize") {
		node = "summarize"
	}
	l.mu.Lock()
	l.modelCalls = append(l.modelCalls, node)
	kill := l.killNode == node
	if kill {
		l.killNode = ""
		close(l.killed)
	}
	l.mu.Unlock()
	if kill {
		<-r.Context().Done()
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if l.refusal != 0 {
		w.WriteHeader(l.refusal)
		return
	}
	if l.answer != nil {
		_, _ = io.WriteString(w, l.answer(string(raw)))
		return
	}
	fmt.Fprintf(w, `{"id":"r","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"answer of %s"}]}]}`, node)
}

func (l *lifecycle) acceptEvents(w http.ResponseWriter, r *http.Request) {
	var events []map[string]any
	_ = json.NewDecoder(r.Body).Decode(&events)
	l.mu.Lock()
	l.events = append(l.events, events...)
	l.mu.Unlock()
	ids := make([]string, len(events))
	for i := range ids {
		ids[i] = uuid.NewString()
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ids": ids, "status": 200})
}

// execution is one Inngest function run: its event and its memoized steps.
type execution struct {
	l          *lifecycle
	functionID string
	event      map[string]any
	steps      map[string]json.RawMessage
	// repeats counts the attempts after which Inngest would call a step again.
	repeats int
}

func (l *lifecycle) start(functionID string, event map[string]any) *execution {
	return &execution{l: l, functionID: functionID, event: event, steps: map[string]json.RawMessage{}}
}

const inngestRunID = "01MAK5GBK0KR5RHYV41PCN4NWC"

type stepOp struct {
	ID    string          `json:"id"`
	Op    string          `json:"op"`
	Name  string          `json:"name"`
	Data  json.RawMessage `json:"data"`
	Error json.RawMessage `json:"error"`
}

func (e *execution) request(ctx context.Context, attempt int) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]any{
		"event": e.event, "events": []any{e.event}, "steps": e.steps,
		"ctx": map[string]any{
			"run_id": inngestRunID, "fn_id": uuid.Nil, "step_id": "step", "attempt": attempt, "max_attempts": 3,
			"stack": map[string]any{"stack": []string{}, "current": 0},
		},
	})
	request := httptest.NewRequestWithContext(ctx, http.MethodPost,
		clients.InngestServePath+"?fnId=lifecycle-"+e.functionID+"&stepId=step", bytes.NewReader(body))
	response := httptest.NewRecorder()
	e.l.handler.ServeHTTP(response, request)
	return response
}

// finish calls the function until it ends, as Inngest does: it stores the
// result of each step and repeats a failed step until its attempts are used up.
func (e *execution) finish(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	attempt := 0
	for range 50 {
		response := e.request(context.Background(), attempt)
		if response.Code != http.StatusPartialContent {
			return response
		}
		var ops []stepOp
		if err := json.Unmarshal(response.Body.Bytes(), &ops); err != nil {
			t.Fatalf("invalid step response %s: %v", response.Body, err)
		}
		for _, op := range ops {
			switch op.Op {
			case "StepRun":
				attempt = 0
				e.steps[op.ID] = json.RawMessage(`{"data":` + string(op.Data) + `}`)
			case "StepFailed":
				attempt = 0
				e.steps[op.ID] = json.RawMessage(`{"error":` + string(op.Error) + `}`)
			case "StepError":
				attempt++
				e.repeats++
			default:
				t.Fatalf("unexpected step operation %#v", op)
			}
		}
	}
	t.Fatal("the function did not end")
	return nil
}

// kill starts the function and leaves it when node calls its model, like an
// agents process that dies there: the attempt never answers and writes nothing
// more while the test runs.
func (e *execution) kill(t *testing.T, node string) {
	t.Helper()
	killed := make(chan struct{})
	e.l.mu.Lock()
	e.l.killNode, e.l.killed = node, killed
	e.l.mu.Unlock()

	for {
		ctx, cancel := context.WithCancel(context.Background())
		answered := make(chan *httptest.ResponseRecorder, 1)
		go func() { answered <- e.request(ctx, 0) }()
		select {
		case <-killed:
			t.Cleanup(func() {
				cancel()
				<-answered
			})
			return
		case response := <-answered:
			cancel()
			var ops []stepOp
			if err := json.Unmarshal(response.Body.Bytes(), &ops); err != nil || len(ops) != 1 || ops[0].Op != "StepRun" {
				t.Fatalf("the function ended before %s was called: %s", node, response.Body)
			}
			e.steps[ops[0].ID] = json.RawMessage(`{"data":` + string(ops[0].Data) + `}`)
		case <-time.After(30 * time.Second):
			cancel()
			t.Fatalf("%s was not called", node)
		}
	}
}

type runRow struct {
	ID         string
	Status     string
	Error      *string
	FinalState *string
}

func (l *lifecycle) runs(t *testing.T) []runRow {
	t.Helper()
	var rows []runRow
	if err := l.db.Raw("SELECT id::text, status, error, final_state::text FROM agent_graph_runs ORDER BY id").Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func (l *lifecycle) recordedSteps(t *testing.T, runID string) []string {
	t.Helper()
	var steps []string
	if err := l.db.Raw(`SELECT step_order || ' ' || node_key || CASE WHEN finished_at IS NULL THEN ' open' ELSE ' finished' END
		FROM agent_graph_run_steps WHERE run_id = ? ORDER BY step_order`, runID).Scan(&steps).Error; err != nil {
		t.Fatal(err)
	}
	return steps
}

func (l *lifecycle) webhooks(t *testing.T, runID string) []string {
	t.Helper()
	var types []string
	if err := l.db.Raw("SELECT event_type FROM webhook_deliveries WHERE run_id = ?", runID).Scan(&types).Error; err != nil {
		t.Fatal(err)
	}
	return types
}

func (l *lifecycle) acceptRun(t *testing.T, status string, age string) string {
	t.Helper()
	runID := uuid.Must(uuid.NewV7()).String()
	snapshot := `{
		"agent_graph":{"id":"` + lifecycleGraph + `","entry_node":"describe","organization_id":"` + lifecycleOrg + `"},
		"nodes":[
			{"node":{"node_key":"describe","node_type":"worker","input_key":"document_id","output_key":"description","config":"{\"system_message\":\"node:describe\",\"input_mode\":\"text\"}"},"model":{"provider":"OPENAI","name":"test-model","config":"{}"}},
			{"node":{"node_key":"summarize","node_type":"worker","input_key":"description","output_key":"summary","config":"{\"system_message\":\"node:summarize\",\"input_mode\":\"text\"}"},"model":{"provider":"OPENAI","name":"test-model","config":"{}"}}
		],
		"edges":[{"from_node":"describe","to_node":"summarize"},{"from_node":"summarize","to_node":"END"}]}`
	l.storeRun(t, runID, status, snapshot, age)
	return runID
}

func (l *lifecycle) storeRun(t *testing.T, runID string, status string, snapshot string, age string) {
	t.Helper()
	mustExec(t, l.db, `INSERT INTO agent_graph_runs (id, agent_graph_id, project_id, api_key_id, status, graph_snapshot, graph_snapshot_hash, started_at)
		VALUES (?, ?, ?, ?, ?, ?, 'hash', now() - ?::interval)`, runID, lifecycleGraph, lifecycleProject, lifecycleKey, status, snapshot, age)
}

func uploadEvent() map[string]any {
	return map[string]any{"name": "document/process.upload", "data": map[string]any{
		"document_id": lifecycleDocument, "organization_id": lifecycleOrg,
	}}
}

func executeEvent(runID string) map[string]any {
	return map[string]any{"name": "workflow/execute", "data": map[string]any{
		"execution_id": runID, "workflow_id": lifecycleGraph, "organization_id": lifecycleOrg,
		"document_ids": []string{lifecycleDocument},
	}}
}

// requireNoSignedLink checks everything that is stored about the runs: the rows
// and the step outputs at Inngest.
func (e *execution) requireNoSignedLink(t *testing.T) {
	t.Helper()
	var rows []string
	if err := e.l.db.Raw(`SELECT to_jsonb(r)::text FROM agent_graph_runs r
		UNION ALL SELECT to_jsonb(s)::text FROM agent_graph_run_steps s`).Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	for _, output := range e.steps {
		rows = append(rows, string(output))
	}
	for _, row := range rows {
		if strings.Contains(row, "X-Amz-") {
			t.Errorf("a signed link is stored: %s", row)
		}
	}
}

func TestFailedImageDownloadKeepsTheSignedLinkPrivatePostgres(t *testing.T) {
	l := newLifecycle(t)
	mustExec(t, l.db, `UPDATE agent_graph_nodes SET input_key = 'temp_url', config = '{"input_mode":"image_url"}' WHERE node_key = 'describe'`)
	var logged bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logged)
	defer log.SetOutput(previous)

	execution := l.start("process-document-upload", uploadEvent())
	response := execution.finish(t)

	runs := l.runs(t)
	if len(runs) != 1 || runs[0].Status != "failed" || runs[0].Error == nil || !strings.Contains(*runs[0].Error, "failed to download image from bucket.localhost:9000") {
		t.Fatalf("want one failed run that names the host, got %+v, %s", runs, response.Body)
	}
	execution.requireNoSignedLink(t)
	for name, text := range map[string]string{"error": *runs[0].Error, "log": logged.String(), "function result": response.Body.String()} {
		if strings.Contains(text, "X-Amz-") {
			t.Errorf("the %s holds the signed link: %s", name, text)
		}
	}
}

// The record of a step keeps an image link without its signature, under the
// host that the MCP service uses. The node after it must get one that opens.
func TestRepeatSignsARecordedImageLinkAgainPostgres(t *testing.T) {
	l := newLifecycle(t)
	mustExec(t, l.db, `UPDATE agent_graph_nodes SET config = '{"input_mode":"image_url"}' WHERE node_key = 'summarize'`)
	execution := l.start("process-document-upload", uploadEvent())
	execution.kill(t, "describe")
	mustExec(t, l.db, `UPDATE agent_graph_run_steps SET finished_at = started_at, state_delta = '{"description":"http://minio.invalid/bucket/a.png"}'`)
	execution.finish(t)

	// No storage runs here, so the host in the error shows which link was used.
	runs := l.runs(t)
	if len(runs) != 1 || runs[0].Error == nil || !strings.Contains(*runs[0].Error, "from bucket.localhost:9000") {
		t.Fatalf("the recorded link was not signed again: %+v", runs)
	}
	execution.requireNoSignedLink(t)
}

func TestRepeatAfterACrashContinuesTheRunPostgres(t *testing.T) {
	for name, webhooks := range map[string][]string{
		"process-document-upload": nil, // Upload runs have no service key, so no webhook.
		"workflow-execute":        {"workflow.completed"},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLifecycle(t)
			event := uploadEvent()
			if name == "workflow-execute" {
				event = executeEvent(l.acceptRun(t, "queued", "1 minute"))
			}
			execution := l.start(name, event)
			execution.kill(t, "summarize")
			if response := execution.finish(t); response.Code != http.StatusOK {
				t.Errorf("the repeat ended with %d: %s", response.Code, response.Body)
			}

			if want := []string{"describe", "summarize", "summarize"}; !slices.Equal(l.modelCalls, want) {
				t.Errorf("model calls = %v, want %v: a repeat must not pay for a finished step again", l.modelCalls, want)
			}
			runs := l.runs(t)
			if len(runs) != 1 || runs[0].Status != "completed" {
				t.Fatalf("want one completed run, got %+v", runs)
			}
			if state := runs[0].FinalState; state == nil || !strings.Contains(*state, "answer of describe") || !strings.Contains(*state, "answer of summarize") {
				t.Errorf("the final state is not complete: %v", state)
			}
			if steps, want := l.recordedSteps(t, runs[0].ID), []string{"1 describe finished", "2 summarize finished"}; !slices.Equal(steps, want) {
				t.Errorf("steps = %q, want %q", steps, want)
			}
			if got := l.webhooks(t, runs[0].ID); !slices.Equal(got, webhooks) {
				t.Errorf("webhooks = %v, want %v", got, webhooks)
			}
			execution.requireNoSignedLink(t)
		})
	}
}

func TestUploadRunStoresItsWorkflowPostgres(t *testing.T) {
	l := newLifecycle(t)
	version := func() (hash string) {
		t.Helper()
		// Each upload here has the same run ID.
		mustExec(t, l.db, `DELETE FROM agent_graph_runs`)
		l.start("process-document-upload", uploadEvent()).finish(t)
		var run struct{ Hash, Entry, Model string }
		if err := l.db.Raw(`SELECT graph_snapshot_hash AS hash,
				graph_snapshot #>> '{agent_graph,entry_node}' AS entry,
				graph_snapshot #>> '{nodes,0,model,name}' AS model
			FROM agent_graph_runs`).Scan(&run).Error; err != nil {
			t.Fatal(err)
		}
		if len(run.Hash) != 64 || run.Entry != "describe" || run.Model != "test-model" {
			t.Fatalf("run = %+v, want its hash, its first step and the model", run)
		}
		return run.Hash
	}

	first := version()
	if again := version(); again != first {
		t.Errorf("hash = %s, want the %s of the same workflow", again, first)
	}
	mustExec(t, l.db, `UPDATE agent_graph_nodes SET config = config || '{"max_iterations": 3}' WHERE node_key = 'describe'`)
	if edited := version(); edited == first {
		t.Error("an edited workflow has the hash of the one before it")
	}
}

func TestStepThatFailsForGoodClosesTheRunPostgres(t *testing.T) {
	for _, name := range []string{"process-document-upload", "workflow-execute"} {
		t.Run(name, func(t *testing.T) {
			l := newLifecycle(t)
			event := uploadEvent()
			if name == "workflow-execute" {
				event = executeEvent(l.acceptRun(t, "queued", "1 minute"))
			}
			execution := l.start(name, event)
			execution.kill(t, "summarize")
			// All attempts are used up: Inngest hands the step's error to the function.
			execution.failNextStep(t, "run-graph")
			if response := execution.finish(t); response.Code == http.StatusOK {
				t.Errorf("the function must fail, got %s", response.Body)
			}

			runs := l.runs(t)
			if len(runs) != 1 || runs[0].Status != "failed" || runs[0].Error == nil || !strings.Contains(*runs[0].Error, "the agents went away") {
				t.Fatalf("want one failed run with the step's error, got %+v", runs)
			}
			if name == "workflow-execute" {
				if got := l.webhooks(t, runs[0].ID); !slices.Equal(got, []string{"workflow.failed"}) {
					t.Errorf("webhooks = %v, want one workflow.failed", got)
				}
			}
		})
	}
}

// A repeat cannot bring back a missing setting, so the run fails at once and says why.
func TestWorkflowThatCannotBeBuiltIsAFailedRunPostgres(t *testing.T) {
	for name, webhooks := range map[string][]string{
		"process-document-upload": nil, // Upload runs have no service key, so no webhook.
		"workflow-execute":        {"workflow.failed"},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLifecycle(t)
			t.Setenv("OPENAI_API_KEY", "")
			event := uploadEvent()
			if name == "workflow-execute" {
				event = executeEvent(l.acceptRun(t, "queued", "1 minute"))
			}
			execution := l.start(name, event)
			response := execution.finish(t)
			if response.Code == http.StatusOK {
				t.Errorf("the function must fail, got %s", response.Body)
			}
			if execution.repeats != 0 || len(l.modelCalls) != 0 {
				t.Errorf("want no repeats and no model calls, got %d and %v", execution.repeats, l.modelCalls)
			}

			runs := l.runs(t)
			if len(runs) != 1 || runs[0].Status != "failed" || runs[0].Error == nil {
				t.Fatalf("want one failed run with an error, got %+v; the function returned %s", runs, response.Body)
			}
			if want := "the workflow cannot be built: model OPENAI/test-model: OPENAI_API_KEY not set"; *runs[0].Error != want {
				t.Errorf("error = %q, want %q", *runs[0].Error, want)
			}
			if got := l.webhooks(t, runs[0].ID); !slices.Equal(got, webhooks) {
				t.Errorf("webhooks = %v, want %v", got, webhooks)
			}
		})
	}
}

func TestStepThatUsesUpItsAttemptsClosesTheRunPostgres(t *testing.T) {
	l := newLifecycle(t)
	runID := l.acceptRun(t, "queued", "1 minute")
	// Each attempt of run-graph fails before it calls a model.
	mustExec(t, l.db, "ALTER TABLE agent_graph_run_steps RENAME TO unreadable_steps")
	if response := l.start("workflow-execute", executeEvent(runID)).finish(t); response.Code == http.StatusOK {
		t.Errorf("the function must fail, got %s", response.Body)
	}
	if runs := l.runs(t); len(runs) != 1 || runs[0].Status != "failed" || len(l.modelCalls) != 0 {
		t.Fatalf("want one failed run without model calls, got %+v and %v", runs, l.modelCalls)
	}
	if got := l.webhooks(t, runID); !slices.Equal(got, []string{"workflow.failed"}) {
		t.Errorf("webhooks = %v, want one workflow.failed", got)
	}
}

// When the agents die in every attempt, Inngest fails the function without
// handing the error back to it, and only reports that with an event.
func TestAgentsThatDieInEachAttemptCloseTheRunPostgres(t *testing.T) {
	for _, name := range []string{"process-document-upload", "workflow-execute"} {
		t.Run(name, func(t *testing.T) {
			l := newLifecycle(t)
			event := uploadEvent()
			if name == "workflow-execute" {
				event = executeEvent(l.acceptRun(t, "queued", "1 minute"))
			}
			execution := l.start(name, event)
			for range 3 {
				execution.kill(t, "summarize")
			}
			if want := []string{"describe", "summarize", "summarize", "summarize"}; !slices.Equal(l.modelCalls, want) {
				t.Errorf("model calls = %v, want %v", l.modelCalls, want)
			}
			failed := map[string]any{"name": "inngest/function.failed", "data": map[string]any{
				"function_id": "lifecycle-" + name, "run_id": inngestRunID, "event": event,
				"error": map[string]any{"name": "Error", "message": "EOF writing request to SDK"},
			}}
			for range 2 {
				if response := l.start("close-failed-run", failed).finish(t); response.Code != http.StatusOK {
					t.Fatalf("nothing closed the run: %d %s", response.Code, response.Body)
				}
			}
			runs := l.runs(t)
			if len(runs) != 1 || runs[0].Status != "failed" || runs[0].Error == nil || *runs[0].Error != "the agents stopped before the run finished" {
				t.Fatalf("want one failed run with a plain error, got %+v", runs)
			}
			if steps, want := l.recordedSteps(t, runs[0].ID), []string{"1 describe finished", "2 summarize open"}; !slices.Equal(steps, want) {
				t.Errorf("steps = %q, want %q", steps, want)
			}
			if name == "workflow-execute" {
				if got := l.webhooks(t, runs[0].ID); !slices.Equal(got, []string{"workflow.failed"}) {
					t.Errorf("webhooks = %v, want one workflow.failed", got)
				}
			}
		})
	}
}

func TestSweeperFailsStaleRunsPostgres(t *testing.T) {
	l := newLifecycle(t)
	lost := l.acceptRun(t, "queued", "3 hours")
	dead := l.acceptRun(t, "running", "3 hours")
	waiting := l.acceptRun(t, "queued", "1 hour")
	working := l.acceptRun(t, "running", "1 hour")
	// This run waited 3 hours for its slot and started a moment ago.
	startedLate := l.acceptRun(t, "running", "3 hours")
	mustExec(t, l.db, "UPDATE agent_graph_runs SET running_at = now() - interval '1 minute' WHERE id = ?", startedLate)

	for range 2 {
		if response := l.start("fail-stale-runs", map[string]any{"name": "inngest/scheduled.timer", "data": map[string]any{}}).finish(t); response.Code != http.StatusOK {
			t.Fatalf("no sweeper closed the stale runs: %d %s", response.Code, response.Body)
		}
	}

	statuses := map[string]string{}
	for _, run := range l.runs(t) {
		statuses[run.ID] = run.Status
	}
	for id, want := range map[string]string{lost: "failed", dead: "failed", waiting: "queued", working: "running", startedLate: "running"} {
		if statuses[id] != want {
			t.Errorf("run %s is %s, want %s", id, statuses[id], want)
		}
	}
	for _, id := range []string{lost, dead} {
		if got := l.webhooks(t, id); !slices.Equal(got, []string{"workflow.failed"}) {
			t.Errorf("webhooks of %s = %v, want one workflow.failed", id, got)
		}
	}

	// The event of a closed run can still arrive. It must not start paid work.
	if response := l.start("workflow-execute", executeEvent(lost)).finish(t); response.Code == http.StatusOK || len(l.modelCalls) != 0 {
		t.Errorf("a closed run was executed: %d, model calls %v", response.Code, l.modelCalls)
	}
	// Inngest drops a repeated event ID, so equal IDs are one request.
	requests := map[any]bool{}
	for _, event := range l.events {
		requests[event["id"]] = true
	}
	if len(requests) != 2 {
		t.Errorf("want one delivery request per closed run, got %v", l.events)
	}
}

// failNextStep stores a permanent error as the result of the step that the
// function would run next.
func (e *execution) failNextStep(t *testing.T, name string) {
	t.Helper()
	// Inngest names a step by the SHA-1 of its ID.
	e.steps[fmt.Sprintf("%x", sha1.Sum([]byte(name)))] = json.RawMessage(`{"error":{"name":"Step failed","message":"the agents went away","data":null}}`)
}
