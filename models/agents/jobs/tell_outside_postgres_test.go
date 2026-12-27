package jobs

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime/pprof"
	"strings"
	"sync"
	"testing"
	"time"
)

type sentSentry struct {
	Message     string            `json:"message"`
	Tags        map[string]string `json:"tags"`
	Fingerprint []string          `json:"fingerprint"`
	raw         string
}

// fakeSentry reads what would leave the installation. status is its next answer.
type fakeSentry struct {
	mu     sync.Mutex
	status int
	sent   []sentSentry
}

func newFakeSentry(t *testing.T) *fakeSentry {
	t.Helper()
	f := &fakeSentry{status: http.StatusOK}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		defer f.mu.Unlock()
		w.WriteHeader(f.status)
		if f.status != http.StatusOK {
			return
		}
		// An envelope: its header, the header of the item, and the item.
		lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
		event := sentSentry{raw: string(raw)}
		if err := json.Unmarshal([]byte(lines[len(lines)-1]), &event); err != nil {
			t.Errorf("unreadable envelope %s: %v", raw, err)
		}
		f.sent = append(f.sent, event)
	}))
	t.Cleanup(server.Close)
	t.Setenv("SENTRY_DSN", strings.Replace(server.URL, "http://", "http://public@", 1)+"/7")

	// The claims of Redis have their own test in models/shared/realtime.
	claims := map[string]bool{}
	previousClaim, previousRelease := claimOnce, releaseClaim
	claimOnce = func(_ context.Context, key string, _ time.Duration) (bool, error) {
		isFirst := !claims[key]
		claims[key] = true
		return isFirst, nil
	}
	releaseClaim = func(_ context.Context, key string) error {
		delete(claims, key)
		return nil
	}
	t.Cleanup(func() { claimOnce, releaseClaim = previousClaim, previousRelease })
	return f
}

// The whole way of a refused key: the run stores the reason, and the first such
// run is told outside without the key, a name or the text of the error.
func TestRefusedKeyIsStoredAndToldPostgres(t *testing.T) {
	l := newLifecycle(t)
	sentry := newFakeSentry(t)
	l.refusal = http.StatusUnauthorized
	t.Setenv("OPENAI_API_KEY", "sk-private")

	l.start("process-document-upload", uploadEvent()).finish(t)

	var run struct{ Error, FailureReason, FailureProvider, FailureKeySetting string }
	if err := l.db.Raw("SELECT error, failure_reason, failure_provider, failure_key_setting FROM agent_graph_runs").Scan(&run).Error; err != nil {
		t.Fatal(err)
	}
	if run.FailureReason != "key_refused" || run.FailureProvider != "OPENAI" || run.FailureKeySetting != "OPENAI_API_KEY" || !strings.Contains(run.Error, "status=401") {
		t.Errorf("the run stores %+v", run)
	}
	if len(sentry.sent) != 1 {
		t.Fatalf("sent %d messages, want 1", len(sentry.sent))
	}
	sent := sentry.sent[0]
	if sent.Tags["workflow_id"] != lifecycleGraph || sent.Tags["reason"] != "key_refused" || sent.Tags["key_setting"] != "OPENAI_API_KEY" {
		t.Errorf("sent %s", sent.raw)
	}
	for _, private := range []string{"sk-private", "Graph", "status=401", lifecycleOrg, lifecycleDocument, "server_name", "contexts", "modules", "user@example.com"} {
		if strings.Contains(sent.raw, private) {
			t.Errorf("%q left the installation: %s", private, sent.raw)
		}
	}
}

// Each failed run asks for a client. One that stays open keeps its goroutines.
func TestTellingOutsideLeavesNoSentryClientPostgres(t *testing.T) {
	l := newLifecycle(t)
	newFakeSentry(t)
	for range 5 {
		if err := tellOutsideOnce(t.Context(), l.db, lifecycleDocument, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	var stacks strings.Builder
	if err := pprof.Lookup("goroutine").WriteTo(&stacks, 2); err != nil {
		t.Fatal(err)
	}
	if open := strings.Count(stacks.String(), "created by github.com/getsentry/sentry-go"); open > 0 {
		t.Errorf("%d goroutines of Sentry are left", open)
	}
}

func TestFailingWorkflowIsToldOncePerReasonAndDayPostgres(t *testing.T) {
	l := newLifecycle(t)
	sentry := newFakeSentry(t)
	now := time.Date(2026, 12, 21, 23, 0, 0, 0, time.UTC)
	minute := 0
	finish := func(status string, reason any) string {
		t.Helper()
		minute++
		var id string
		if err := l.db.Raw(`INSERT INTO agent_graph_runs (agent_graph_id, status, error, failure_reason, started_at, finished_at)
			VALUES (?, ?, 'x', ?, timestamp '2026-12-01' + make_interval(mins => ?), timestamp '2026-12-01' + make_interval(mins => ?)) RETURNING id::text`,
			lifecycleGraph, status, reason, minute, minute).Scan(&id).Error; err != nil {
			t.Fatal(err)
		}
		return id
	}
	tell := func(runID string, at time.Time, want int, why string) {
		t.Helper()
		_ = tellOutsideOnce(t.Context(), l.db, runID, at)
		if len(sentry.sent) != want {
			t.Fatalf("%s: %d messages, want %d", why, len(sentry.sent), want)
		}
	}

	tell(finish("failed", nil), now, 0, "one failure")
	tell(finish("failed", nil), now, 0, "two failures")
	finish("completed", nil)
	tell(finish("failed", nil), now, 0, "a success in between")
	finish("failed", nil)
	sentry.status = http.StatusServiceUnavailable
	tell(finish("failed", nil), now, 0, "Sentry is down")
	sentry.status = http.StatusOK
	tell(finish("failed", nil), now, 1, "Sentry is back")
	if got := sentry.sent[0].Tags; got["reason"] != "unknown" || got["failed_in_row"] != "4" {
		t.Errorf("tags = %v", got)
	}
	tell(finish("failed", nil), now, 1, "the same day")
	tell(finish("failed", "no_credit"), now, 2, "another reason")
	tell(finish("failed", nil), now.Add(2*time.Hour), 3, "the next day")
	finish("completed", nil)
	tell(finish("failed", "key_refused"), now, 4, "a refused key at once")

	t.Setenv("SENTRY_DSN", "")
	tell(finish("failed", "model_missing"), now, 4, "no DSN")
}
