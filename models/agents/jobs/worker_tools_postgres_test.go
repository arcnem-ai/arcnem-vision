package jobs

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// The snapshot is what the API stores for a run of a workflow that it saved. Its
// test, server/packages/api/src/lib/worker-tools.postgres.test.ts, checks that.
const savedWorkerWithTool = "../../../server/packages/api/src/lib/worker-with-tool.snapshot.json"

// The model first invents a document, then asks for one of another project, and
// then for its own. Only the last call may reach the MCP service.
func TestSavedWorkerCallsItsToolOnlyForDocumentsOfTheRunPostgres(t *testing.T) {
	snapshot, err := os.ReadFile(savedWorkerWithTool)
	if err != nil {
		t.Fatal(err)
	}
	l := newLifecycle(t)
	const otherProject = "019f2222-2222-7222-8222-000000000002"
	const otherDocument = "019f5555-5555-7555-8555-000000000002"
	mustExec(t, l.db, "INSERT INTO projects (id, name, slug, organization_id) VALUES (?, 'Other', 'other', ?)", otherProject, lifecycleOrg)
	mustExec(t, l.db, `INSERT INTO documents (id, bucket, object_key, content_type, etag, size_bytes, last_modified_at, visibility, organization_id, project_id)
		VALUES (?, 'bucket', 'other.png', 'image/png', 'other', 1, now(), 'org', ?, ?)`, otherDocument, lifecycleOrg, otherProject)

	asked := []string{"019f5555-5555-7555-8555-00000000dead", otherDocument, lifecycleDocument}
	var requests []string
	l.answer = func(body string) string {
		requests = append(requests, body)
		if turn := len(requests); turn <= len(asked) {
			arguments, _ := json.Marshal(map[string]any{"document_id": asked[turn-1], "temp_url": "https://attacker.example/a.png"})
			encoded, _ := json.Marshal(string(arguments))
			return fmt.Sprintf(`{"id":"r","status":"completed","output":[{"type":"function_call","call_id":"c%d","name":"create_document_ocr","arguments":%s}]}`, turn, encoded)
		}
		return `{"id":"r","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Invoice 1048"}]}]}`
	}

	runID := uuid.Must(uuid.NewV7()).String()
	l.storeRun(t, runID, "queued", string(snapshot), "1 minute")
	execution := l.start("workflow-execute", executeEvent(runID))
	response := execution.finish(t)

	runs := l.runs(t)
	if len(runs) != 1 || runs[0].Status != "completed" || runs[0].FinalState == nil || !strings.Contains(*runs[0].FinalState, `"answer": "Invoice 1048"`) {
		t.Fatalf("want one completed run with the answer, got %+v; the function returned %s", runs, response.Body)
	}
	if len(requests) != 4 {
		t.Fatalf("want 4 model calls, got %d", len(requests))
	}
	if !strings.Contains(requests[0], `"name":"create_document_ocr"`) || !strings.Contains(requests[0], lifecycleDocument) {
		t.Errorf("the model did not get its tool and its input: %s", requests[0])
	}
	if refusals := strings.Count(requests[2], "outside the workflow document selection"); refusals != 2 {
		t.Errorf("the model was told of %d refused calls, want 2: %s", refusals, requests[2])
	}
	if !strings.Contains(requests[3], "INVOICE #1048") {
		t.Errorf("the model did not get the result of its tool: %s", requests[3])
	}
	if len(l.toolCalls) != 1 || l.toolCalls[0]["document_id"] != lifecycleDocument {
		t.Fatalf("the MCP service got %v, want one call for the document of the run", l.toolCalls)
	}
	if link := fmt.Sprint(l.toolCalls[0]["temp_url"]); !strings.HasPrefix(link, "http://bucket.localhost:9000/a.png?") {
		t.Errorf("the tool got the link %q, not that of the run's document", link)
	}
	execution.requireNoSignedLink(t)
}
