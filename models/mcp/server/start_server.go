package server

import (
	"fmt"
	"log"
	"net/http"
	"os"

	"github.com/arcnem-ai/arcnem-vision/models/mcp/tools"
	"github.com/arcnem-ai/arcnem-vision/models/shared/env"
	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type toolRegistrar func(*mcp.Server) error

func registerTools(server *mcp.Server) error {
	if err := tools.ValidateDocumentSearchConfig(); err != nil {
		return err
	}

	registrars := []toolRegistrar{
		tools.RegisterCreateDocumentDescription,
		tools.RegisterCreateDocumentEmbedding,
		tools.RegisterCreateDocumentOCR,
		tools.RegisterCreateDocumentSegmentation,
		tools.RegisterCreateDescriptionEmbedding,
		tools.RegisterFindSimilarDocuments,
		tools.RegisterFindSimilarDescriptions,
		tools.RegisterSearchDocumentsInScope,
		tools.RegisterBrowseDocumentsInScope,
		tools.RegisterReadDocumentContext,
	}

	for _, register := range registrars {
		if err := register(server); err != nil {
			return err
		}
	}

	return nil
}

// newStreamableHTTPHandler answers only callers that send the internal token.
func newStreamableHTTPHandler(server *mcp.Server, token internalauth.Token) http.Handler {
	return token.Require(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return server
	}, &mcp.StreamableHTTPOptions{Stateless: true}))
}

// newHandler answers /health to everyone and all else only with the token.
func newHandler(server *mcp.Server, token internalauth.Token) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.Handle("/", newStreamableHTTPHandler(server, token))
	return mux
}

// mcpServerVersion is the Arcnem Vision release; it must match "version" in
// server/package.json, which a server test checks.
const mcpServerVersion = "0.3.0"

func StartServer() error {
	if err := env.LoadEnv(); err != nil {
		return fmt.Errorf("load env: %w", err)
	}

	token, err := internalauth.LoadToken()
	if err != nil {
		return err
	}

	server := mcp.NewServer(&mcp.Implementation{Name: "arcnem-vision-mcp", Version: mcpServerVersion}, nil)
	server.AddReceivingMiddleware(tools.WithProviderFailure, tools.WithOrganization(token))
	if err := registerTools(server); err != nil {
		return err
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "3021"
	}
	addr := ":" + port
	log.Printf("MCP streamable HTTP server listening on %s", addr)

	return http.ListenAndServe(addr, newHandler(server, token))
}
