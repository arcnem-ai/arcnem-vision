package clients

import (
	"context"
	"net/http"
	"sync"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type mcpSessionsKey struct{}

// ContextWithMCPSession lets the tool calls of one run share an MCP session. The
// first call opens it. The caller closes it when the run has ended.
func ContextWithMCPSession(ctx context.Context) (context.Context, func()) {
	sessions := &mcpSessions{}
	return context.WithValue(ctx, mcpSessionsKey{}, sessions), sessions.close
}

// mcpSessions holds the session that new calls use and all that were opened.
type mcpSessions struct {
	mu      sync.Mutex
	current *mcp.ClientSession
	opened  []*mcp.ClientSession
}

func (s *mcpSessions) get(ctx context.Context, client *MCPClient) (*mcp.ClientSession, error) {
	// The lock covers the connection, so parallel nodes open one session.
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current != nil {
		return s.current, nil
	}
	session, err := client.client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: client.endpoint,
		HTTPClient: &http.Client{
			Transport: mcpTransport{token: client.token},
			// The token is for this address only.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil)
	if err != nil {
		return nil, err
	}
	s.current = session
	s.opened = append(s.opened, session)
	return session, nil
}

// retire makes the next call open a new session, because a failed call can leave
// its session broken. Parallel calls may still use the old one, so it stays open
// until the run ends.
func (s *mcpSessions) retire(session *mcp.ClientSession) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current == session {
		s.current = nil
	}
}

func (s *mcpSessions) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.current = nil
	for _, session := range s.opened {
		_ = session.Close()
	}
	s.opened = nil
}
