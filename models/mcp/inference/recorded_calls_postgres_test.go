package inference_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type recordedCall struct {
	Job, Status, Model                               string
	DocumentID, RunID, NodeKey, RequestID, ErrorCode *string
	StepOrder                                        *int
	Attempts, DurationMs                             int
}

func text(value *string) string {
	if value == nil {
		return "<null>"
	}
	return *value
}

// Each job makes one row, whether its call works, works late or fails.
func TestEveryModelCallIsRecordedPostgres(t *testing.T) {
	const runID = "019f0000-0000-7000-8000-00000000000c"
	w := newWriteOnceTest(t)
	w.exec("INSERT INTO models (provider, name, version, type, embedding_dim, config) VALUES ('REPLICATE', 'openai/clip', '', 'embedding', 768, ?::jsonb)", storedModels["clip"].migrated)

	busy := func(times int) func(*http.Request) (int, string) {
		return func(r *http.Request) (int, string) {
			if times == 0 || !strings.HasSuffix(r.URL.Path, "/predictions") {
				return 0, ""
			}
			times--
			return http.StatusServiceUnavailable, `{"detail":"busy with https://api.replicate.com/v1/files/file-1"}`
		}
	}
	image := func(model string) map[string]any {
		return map[string]any{
			"document_id": testDocumentID, "temp_url": w.serverURL + "/source.jpg", "model_provider": "REPLICATE",
			"model_name": storedModels[model].name, "model_version": storedModels[model].version,
		}
	}
	for _, job := range []struct {
		label, tool, job, model, requestID string
		arguments                          map[string]any
	}{
		{"segmentation", "create_document_segmentation", "segmentation", "lang", "lang-1", image("lang")},
		{"ocr", "create_document_ocr", "ocr", "deepseek", "deepseek-1", image("deepseek")},
		{"image embedding", "create_document_embedding", "embedding", "clip", "clip-1", map[string]any{"document_id": testDocumentID, "temp_url": w.serverURL + "/source.jpg"}},
		{"text embedding", "create_description_embedding", "embedding", "clip", "clip-1", map[string]any{"document_description_id": testDescriptionID, "text": "a red car"}},
	} {
		for _, outcome := range []struct {
			label             string
			answer            func(*http.Request) (int, string)
			status            string
			request, code     string
			attempts, leastMs int
		}{
			{"works", nil, "succeeded", job.requestID, "<null>", 1, 0},
			{"busy once", busy(1), "succeeded", job.requestID, "<null>", 2, 2000},
			{"model fails", func(r *http.Request) (int, string) {
				if !strings.HasSuffix(r.URL.Path, "/predictions") {
					return 0, ""
				}
				return http.StatusCreated, `{"id":"failed-1","status":"failed","error":"out of memory"}`
			}, "failed", "failed-1", "model_failed", 1, 0},
			{"wrong answer", func(r *http.Request) (int, string) {
				if !strings.HasSuffix(r.URL.Path, "/predictions") {
					return 0, ""
				}
				return http.StatusCreated, `{"id":"short-1","status":"succeeded"}`
			}, "failed", "short-1", "invalid_answer", 1, 0},
		} {
			t.Run(job.label+" "+outcome.label, func(t *testing.T) {
				w.t, w.hosts.t, w.hosts.answer = t, t, outcome.answer
				defer func() { w.hosts.answer = nil }()
				w.exec("TRUNCATE model_inference_calls")
				params := &mcp.CallToolParams{Name: job.tool, Arguments: job.arguments, Meta: mcp.Meta{
					"arcnem-vision/run-step": map[string]any{"run_id": runID, "node_key": "node", "step_order": 3},
				}}
				result, err := w.session.CallTool(context.Background(), params)
				if err != nil || result.IsError != (outcome.status == "failed") {
					t.Fatalf("got %+v, %v", result, err)
				}

				var calls []recordedCall
				if err := w.db.Raw(`SELECT c.job, c.status, m.name AS model, c.document_id, c.agent_graph_run_id AS run_id, c.node_key, c.step_order,
					c.provider_request_id AS request_id, c.error_code, c.attempts, c.duration_ms FROM model_inference_calls c JOIN models m ON m.id = c.model_id`).Scan(&calls).Error; err != nil {
					t.Fatal(err)
				}
				if len(calls) != 1 {
					t.Fatalf("%d rows, want 1", len(calls))
				}
				call := calls[0]
				if call.Job != job.job || call.Status != outcome.status || call.Model != storedModels[job.model].name || text(call.DocumentID) != testDocumentID {
					t.Errorf("got %+v for document %s", call, text(call.DocumentID))
				}
				if text(call.RequestID) != outcome.request || text(call.ErrorCode) != outcome.code || call.Attempts != outcome.attempts {
					t.Errorf("got request %s, code %s, %d attempts", text(call.RequestID), text(call.ErrorCode), call.Attempts)
				}
				if call.DurationMs < outcome.leastMs || call.DurationMs > outcome.leastMs+3000 {
					t.Errorf("took %d ms, want at least %d", call.DurationMs, outcome.leastMs)
				}
				if text(call.RunID) != runID || text(call.NodeKey) != "node" || call.StepOrder == nil || *call.StepOrder != 3 {
					t.Errorf("got run %s, node %s, step %v", text(call.RunID), text(call.NodeKey), call.StepOrder)
				}

				var rows []string
				if err := w.db.Raw("SELECT to_jsonb(c)::text FROM model_inference_calls c").Scan(&rows).Error; err != nil {
					t.Fatal(err)
				}
				answer, _ := json.Marshal(result)
				for _, secret := range []string{"://", "test-token", "red car"} {
					if strings.Contains(rows[0], secret) {
						t.Errorf("the row has %q: %s", secret, rows[0])
					}
				}
				if outcome.status == "failed" && strings.Contains(string(answer), "://") {
					t.Errorf("the error has a link: %s", answer)
				}
			})
		}
	}
}

func TestRecordedCallDetailsPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	dots := storedModels["dots"]
	w.exec("INSERT INTO models (provider, name, version, type, config) VALUES ('REPLICATE', ?, ?, 'ocr', ?::jsonb || '{\"price\":{\"usd\":0.25,\"per\":\"second\"}}')", dots.name, dots.version, dots.migrated)
	arguments := map[string]any{
		"document_id": testDocumentID, "temp_url": w.serverURL + "/source.jpg",
		"model_provider": "REPLICATE", "model_name": dots.name, "model_version": dots.version,
	}
	params := &mcp.CallToolParams{Name: "create_document_ocr", Arguments: arguments, Meta: mcp.Meta{"arcnem-vision/idempotency-key": "step-1"}}
	// The second call gets the stored result, so no model ran for it.
	for range 2 {
		if result, err := w.session.CallTool(context.Background(), params); err != nil || result.IsError {
			t.Fatalf("got %+v, %v", result, err)
		}
	}
	var rows []string
	if err := w.db.Raw(`SELECT concat_ws(' ', queue_ms, billed_unit, billed_quantity, cost_usd, cold_start IS NULL, agent_graph_run_id IS NULL) FROM model_inference_calls`).Scan(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0] != "1500 second 4.5 1.125 t t" {
		t.Errorf("got %q", rows)
	}

	// The result is worth more than its record.
	w.exec("DROP TABLE model_inference_calls")
	params.Meta = nil
	if result, err := w.session.CallTool(context.Background(), params); err != nil || result.IsError {
		t.Errorf("without a record the call gives %+v, %v", result, err)
	}
}
