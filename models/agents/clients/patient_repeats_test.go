package clients

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
	"github.com/arcnem-ai/arcnem-vision/models/shared/providers"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/tmc/langchaingo/llms"
	"gorm.io/gorm"
	gormtests "gorm.io/gorm/utils/tests"
)

// The waits between attempts are tested in shared/retry.
func TestMain(m *testing.M) {
	providerRetry.Delay = time.Millisecond
	os.Exit(m.Run())
}

// limitedOnce answers the first request with a 429 that asks for the given wait,
// and the later ones with the reply. It records when each request arrived.
func limitedOnce(t *testing.T, retryAfter string, limited string, reply string) (string, *[]time.Time) {
	t.Helper()
	arrivals := &[]time.Time{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		*arrivals = append(*arrivals, time.Now())
		w.Header().Set("Content-Type", "application/json")
		if len(*arrivals) == 1 {
			if retryAfter != "" {
				w.Header().Set("Retry-After", retryAfter)
			}
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, limited)
			return
		}
		_, _ = io.WriteString(w, reply)
	}))
	t.Cleanup(server.Close)
	return server.URL, arrivals
}

const limitedBody = `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`

func TestEveryProviderWaitsAsLongAsARateLimitAsks(t *testing.T) {
	forEachProvider(t, func(t *testing.T, fixture providerFixture) {
		t.Setenv(fixture.keySetting, contractKey)
		url, arrivals := limitedOnce(t, "1", limitedBody, fixture.text)
		client, err := NewModelClientAt(fixture.provider, "test-model", url)
		if err != nil {
			t.Fatal(err)
		}
		model := WithProviderRetry(client.(llms.Model), "worker", fixture.provider, "test-model")
		response, err := model.GenerateContent(context.Background(), []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "total?")})
		if err != nil {
			t.Fatalf("after %d requests: %v", len(*arrivals), err)
		}
		if got := response.Choices[0].Content; got != "The total is 42." {
			t.Errorf("got %q", got)
		}
		if waited := (*arrivals)[1].Sub((*arrivals)[0]); waited < time.Second {
			t.Errorf("repeated after %s, the provider asked for 1s", waited)
		}
	})
}

func TestNoProviderIsAskedAgainWhenTheWaitDoesNotHelp(t *testing.T) {
	const googleWait = `{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"3600.5s"}]}}`
	const noCredit = `{"error":{"code":"insufficient_quota","type":"insufficient_quota","message":"private"}}`
	google, openAI := enums.ModelProviderGoogle, enums.ModelProviderOpenAI
	type limitCase struct{ name, provider, retryAfter, body string }
	cases := []limitCase{
		{"Google asks in the body", google, "", googleWait},
		{"no credit", openAI, "", noCredit},
	}
	for _, provider := range []string{openAI, enums.ModelProviderAnthropic, enums.ModelProviderOpenRouter, google, enums.ModelProviderTypeSafe} {
		cases = append(cases, limitCase{provider + " asks for an hour", provider, "3600", limitedBody})
	}
	deciders := map[string][2]string{
		openAI:                      {"gpt-6-luna", `{"decision_adapter":"openai_decisions"}`},
		google:                      {testGeminiDecider, testGeminiDeciderConfig},
		enums.ModelProviderTypeSafe: {testJevModel, testJevConfig},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(providers.KeySettings[tc.provider], contractKey)
			check := func(err error, arrivals *[]time.Time) {
				t.Helper()
				if err == nil || err.Error() != "provider request failed (status=429)" || len(*arrivals) != 1 {
					t.Errorf("got %v after %d requests", err, len(*arrivals))
				}
			}
			if tc.provider != enums.ModelProviderTypeSafe {
				url, arrivals := limitedOnce(t, tc.retryAfter, tc.body, "{}")
				client, err := NewModelClientAt(tc.provider, "test-model", url)
				if err != nil {
					t.Fatal(err)
				}
				_, err = WithProviderRetry(client.(llms.Model), "worker", tc.provider, "test-model").
					GenerateContent(context.Background(), []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "total?")})
				check(err, arrivals)
			}
			if model, ok := deciders[tc.provider]; ok {
				url, arrivals := limitedOnce(t, tc.retryAfter, tc.body, "{}")
				decider, err := NewDeciderAt(tc.provider, model[0], model[1], url)
				if err != nil {
					t.Fatal(err)
				}
				_, err = WithDeciderRetry(decider, "gate", tc.provider, model[0]).
					Decide(context.Background(), DecisionRequest{Text: "text", Questions: testDecisionQuestions()})
				check(err, arrivals)
			}
		})
	}
}

