package server

import (
	"os"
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
}
