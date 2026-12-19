package jobs

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/google/uuid"
)

func TestReadOrgConcurrencyLimit(t *testing.T) {
	t.Run("unset", func(t *testing.T) {
		t.Setenv(OrgConcurrencyLimitEnv, "")
		if err := os.Unsetenv(OrgConcurrencyLimitEnv); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadOrgConcurrencyLimit(); err == nil || !strings.Contains(err.Error(), OrgConcurrencyLimitEnv) {
			t.Fatalf("expected an error naming %s, got %v", OrgConcurrencyLimitEnv, err)
		}
	})
	for _, value := range []string{"", " ", "0", "-1", "abc", "1.5"} {
		t.Run("rejects "+value, func(t *testing.T) {
			t.Setenv(OrgConcurrencyLimitEnv, value)
			limit, err := ReadOrgConcurrencyLimit()
			if err == nil || !strings.Contains(err.Error(), OrgConcurrencyLimitEnv) {
				t.Fatalf("%q: expected an error naming %s, got %d, %v", value, OrgConcurrencyLimitEnv, limit, err)
			}
		})
	}
	for value, want := range map[string]int{"1": 1, "25": 25} {
		t.Run("accepts "+value, func(t *testing.T) {
			t.Setenv(OrgConcurrencyLimitEnv, value)
			if limit, err := ReadOrgConcurrencyLimit(); err != nil || limit != want {
				t.Fatalf("%q: got %d, %v", value, limit, err)
			}
		})
	}
}

func TestCheckEventOrganization(t *testing.T) {
	org := uuid.MustParse("019f1111-1111-7111-8111-111111111111")
	if err := checkEventOrganization(uuid.Nil, org.String()); err == nil {
		t.Error("a missing event organization must fail")
	}
	if err := checkEventOrganization(org, "019f1111-1111-7111-8111-999999999999"); err == nil {
		t.Error("a different owner organization must fail")
	}
	if err := checkEventOrganization(org, org.String()); err != nil {
		t.Errorf("the owner organization must pass: %v", err)
	}
}

func TestRegisterJobsSharesOrgConcurrency(t *testing.T) {
	registered := make(chan map[string]any, 1)
	inngestServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/fn/register" {
			http.NotFound(w, r)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode register request: %v", err)
		}
		registered <- body
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer inngestServer.Close()

	t.Setenv("INNGEST_DEV", "")
	t.Setenv("INNGEST_BASE_URL", inngestServer.URL)
	t.Setenv("INNGEST_SIGNING_KEY", "signkey-prod-0123456789abcdef0123456789abcdef")
	t.Setenv("INNGEST_EVENT_KEY", "test")
	t.Setenv("INNGEST_APP_ID", "arcnem-vision-agents")
	t.Setenv("INNGEST_SERVE_ORIGIN", "http://agents.internal:3020")

	client, err := clients.NewInngestClient()
	if err != nil {
		t.Fatal(err)
	}
	if err := RegisterJobs(client, nil, nil, nil, 3); err != nil {
		t.Fatal(err)
	}
	handler, err := clients.NewInngestHandler(client)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go clients.SyncInngestFunctions(ctx, handler)

	var body map[string]any
	select {
	case body = <-registered:
	case <-ctx.Done():
		t.Fatal("functions were never registered")
	}

	concurrency := map[string]any{}
	functions, _ := body["functions"].([]any)
	for _, item := range functions {
		function, _ := item.(map[string]any)
		id, _ := function["id"].(string)
		for _, suffix := range []string{"seed-initial", "process-document-upload", "workflow-execute"} {
			if strings.HasSuffix(id, suffix) {
				concurrency[suffix] = function["concurrency"]
			}
		}
	}

	wantJSON, err := json.Marshal(graphRunConcurrency(3))
	if err != nil {
		t.Fatal(err)
	}
	var want any
	if err := json.Unmarshal(wantJSON, &want); err != nil {
		t.Fatal(err)
	}
	upload, _ := json.Marshal(concurrency["process-document-upload"])
	t.Logf("registered concurrency: %s", upload)
	execute, _ := json.Marshal(concurrency["workflow-execute"])
	if string(upload) != string(execute) {
		t.Fatalf("graph-run functions disagree on concurrency:\n%s\n%s", upload, execute)
	}
	if got, _ := json.Marshal(concurrency["process-document-upload"]); string(got) != mustJSON(t, want) {
		t.Fatalf("registered concurrency = %s, want %s", got, mustJSON(t, want))
	}

	var registeredLimits struct {
		Step []struct {
			Limit int    `json:"limit"`
			Key   string `json:"key"`
		} `json:"step"`
	}
	if err := json.Unmarshal(upload, &registeredLimits); err != nil {
		t.Fatal(err)
	}
	if len(registeredLimits.Step) != 1 || registeredLimits.Step[0].Limit != 3 || registeredLimits.Step[0].Key != `"org:" + event.data.organization_id` {
		t.Fatalf("unexpected step limit: %s", upload)
	}
	if seed, ok := concurrency["seed-initial"]; !ok || seed != nil {
		t.Fatalf("seed-initial must have no concurrency, got %#v (registered: %v)", seed, ok)
	}
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}