// testMCPClient returns a client for the handler and a context in which the
// workflow may call create_document_description on "document".
func testMCPClient(t *testing.T, handler http.Handler) (*MCPClient, context.Context) {
	t.Helper()
	db, err := gorm.Open(gormtests.DummyDialector{}, &gorm.Config{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Callback().Query().Replace("gorm:query", func(tx *gorm.DB) {
		*tx.Statement.Dest.(*[]authorizedMCPDocument) = []authorizedMCPDocument{{DocumentID: "document"}}
	}); err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(handler)
	t.Cleanup(httpServer.Close)
	t.Setenv("MCP_SERVER_URL", httpServer.URL)
	t.Setenv("MCP_INTERNAL_TOKEN", "test-token-test-token-test-token-1")
	client, err := NewMCPClient()
	if err != nil {
		t.Fatal(err)
	}
	client.retry.Delay = time.Millisecond
	return client, ContextWithMCPExecutionScope(context.Background(), db, nil, "org", "project", []string{"document"})
}

// describeServer is an MCP service whose description tool runs onCall.
func describeServer(onCall func()) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "repeat-test", Version: "1"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "create_document_description"}, func(context.Context, *mcp.CallToolRequest, map[string]any) (*mcp.CallToolResult, map[string]any, error) {
		onCall()
		return nil, map[string]any{}, nil
	})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true})
}

func TestToolCallSurvivesARestartOfTheMCPService(t *testing.T) {
	t.Run("away before the call", func(t *testing.T) {
		var calls atomic.Int32
		requests := 0
		service := describeServer(func() { calls.Add(1) })
		client, ctx := testMCPClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// A proxy answers for the service until the new one listens.
			if requests++; requests <= 2 {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			service.ServeHTTP(w, r)
		}))
		if _, err := client.CallTool(ContextWithRunStep(ctx, RunStep{ID: "step-1"}), "create_document_description", map[string]any{"document_id": "document"}); err != nil || calls.Load() != 1 {
			t.Fatalf("got %v after %d calls", err, calls.Load())
		}
	})
	t.Run("gone during the call", func(t *testing.T) {
		var calls atomic.Int32
		var service *httptest.Server
		handler := describeServer(func() {
			if calls.Add(1) == 1 {
				service.CloseClientConnections()
			}
		})
		client, ctx := testMCPClient(t, handler)
		service = httptest.NewServer(handler)
		defer service.Close()
		client.endpoint = service.URL
		if _, err := client.CallTool(ContextWithRunStep(ctx, RunStep{ID: "step-1"}), "create_document_description", map[string]any{"document_id": "document"}); err != nil || calls.Load() != 2 {
			t.Fatalf("got %v after %d calls", err, calls.Load())
		}
	})
}

func TestToolCallIsRepeatedWhenItsAnswerBreaksOff(t *testing.T) {
	var calls atomic.Int32
	service := describeServer(func() { calls.Add(1) })
	cut := false
	client, ctx := testMCPClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		if !cut && bytes.Contains(body, []byte(`"tools/call"`)) {
			cut = true
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			panic(http.ErrAbortHandler)
		}
		service.ServeHTTP(w, r)
	}))
	if _, err := client.CallTool(ContextWithRunStep(ctx, RunStep{ID: "step-1"}), "create_document_description", map[string]any{"document_id": "document"}); err != nil || !cut || calls.Load() != 1 {
		t.Fatalf("got %v after %d calls", err, calls.Load())
	}
}

func TestToolCallsThatAreNotRepeated(t *testing.T) {
	call := func(t *testing.T, client *MCPClient, ctx context.Context) error {
		t.Helper()
		_, err := client.CallTool(ctx, "create_document_description", map[string]any{"document_id": "document"})
		return err
	}
	t.Run("sent without a key", func(t *testing.T) {
		var calls atomic.Int32
		var service *httptest.Server
		handler := describeServer(func() {
			calls.Add(1)
			service.CloseClientConnections()
		})
		client, ctx := testMCPClient(t, handler)
		service = httptest.NewServer(handler)
		defer service.Close()
		client.endpoint = service.URL
		if err := call(t, client, ctx); err == nil || calls.Load() != 1 {
			t.Errorf("got %v after %d calls", err, calls.Load())
		}
	})
	t.Run("refused by the service", func(t *testing.T) {
		requests := 0
		client, ctx := testMCPClient(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			requests++
			w.WriteHeader(http.StatusUnauthorized)
		}))
		err := call(t, client, ContextWithRunStep(ctx, RunStep{ID: "step-1"}))
		// The SDK greets twice, in its new and its old way.
		if err == nil || requests > 2 {
			t.Errorf("got %v after %d requests", err, requests)
		}
	})
	t.Run("no answer", func(t *testing.T) {
		release := make(chan struct{})
		client, ctx := testMCPClient(t, describeServer(func() { <-release }))
		defer close(release)
		client.callTimeLimit = 300 * time.Millisecond
		start := time.Now()
		err := call(t, client, ContextWithRunStep(ctx, RunStep{ID: "step-1"}))
		if err == nil || !strings.Contains(err.Error(), "did not answer within 300ms") || time.Since(start) > 3*time.Second {
			t.Errorf("got %v after %s", err, time.Since(start))
		}
	})
	t.Run("no greeting", func(t *testing.T) {
		release := make(chan struct{})
		client, ctx := testMCPClient(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
		defer close(release)
		client.callTimeLimit = 300 * time.Millisecond
		// The SDK first tries for 5 seconds to tell the service that it gave up.
		start := time.Now()
		err := call(t, client, ContextWithRunStep(ctx, RunStep{ID: "step-1"}))
		if err == nil || !strings.Contains(err.Error(), "did not answer within 300ms") || time.Since(start) > 8*time.Second {
			t.Errorf("got %v after %s", err, time.Since(start))
		}
	})
}
