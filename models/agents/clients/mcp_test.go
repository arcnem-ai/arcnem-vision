package clients

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
	gormtests "gorm.io/gorm/utils/tests"
)

func TestCallToolNamesTheCallByItsStep(t *testing.T) {
	db, err := gorm.Open(gormtests.DummyDialector{}, &gorm.Config{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Query().Replace("gorm:query", func(tx *gorm.DB) {
		*tx.Statement.Dest.(*[]authorizedMCPDocument) = []authorizedMCPDocument{{DocumentID: "document"}}
	}); err != nil {
		t.Fatal(err)
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "key-test", Version: "1"}, nil)
	received := make(chan any, 1)
	mcp.AddTool(server, &mcp.Tool{Name: "create_document_description"}, func(_ context.Context, req *mcp.CallToolRequest, _ map[string]any) (*mcp.CallToolResult, map[string]any, error) {
		received <- req.Params.Meta["arcnem-vision/idempotency-key"]
		return nil, map[string]any{}, nil
	})
	httpServer := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true}))
	defer httpServer.Close()
	client := &MCPClient{client: mcp.NewClient(&mcp.Implementation{Name: "key-client", Version: "1"}, nil), endpoint: httpServer.URL, callTimeLimit: time.Minute}

	scope := ContextWithMCPExecutionScope(context.Background(), db, nil, "org", "project", []string{"document"})
	send := func(ctx context.Context) any {
		t.Helper()
		if _, err := client.CallTool(ctx, "create_document_description", map[string]any{"document_id": "document"}); err != nil {
			t.Fatal(err)
		}
		return <-received
	}
	first, repeat := send(ContextWithStepID(scope, "step-1")), send(ContextWithStepID(scope, "step-1"))
	if first == nil || first != repeat {
		t.Errorf("a repeat has the key %v, want %v", repeat, first)
	}
	if other := send(ContextWithStepID(scope, "step-2")); other == first {
		t.Error("another step has the same key")
	}
	if key := send(scope); key != nil {
		t.Errorf("a call outside a step has the key %v", key)
	}
}

func TestToolCallKeyFollowsTheArguments(t *testing.T) {
	ctx := ContextWithStepID(context.Background(), "step-1")
	key := func(tool, link, prompt string) string {
		return ToolCallKey(ctx, tool, map[string]any{"document_id": "d", "temp_url": link, "input_params": map[string]any{"text_prompt": prompt}})
	}
	want := key("create_document_segmentation", "https://storage.example.com/a?X-Amz-Signature=1", "car")
	if got := key("create_document_segmentation", "https://storage.example.com/a?X-Amz-Signature=2", "car"); got != want {
		t.Error("a new signature changed the key")
	}
	if key("create_document_segmentation", "", "road") == want {
		t.Error("another prompt has the same key")
	}
	if key("create_document_ocr", "", "car") == want {
		t.Error("another tool has the same key")
	}
}
