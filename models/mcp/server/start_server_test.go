package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const testToken = internalauth.Token("test-token-test-token-test-token-1")

type tokenTransport struct{}

func (tokenTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	testToken.Authorize(r.Header)
	return http.DefaultTransport.RoundTrip(r)
}

func withToken(endpoint string) *mcp.StreamableClientTransport {
	return &mcp.StreamableClientTransport{Endpoint: endpoint, HTTPClient: &http.Client{Transport: tokenTransport{}}}
}

func TestTheServiceStartsOnlyWithAToken(t *testing.T) {
	t.Setenv("ENVIRONMENT", "test")
	t.Setenv("MCP_INTERNAL_TOKEN", "")
	if err := StartServer(); err == nil || !strings.Contains(err.Error(), "MCP_INTERNAL_TOKEN") {
		t.Fatalf("got %v, want an error that names the setting", err)
	}
}

func TestOnlyHealthAnswersWithoutTheToken(t *testing.T) {
	server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "1.0.0"}, nil)
	httpServer := httptest.NewServer(newHandler(server, testToken))
	t.Cleanup(httpServer.Close)
	for path, want := range map[string]int{"/health": http.StatusOK, "/": http.StatusUnauthorized, "/mcp": http.StatusUnauthorized} {
		response, err := http.Post(httpServer.URL+path, "application/json", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != want {
			t.Errorf("%s: status %d, want %d", path, response.StatusCode, want)
		}
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1.0.0"}, nil).
		Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: httpServer.URL}, nil)
	if err == nil {
		session.Close()
		t.Error("a client without the token was connected")
	}
}

func TestStreamableHTTPHandlerSupportsModernAndLegacyProtocols(t *testing.T) {
	server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "1.0.0"}, nil)
	httpServer := httptest.NewServer(newStreamableHTTPHandler(server, testToken))
	t.Cleanup(httpServer.Close)

	t.Run("modern", func(t *testing.T) {
		ctx := context.Background()
		client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1.0.0"}, nil)
		session, err := client.Connect(ctx, withToken(httpServer.URL), nil)
		if err != nil {
			t.Fatal(err)
		}
		defer session.Close()

		if got := session.InitializeResult().ProtocolVersion; got != "2026-07-28" {
			t.Fatalf("protocol version = %q, want 2026-07-28", got)
		}
		if _, err := session.ListTools(ctx, &mcp.ListToolsParams{}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("legacy", func(t *testing.T) {
		body := strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"legacy-test","version":"1.0.0"}}}`)
		req, err := http.NewRequest(http.MethodPost, httpServer.URL, body)
		if err != nil {
			t.Fatal(err)
		}
		testToken.Authorize(req.Header)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
	})
}
