package clients

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"os"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type MCPClient struct {
	client   *mcp.Client
	endpoint string
}

// mcpClientVersion is the Arcnem Vision release; it must match "version" in
// server/package.json, which a server test checks.
const mcpClientVersion = "0.3.0"

func NewMCPClient() (*MCPClient, error) {
	endpoint := os.Getenv("MCP_SERVER_URL")
	if endpoint == "" {
		return nil, fmt.Errorf("MCP_SERVER_URL not set")
	}

	return &MCPClient{
		client: mcp.NewClient(&mcp.Implementation{
			Name:    "arcnem-vision-agents",
			Version: mcpClientVersion,
		}, nil),
		endpoint: endpoint,
	}, nil
}

// idempotencyKeyMeta is the _meta field with the name of a call. The MCP service
// reads the same field in models/mcp/tools/write_once.go. It is not an argument,
// so a model or a workflow cannot set it.
const idempotencyKeyMeta = "arcnem-vision/idempotency-key"

type stepIDKey struct{}

// ContextWithStepID names the recorded run step that the calls belong to. A
// repeated attempt of the step has the same ID.
func ContextWithStepID(ctx context.Context, stepID string) context.Context {
	return context.WithValue(ctx, stepIDKey{}, stepID)
}

// ToolCallKey names a tool call by its step and arguments, so the MCP service can
// answer a repeat with the result that it stored. It is empty outside a recorded
// step.
func ToolCallKey(ctx context.Context, toolName string, args map[string]any) string {
	stepID, _ := ctx.Value(stepIDKey{}).(string)
	if stepID == "" {
		return ""
	}
	// Each attempt signs a new link to the same image.
	named := maps.Clone(args)
	delete(named, "temp_url")
	encoded, err := json.Marshal([]any{stepID, toolName, named})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

func (m *MCPClient) CallTool(ctx context.Context, toolName string, args map[string]any) (*mcp.CallToolResult, error) {
	args, err := authorizeMCPToolCall(ctx, toolName, args)
	if err != nil {
		return nil, err
	}
	session, err := m.client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: m.endpoint,
	}, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to connect to MCP server at %s: %w", m.endpoint, err)
	}
	defer session.Close()

	params := &mcp.CallToolParams{Name: toolName, Arguments: args}
	if key := ToolCallKey(ctx, toolName, args); key != "" {
		params.Meta = mcp.Meta{idempotencyKeyMeta: key}
	}
	result, callErr := session.CallTool(ctx, params)
	if callErr != nil {
		return nil, fmt.Errorf("MCP call tool %q via %s: %w", toolName, m.endpoint, callErr)
	}
	return result, nil
}
