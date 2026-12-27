package graphs

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
	gormtests "gorm.io/gorm/utils/tests"
)

// toolService is an MCP service that keeps the methods it was asked for.
type toolService struct {
	mu      sync.Mutex
	methods []string
	// refuse answers the next tool call with this HTTP status.
	refuse int
}

func (s *toolService) count(method string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(slices.DeleteFunc(slices.Clone(s.methods), func(m string) bool { return m != method }))
}

func (s *toolService) start(t *testing.T) *clients.MCPClient {
	t.Helper()
	server := mcp.NewServer(&mcp.Implementation{Name: "session-test", Version: "1"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "create_document_description"}, func(context.Context, *mcp.CallToolRequest, map[string]any) (*mcp.CallToolResult, map[string]any, error) {
		return nil, map[string]any{"saved": true}, nil
	})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true})
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		var message struct {
			Method string `json:"method"`
		}
		_ = json.Unmarshal(body, &message)
		s.mu.Lock()
		s.methods = append(s.methods, message.Method)
		refuse := 0
		if message.Method == "tools/call" {
			refuse, s.refuse = s.refuse, 0
		}
		s.mu.Unlock()
		if refuse != 0 {
			w.WriteHeader(refuse)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(httpServer.Close)
	t.Setenv("MCP_SERVER_URL", httpServer.URL)
	t.Setenv("MCP_INTERNAL_TOKEN", "test-token-test-token-test-token-1")
	client, err := clients.NewMCPClient()
	if err != nil {
		t.Fatal(err)
	}
	return client
}

// toolScope allows the calls on one document.
func toolScope(t *testing.T) context.Context {
	t.Helper()
	return documentScope(t, nil)
}

// imageRun is a run on one picture that the server at storageURL returns. It
// also returns the picture's link as the run's state holds it.
func imageRun(t *testing.T, storageURL string) (context.Context, string) {
	t.Helper()
	for key, value := range map[string]string{
		"S3_ACCESS_KEY_ID": "test", "S3_SECRET_ACCESS_KEY": "test", "S3_BUCKET": "bucket",
		"S3_ENDPOINT": storageURL, "S3_REGION": "auto", "S3_USE_PATH_STYLE": "true",
	} {
		t.Setenv(key, value)
	}
	s3Client, err := clients.NewS3Client(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return documentScope(t, s3Client), storageURL + "/bucket/photo.jpg?" + testSignature
}

// scopeReads counts how often a run's documents were loaded.
var scopeReads atomic.Int32

func documentScope(t *testing.T, s3Client *clients.S3Client) context.Context {
	t.Helper()
	db, err := gorm.Open(gormtests.DummyDialector{}, &gorm.Config{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Query().Replace("gorm:query", func(tx *gorm.DB) {
		scopeReads.Add(1)
		rows := reflect.ValueOf(tx.Statement.Dest).Elem()
		row := reflect.New(rows.Type().Elem()).Elem()
		row.FieldByName("DocumentID").SetString("document")
		row.FieldByName("Bucket").SetString("bucket")
		row.FieldByName("ObjectKey").SetString("photo.jpg")
		rows.Set(reflect.Append(rows, row))
	}); err != nil {
		t.Fatal(err)
	}
	return clients.ContextWithMCPExecutionScope(context.Background(), db, s3Client, "org", "project", []string{"document"})
}

func toolSnapshot(edges ...[2]string) *Snapshot {
	snapshot := &Snapshot{AgentGraph: &dbmodels.AgentGraph{EntryNode: edges[0][0]}}
	seen := map[string]bool{"END": true}
	for _, edge := range edges {
		snapshot.Edges = append(snapshot.Edges, &dbmodels.AgentGraphEdge{FromNode: edge[0], ToNode: edge[1]})
		for _, key := range edge {
			if seen[key] {
				continue
			}
			seen[key] = true
			snapshot.Nodes = append(snapshot.Nodes, &SnapshotNode{
				Node: &dbmodels.AgentGraphNode{NodeKey: key, NodeType: "tool", Config: "{}"},
				Tools: []*dbmodels.Tool{{
					Name:         "create_document_description",
					InputSchema:  `{"type":"object","properties":{"document_id":{"type":"string"}}}`,
					OutputSchema: `{"type":"object","properties":{"saved":{"type":"boolean"}}}`,
				}},
			})
		}
	}
	return snapshot
}

func TestARunOpensOneMCPSession(t *testing.T) {
	service := &toolService{}
	runnable, err := BuildGraph(toolSnapshot([2]string{"first", "left"}, [2]string{"first", "right"}, [2]string{"left", "END"}, [2]string{"right", "END"}), service.start(t))
	if err != nil {
		t.Fatal(err)
	}
	for run := 1; run <= 2; run++ {
		outcome, err := InvokeRun(toolScope(t), runnable, newTestTracker(t, recordedSteps{}, time.Minute), map[string]any{"document_id": "document"})
		if err != nil || outcome.Status != "completed" {
			t.Fatalf("InvokeRun = %+v, %v", outcome, err)
		}
		if calls := service.count("tools/call"); calls != 3*run {
			t.Fatalf("%d tool calls after run %d, want %d", calls, run, 3*run)
		}
		if sessions := service.count("server/discover"); sessions != run {
			t.Fatalf("%d MCP sessions after run %d, want %d: %q", sessions, run, run, service.methods)
		}
	}
}

// A refused call can break its session.
func TestAFailedMCPCallDoesNotBreakTheNextOne(t *testing.T) {
	service := &toolService{refuse: http.StatusInternalServerError}
	client := service.start(t)
	ctx, closeSession := clients.ContextWithMCPSession(toolScope(t))
	defer closeSession()
	call := func() error {
		// The context of a node ends with the node; the session must outlive it.
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		_, err := client.CallTool(ctx, "create_document_description", map[string]any{"document_id": "document"})
		return err
	}
	if err := call(); err == nil {
		t.Fatal("the refused call succeeded")
	}
	for range 2 {
		if err := call(); err != nil {
			t.Fatalf("a call after the failed one: %v", err)
		}
	}
	if sessions := service.count("server/discover"); sessions != 2 {
		t.Fatalf("%d MCP sessions, want 2", sessions)
	}
}
