package clients

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// The MCP service goes away in the middle of a run, as it does in a deploy.
func TestARunContinuesOnANewSessionAfterTheMCPServiceWasAway(t *testing.T) {
	for _, tc := range []struct {
		name   string
		stepID string
		// refused is how many requests a proxy answers for the service. With 0,
		// nothing listens at the old address and the service is at a new one.
		refused int32
		// gone ends the session first, so the proxy refuses the new greeting.
		gone bool
	}{
		{name: "a proxy refuses the call", stepID: "step-2", refused: 1},
		{name: "nothing listens", stepID: "step-2"},
		// Nothing was sent, so a call without a key is safe to repeat too.
		{name: "nothing listens for a call without a key"},
		// The SDK greets twice, in its new and its old way.
		{name: "the greeting of a call without a key is refused", refused: 2, gone: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls, greetings, refuse atomic.Int32
			service := describeServer(func() { calls.Add(1) })
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if refuse.Add(-1) >= 0 {
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				body, _ := io.ReadAll(r.Body)
				r.Body = io.NopCloser(bytes.NewReader(body))
				if bytes.Contains(body, []byte(`"server/discover"`)) {
					greetings.Add(1)
				}
				service.ServeHTTP(w, r)
			})
			client, ctx := testMCPClient(t, handler)
			old := httptest.NewServer(handler)
			defer old.Close()
			next := client.endpoint
			client.endpoint = old.URL
			ctx, closeSession := ContextWithMCPSession(ctx)
			defer closeSession()
			call := func(stepID string) {
				t.Helper()
				if _, err := client.CallTool(ContextWithRunStep(ctx, RunStep{ID: stepID}), "create_document_description", map[string]any{"document_id": "document"}); err != nil {
					t.Fatalf("after %d calls and %d sessions: %v", calls.Load(), greetings.Load(), err)
				}
			}

			call("step-1")
			if tc.gone {
				sessions := ctx.Value(mcpSessionsKey{}).(*mcpSessions)
				sessions.retire(sessions.current)
			}
			if tc.refused == 0 {
				old.Close()
				http.DefaultTransport.(*http.Transport).CloseIdleConnections()
				client.endpoint = next
			}
			refuse.Store(tc.refused)
			call(tc.stepID)
			call("step-3")
			if calls.Load() != 3 || greetings.Load() != 2 {
				t.Errorf("%d calls and %d sessions, want 3 and 2", calls.Load(), greetings.Load())
			}
		})
	}
}

// Each connection must use the client that keeps the status and the wait of a
// refusal; the SDK drops both.
func TestASharedSessionKeepsTheWaitThatARefusalAsksFor(t *testing.T) {
	var requests atomic.Int32
	var refuse atomic.Bool
	service := describeServer(func() {})
	client, ctx := testMCPClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if refuse.Load() {
			w.Header().Set("Retry-After", "3600")
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		service.ServeHTTP(w, r)
	}))
	ctx, closeSession := ContextWithMCPSession(ctx)
	defer closeSession()
	call := func() error {
		_, err := client.CallTool(ContextWithRunStep(ctx, RunStep{ID: "step"}), "create_document_description", map[string]any{"document_id": "document"})
		return err
	}
	if err := call(); err != nil {
		t.Fatal(err)
	}
	refuse.Store(true)
	before := requests.Load()
	if err := call(); err == nil || requests.Load() != before+1 {
		t.Errorf("got %v after %d requests, want an error after 1", err, requests.Load()-before)
	}
}

// The transport adds the token to every request, so a redirect must not be
// followed to another address.
func TestTheTokenIsNotSentToTheTargetOfARedirect(t *testing.T) {
	var redirected atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { redirected.Add(1) }))
	defer other.Close()
	client, ctx := testMCPClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	if _, err := client.CallTool(ctx, "create_document_description", map[string]any{"document_id": "document"}); err == nil {
		t.Error("the call succeeded")
	}
	if redirected.Load() != 0 {
		t.Errorf("%d requests followed the redirect", redirected.Load())
	}
}
