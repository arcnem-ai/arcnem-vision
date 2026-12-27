package clients

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/shared/internalauth"
	"github.com/arcnem-ai/arcnem-vision/models/shared/retry"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type MCPClient struct {
	client   *mcp.Client
	endpoint string
	token    internalauth.Token
	// callTimeLimit is how long one tool call may take, with its repeats.
	callTimeLimit time.Duration
	retry         retry.Policy
}

// mcpCallTimeLimit leaves room for what a tool does: download the image, run an
// image model with its repeats (maxCallTimeout in models/mcp/inference/call.go is
// the longest) and store the result.
const mcpCallTimeLimit = 10 * time.Minute

// mcpClientVersion is the Arcnem Vision release; it must match "version" in
// server/package.json, which a server test checks.
const mcpClientVersion = "0.3.0"

func NewMCPClient() (*MCPClient, error) {
	endpoint := os.Getenv("MCP_SERVER_URL")
	if endpoint == "" {
		return nil, fmt.Errorf("MCP_SERVER_URL not set")
	}
	token, err := internalauth.LoadToken()
	if err != nil {
		return nil, err
	}

	return &MCPClient{
		client: mcp.NewClient(&mcp.Implementation{
			Name:    "arcnem-vision-agents",
			Version: mcpClientVersion,
		}, nil),
		endpoint:      endpoint,
		token:         token,
		callTimeLimit: mcpCallTimeLimit,
		retry:         retry.Default,
	}, nil
}

// mcpUnavailableError is an answer that did not come from a tool: the service is
// starting, or a proxy speaks for it. The MCP SDK drops the status and headers.
type mcpUnavailableError struct {
	status     int
	retryAfter time.Duration
}

func (e *mcpUnavailableError) Error() string {
	return fmt.Sprintf("the MCP service is not available (status=%d)", e.status)
}

// mcpTransport sends the internal token with every request.
type mcpTransport struct {
	token internalauth.Token
}

func (t mcpTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	t.token.Authorize(request.Header)
	response, err := http.DefaultTransport.RoundTrip(request)
	if err != nil || !retry.TransientStatus(response.StatusCode) {
		return response, err
	}
	response.Body.Close()
	return nil, &mcpUnavailableError{status: response.StatusCode, retryAfter: retry.After(response.Header)}
}

// idempotencyKeyMeta is the _meta field with the name of a call. The MCP service
// reads the same field in models/mcp/tools/write_once.go. It is not an argument,
// so a model or a workflow cannot set it.
const idempotencyKeyMeta = "arcnem-vision/idempotency-key"

// runStepMeta is the _meta field with the RunStep of a call. The MCP service reads
// it in models/mcp/tools/record_model_call.go.
const runStepMeta = "arcnem-vision/run-step"

// RunStep is the recorded run step that a tool call belongs to.
type RunStep struct {
	// ID stays the same when the step is repeated.
	ID      string `json:"-"`
	RunID   string `json:"run_id"`
	NodeKey string `json:"node_key"`
	Order   int32  `json:"step_order"`
}

type runStepKey struct{}

// ContextWithRunStep says which run step the calls belong to.
func ContextWithRunStep(ctx context.Context, step RunStep) context.Context {
	return context.WithValue(ctx, runStepKey{}, step)
}

// ToolCallKey names a tool call by its step and arguments, so the MCP service can
// answer a repeat with the result that it stored. It is empty outside a recorded
// step.
func ToolCallKey(ctx context.Context, toolName string, args map[string]any) string {
	step, _ := ctx.Value(runStepKey{}).(RunStep)
	if step.ID == "" {
		return ""
	}
	encoded, err := json.Marshal([]any{step.ID, toolName, args})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

// CallTool calls a tool of the MCP service. While the service cannot be reached,
// for example because a deploy restarts it, the call is repeated.
func (m *MCPClient) CallTool(ctx context.Context, toolName string, args map[string]any) (*mcp.CallToolResult, error) {
	args, organizationID, err := authorizeMCPToolCall(ctx, toolName, args)
	if err != nil {
		return nil, err
	}
	params := &mcp.CallToolParams{Name: toolName, Arguments: args, Meta: mcp.Meta{
		internalauth.OrganizationMeta: m.token.SignOrganization(organizationID),
	}}
	key := ToolCallKey(ctx, toolName, args)
	if key != "" {
		params.Meta[idempotencyKeyMeta] = key
		params.Meta[runStepMeta] = ctx.Value(runStepKey{})
	}

	sessions, shared := ctx.Value(mcpSessionsKey{}).(*mcpSessions)
	if !shared {
		sessions = &mcpSessions{}
		defer sessions.close()
	}
	callCtx, cancel := context.WithTimeout(ctx, m.callTimeLimit)
	defer cancel()
	for attempt := 1; ; attempt++ {
		result, sent, err := m.callOnce(callCtx, sessions, params)
		if err == nil {
			return result, nil
		}
		if callCtx.Err() != nil {
			if ctx.Err() == nil {
				return nil, fmt.Errorf("MCP tool %q did not answer within %s", toolName, m.callTimeLimit)
			}
			return nil, err
		}
		var unavailable *mcpUnavailableError
		var asked time.Duration
		if errors.As(err, &unavailable) {
			asked = unavailable.retryAfter
		} else if !mcpConnectionFailed(err) {
			return nil, err
		}
		// Once the call was sent, the service may have done the work. Only a call
		// with a key is safe to repeat, because the service stores its result once.
		if (sent && key == "") || !m.retry.Wait(callCtx, attempt, asked) {
			return nil, err
		}
		log.Printf("mcp call repeated tool=%s attempt=%d err=%v", toolName, attempt, err)
	}
}

// mcpConnectionFailed says that the service was not reached or that it went away
// before it answered. For an answer that ends early, the SDK only has a text.
func mcpConnectionFailed(err error) bool {
	return retry.ConnectionFailed(err) || errors.Is(err, mcp.ErrConnectionClosed) ||
		strings.Contains(err.Error(), "request terminated without response")
}

// callOnce also returns whether the call itself was sent, and not only the
// greeting before it. A failed call retires its session, so a repeat opens a new one.
func (m *MCPClient) callOnce(ctx context.Context, sessions *mcpSessions, params *mcp.CallToolParams) (result *mcp.CallToolResult, sent bool, err error) {
	session, err := sessions.get(ctx, m)
	if err != nil {
		return nil, false, fmt.Errorf("failed to connect to MCP server at %s: %w", m.endpoint, err)
	}

	result, err = session.CallTool(ctx, params)
	if err != nil {
		sessions.retire(session)
		// An open session needs no greeting, so the call itself finds out that
		// nothing listens. It was not sent then.
		var opErr *net.OpError
		sent = !errors.As(err, &opErr) || opErr.Op != "dial"
		return nil, sent, fmt.Errorf("MCP call tool %q via %s: %w", params.Name, m.endpoint, err)
	}
	return result, true, nil
}
