package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// An installation may have a chat provider's key only. The tools that need
// another provider report it when they are called, not when the service starts.
func TestToolsRegisterWithoutProviderKeys(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	for name, value := range map[string]string{
		"DATABASE_URL":         databaseURL,
		"OPENAI_API_KEY":       "",
		"REPLICATE_API_TOKEN":  "",
		"GEMINI_API_KEY":       "",
		"S3_ACCESS_KEY_ID":     "test",
		"S3_SECRET_ACCESS_KEY": "test",
		"S3_BUCKET":            "test",
		"S3_ENDPOINT":          "http://127.0.0.1:1",
		"S3_REGION":            "auto",
	} {
		t.Setenv(name, value)
	}

	server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "1.0.0"}, nil)
	if err := registerTools(server); err != nil {
		t.Fatalf("register tools without provider keys: %v", err)
	}

	// The organization comes from the signed value and a picture from its row.
	httpServer := httptest.NewServer(newHandler(server, testToken))
	t.Cleanup(httpServer.Close)
	session, err := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1.0.0"}, nil).Connect(t.Context(), withToken(httpServer.URL), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listed, err := session.ListTools(t.Context(), nil)
	if err != nil || len(listed.Tools) != 10 {
		t.Fatalf("%d tools, %v", len(listed.Tools), err)
	}
	for _, tool := range listed.Tools {
		schema, _ := json.Marshal(tool.InputSchema)
		for _, argument := range []string{"organization", "temp_url"} {
			if strings.Contains(string(schema), argument) {
				t.Errorf("%s takes %s as an argument", tool.Name, argument)
			}
		}
	}
}
