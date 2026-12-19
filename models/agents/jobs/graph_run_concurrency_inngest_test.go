package jobs

import (
	"context"
	"fmt"
	"net"
	"net/http/httptest"
	"os"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/inngest/inngestgo"
	"github.com/inngest/inngestgo/step"
)

type stepInterval struct {
	key        string
	start, end time.Time
}

// TestGraphRunConcurrencyFairnessInngest runs against a real Inngest dev
// server (TEST_INNGEST_DEV_URL, for example http://localhost:8288). When the
// server runs in Docker, set TEST_INNGEST_SERVE_HOST to a host name the
// container can reach (for example host.docker.internal).
func TestGraphRunConcurrencyFairnessInngest(t *testing.T) {
	devURL := os.Getenv("TEST_INNGEST_DEV_URL")
	if devURL == "" {
		t.Skip("set TEST_INNGEST_DEV_URL to run the Inngest concurrency check")
	}
	serveHost := os.Getenv("TEST_INNGEST_SERVE_HOST")
	if serveHost == "" {
		serveHost = "127.0.0.1"
	}

	listener, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	nonce := fmt.Sprintf("%d", time.Now().UnixNano())

	t.Setenv("INNGEST_DEV", devURL)
	t.Setenv("INNGEST_APP_ID", "arcnem-vision-fairness-test")
	t.Setenv("INNGEST_SERVE_ORIGIN", fmt.Sprintf("http://%s:%d", serveHost, port))

	client, err := clients.NewInngestClient()
	if err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var intervals []stepInterval
	work := func(ctx context.Context, input inngestgo.Input[map[string]any]) (any, error) {
		if input.Event.Data["nonce"] != nonce {
			return nil, nil
		}
		_, err := step.Run(ctx, "work", func(ctx context.Context) (bool, error) {
			start := time.Now()
			time.Sleep(2 * time.Second)
			key, _ := input.Event.Data["organization_id"].(string)
			mu.Lock()
			intervals = append(intervals, stepInterval{key: key, start: start, end: time.Now()})
			mu.Unlock()
			return true, nil
		})
		return nil, err
	}
	for _, name := range []string{"upload", "execute"} {
		if _, err := inngestgo.CreateFunction(client, inngestgo.FunctionOpts{
			ID:          "fairness-" + name,
			Concurrency: graphRunConcurrency(1),
		}, inngestgo.EventTrigger("test/fairness."+name, nil), work); err != nil {
			t.Fatal(err)
		}
	}

	handler, err := clients.NewInngestHandler(client)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(handler)
	server.Listener.Close()
	server.Listener = listener
	server.Start()
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	clients.SyncInngestFunctions(ctx, handler)

	const (
		orgA = "019f1111-1111-7111-8111-aaaaaaaaaaaa"
		orgB = "019f1111-1111-7111-8111-bbbbbbbbbbbb"
	)
	send := func(name string, organizationID string) {
		t.Helper()
		data := map[string]any{"nonce": nonce}
		if organizationID != "" {
			data["organization_id"] = organizationID
		}
		if _, err := client.Send(ctx, inngestgo.Event{Name: "test/fairness." + name, Data: data}); err != nil {
			t.Fatal(err)
		}
	}
	// Organization A builds a backlog on both functions before B sends anything.
	for range 3 {
		send("upload", orgA)
		send("execute", orgA)
	}
	send("upload", orgB)
	send("execute", orgB)
	// Events without organization_id: they still run (nothing is dropped).
	send("upload", "")
	send("execute", "")

	const total = 10
	for {
		mu.Lock()
		done := len(intervals)
		mu.Unlock()
		if done == total {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatalf("only %d of %d steps finished", done, total)
		case <-time.After(250 * time.Millisecond):
		}
	}

	byKey := map[string][]stepInterval{}
	for _, interval := range intervals {
		byKey[interval.key] = append(byKey[interval.key], interval)
	}
	maxOverlap := func(items []stepInterval) int {
		type edge struct {
			at    time.Time
			delta int
		}
		var edges []edge
		for _, item := range items {
			edges = append(edges, edge{item.start, 1}, edge{item.end, -1})
		}
		sort.Slice(edges, func(i, j int) bool {
			if edges[i].at.Equal(edges[j].at) {
				return edges[i].delta < edges[j].delta
			}
			return edges[i].at.Before(edges[j].at)
		})
		current, highest := 0, 0
		for _, e := range edges {
			current += e.delta
			highest = max(highest, current)
		}
		return highest
	}
	if len(byKey[orgA]) != 6 || len(byKey[orgB]) != 2 || len(byKey[""]) != 2 {
		t.Fatalf("unexpected step counts: A=%d B=%d none=%d", len(byKey[orgA]), len(byKey[orgB]), len(byKey[""]))
	}
	if overlap := maxOverlap(byKey[orgA]); overlap > 1 {
		t.Fatalf("organization A executed %d steps at once across both functions, limit is 1", overlap)
	}
	if overlap := maxOverlap(byKey[orgB]); overlap > 1 {
		t.Fatalf("organization B executed %d steps at once across both functions, limit is 1", overlap)
	}
	firstB := byKey[orgB][0].start
	for _, item := range byKey[orgB] {
		if item.start.Before(firstB) {
			firstB = item.start
		}
	}
	lastA := byKey[orgA][0].end
	for _, item := range byKey[orgA] {
		if item.end.After(lastA) {
			lastA = item.end
		}
	}
	if !firstB.Before(lastA) {
		t.Fatalf("organization B waited for A's backlog: B started %s, A finished %s", firstB, lastA)
	}
	t.Logf("A max overlap %d, B started %.1fs before A's backlog finished; events without organization_id max overlap %d",
		maxOverlap(byKey[orgA]), lastA.Sub(firstB).Seconds(), maxOverlap(byKey[""]))
}
