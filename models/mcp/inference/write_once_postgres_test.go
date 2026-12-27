package inference_test

import (
	"context"
	"maps"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

type writeOnceTest struct {
	t       *testing.T
	db      *gorm.DB
	exec    func(statement string, args ...any)
	session *mcp.ClientSession
	hosts   *fakeHosts
}

func newWriteOnceTest(t *testing.T) *writeOnceTest {
	t.Helper()
	db, exec, hosts := newToolsDatabase(t)
	w := &writeOnceTest{t: t, db: db, exec: exec, session: connectTools(t), hosts: hosts}
	for _, name := range []string{"lang", "deepseek"} {
		model := storedModels[name]
		w.exec("INSERT INTO models (provider, name, version, type, config) VALUES ('REPLICATE', ?, ?, ?, ?::jsonb)", model.name, model.version, model.modelType, model.config)
	}
	for _, id := range []string{testDocumentID, testDescriptionID} {
		w.exec("INSERT INTO documents (id, bucket, object_key, content_type, etag, size_bytes, last_modified_at, visibility, organization_id, project_id) VALUES (?, 'bucket', ?, 'image/jpeg', 'e', 1, now(), 'org', ?, ?)",
			id, id+".jpg", testDocumentID, testDocumentID)
	}
	return w
}

func (w *writeOnceTest) count(table string) (rows int) {
	w.t.Helper()
	if err := w.db.Raw("SELECT count(*) FROM " + table).Scan(&rows).Error; err != nil {
		w.t.Fatal(err)
	}
	return rows
}

func (w *writeOnceTest) params(tool string, documentID string, key string) *mcp.CallToolParams {
	model := storedModels["deepseek"]
	if tool == "create_document_segmentation" {
		model = storedModels["lang"]
	}
	params := &mcp.CallToolParams{Name: tool, Arguments: map[string]any{
		"document_id":    documentID,
		"model_provider": "REPLICATE", "model_name": model.name, "model_version": model.version,
	}}
	if key != "" {
		params.Meta = mcp.Meta{"arcnem-vision/idempotency-key": key}
	}
	return params
}

func (w *writeOnceTest) call(tool string, documentID string, key string) (*mcp.CallToolResult, error) {
	return w.session.CallTool(context.Background(), w.params(tool, documentID, key))
}

// output returns the structured output without the link, which is signed for
// each call.
func (w *writeOnceTest) output(tool string, documentID string, key string) map[string]any {
	w.t.Helper()
	result, err := w.call(tool, documentID, key)
	if err != nil {
		w.t.Fatal(err)
	}
	if result.IsError {
		w.t.Fatalf("tool failed: %s", result.Content[0].(*mcp.TextContent).Text)
	}
	output := result.StructuredContent.(map[string]any)
	if tool == "create_document_segmentation" {
		if link, _ := output["segmented_temp_url"].(string); !strings.Contains(link, "/derived/segmentations/") {
			w.t.Errorf("no link to the mask: %q", link)
		}
		delete(output, "segmented_temp_url")
	}
	return output
}

func (w *writeOnceTest) predictions() (calls int) {
	for _, call := range w.hosts.calls {
		if strings.Contains(call, "/predictions") {
			calls++
		}
	}
	return calls
}

var writeOnceTools = map[string]string{
	"create_document_ocr":          "document_ocr_results",
	"create_document_segmentation": "document_segmentations",
}

func TestRepeatedImageToolCallWritesOncePostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	for tool, table := range writeOnceTools {
		t.Run(tool, func(t *testing.T) {
			w.t, w.hosts.t, w.hosts.calls = t, t, nil
			documents := w.count("documents")
			first := w.output(tool, testDocumentID, "step-1")
			if second := w.output(tool, testDocumentID, "step-1"); !reflect.DeepEqual(first, second) {
				t.Errorf("the repeat answered %v, want %v", second, first)
			}
			if rows := w.count(table); rows != 1 {
				t.Errorf("a repeated call left %d rows, want 1", rows)
			}
			if calls := w.predictions(); calls != 1 {
				t.Errorf("a repeated call ran the model %d times, want 1", calls)
			}
			if tool == "create_document_segmentation" {
				if masks := w.count("documents") - documents; masks != 1 {
					t.Errorf("a repeated call left %d mask documents, want 1", masks)
				}
			}

			// Another step, another document and a call without a key are new work.
			w.output(tool, testDocumentID, "step-2")
			w.output(tool, testDescriptionID, "step-1")
			w.output(tool, testDocumentID, "")
			w.output(tool, testDocumentID, "")
			if rows := w.count(table); rows != 5 {
				t.Errorf("%d rows after four new calls, want 5", rows)
			}
		})
	}
}

// Two attempts can overlap when the first one's caller gave up waiting.
// requireOnlySavedMasks compares the pictures in storage with the documents.
func (w *writeOnceTest) requireOnlySavedMasks() {
	w.t.Helper()
	var saved []string
	if err := w.db.Raw("SELECT '/' || bucket || '/' || object_key FROM documents WHERE object_key LIKE 'derived/%' ORDER BY 1").Scan(&saved).Error; err != nil {
		w.t.Fatal(err)
	}
	w.hosts.mu.Lock()
	defer w.hosts.mu.Unlock()
	if stored := slices.Sorted(maps.Keys(w.hosts.stored)); !slices.Equal(stored, saved) {
		w.t.Errorf("storage has the masks %v, the documents name %v", stored, saved)
	}
}

func TestOverlappingImageToolCallsWriteOncePostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	for tool, table := range writeOnceTools {
		t.Run(tool, func(t *testing.T) {
			w.t, w.hosts.t = t, t
			documents := w.count("documents")
			// Both calls look for a stored result before either has one.
			var arrived sync.WaitGroup
			arrived.Add(2)
			w.hosts.beforePrediction = func() { arrived.Done(); arrived.Wait() }
			defer func() { w.hosts.beforePrediction = nil }()

			var outputs [2]any
			var calls sync.WaitGroup
			for i := range outputs {
				calls.Go(func() {
					result, err := w.call(tool, testDocumentID, "step-1")
					if err != nil || result.IsError {
						t.Errorf("call failed: %v %+v", err, result)
						return
					}
					output := result.StructuredContent.(map[string]any)
					delete(output, "segmented_temp_url")
					outputs[i] = output
				})
			}
			calls.Wait()
			if !reflect.DeepEqual(outputs[0], outputs[1]) {
				t.Errorf("the calls answered %v and %v", outputs[0], outputs[1])
			}
			if rows := w.count(table); rows != 1 {
				t.Errorf("%d rows, want 1", rows)
			}
			if tool == "create_document_segmentation" {
				if masks := w.count("documents") - documents; masks != 1 {
					t.Errorf("%d mask documents, want 1", masks)
				}
				w.requireOnlySavedMasks()
			}
		})
	}
}

func TestFailedSegmentationLeavesNoMaskDocumentPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	w.exec("ALTER TABLE document_segmentations ADD CONSTRAINT test_refuse CHECK (false)")
	documents := w.count("documents")
	result, err := w.call("create_document_segmentation", testDocumentID, "step-1")
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatal("the segmentation was stored")
	}
	if masks := w.count("documents") - documents; masks != 0 {
		t.Errorf("the failed call left %d mask documents, want 0", masks)
	}
	w.requireOnlySavedMasks()

	w.exec("ALTER TABLE document_segmentations DROP CONSTRAINT test_refuse")
	w.output("create_document_segmentation", testDocumentID, "step-1")
	if masks := w.count("documents") - documents; masks != 1 {
		t.Errorf("%d mask documents after the repeat, want 1", masks)
	}
}

const testRunID = "019f0000-0000-7000-8000-0000000000aa"

type storedFindings struct {
	Findings *string
	RunID    *string
}

// storeFrom calls a tool from a step of a run and returns the new row.
func (w *writeOnceTest) storeFrom(tool string, runID string, change func(*mcp.CallToolParams)) (row storedFindings) {
	w.t.Helper()
	params := w.params(tool, testDocumentID, "")
	params.Meta = mcp.Meta{"arcnem-vision/run-step": map[string]any{"run_id": runID, "node_key": "node", "step_order": 1}}
	if change != nil {
		change(params)
	}
	rows := w.count(writeOnceTools[tool])
	result, err := w.session.CallTool(context.Background(), params)
	if err != nil {
		w.t.Fatal(err)
	}
	if result.IsError {
		w.t.Fatalf("tool failed: %s", result.Content[0].(*mcp.TextContent).Text)
	}
	if added := w.count(writeOnceTools[tool]) - rows; added != 1 {
		w.t.Fatalf("%d new rows, want 1", added)
	}
	if err := w.db.Raw("SELECT findings::text, agent_graph_run_id AS run_id FROM " + writeOnceTools[tool] + " ORDER BY id DESC LIMIT 1").Scan(&row).Error; err != nil {
		w.t.Fatal(err)
	}
	return row
}

// answerWith makes a model on Replicate answer with a recorded prediction.
func (w *writeOnceTest) answerWith(model string, prediction string) {
	w.hosts.answer = func(r *http.Request) (int, string) {
		if strings.Contains(r.URL.Path, model) {
			return http.StatusCreated, prediction
		}
		return 0, ""
	}
}

func TestFindingsAreStoredWithTheirRunPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	w.exec("INSERT INTO agent_graph_runs (id) VALUES (?)", testRunID)
	recorded, err := os.ReadFile("testdata/deepseek_prediction.json")
	if err != nil {
		t.Fatal(err)
	}

	w.answerWith("deepseek", string(recorded))
	if row := w.storeFrom("create_document_ocr", testRunID, nil); row.Findings == nil || strings.Count(*row.Findings, `"box": [`) != 10 || text(row.RunID) != testRunID {
		t.Errorf("got run %s and findings %s, want 10 with a place", text(row.RunID), text(row.Findings))
	}
	w.hosts.answer = nil
	for tool := range writeOnceTools {
		if row := w.storeFrom(tool, testRunID, nil); row.Findings != nil || text(row.RunID) != testRunID {
			t.Errorf("%s: an answer without places stored %s for run %s", tool, text(row.Findings), text(row.RunID))
		}
	}
}

func TestAnUnknownRunDoesNotLoseTheResultPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	for tool := range writeOnceTools {
		for label, runID := range map[string]string{"unknown": testRunID, "no uuid": "run-1", "NUL": "a\x00b"} {
			t.Run(tool+" "+label, func(t *testing.T) {
				w.t, w.hosts.t = t, t
				documents := w.count("documents")
				if row := w.storeFrom(tool, runID, nil); row.RunID != nil {
					t.Errorf("got run %s", *row.RunID)
				}
				if masks := w.count("documents") - documents; tool == "create_document_segmentation" && masks != 1 {
					t.Errorf("%d mask documents, want 1", masks)
				}
			})
		}
	}
}

func TestFindingsDoNotLoseTheResultPostgres(t *testing.T) {
	w := newWriteOnceTest(t)
	dots := storedModels["dots"]
	w.exec("INSERT INTO models (provider, name, version, type, config) VALUES ('REPLICATE', ?, ?, 'ocr', ?::jsonb)", dots.name, dots.version, dots.config)
	w.exec("INSERT INTO agent_graph_runs (id) VALUES (?)", testRunID)
	withDots := func(params *mcp.CallToolParams) {
		arguments := params.Arguments.(map[string]any)
		arguments["model_name"], arguments["model_version"] = dots.name, dots.version
	}

	// The layout is JSON inside a string, so its \u0000 is a NUL only for findings.
	w.answerWith("dots", `{"id":"dots-2","status":"succeeded","output":{"text":"[{\"bbox\":[1,2,3,4],\"category\":\"Te\\u0000xt\",\"text\":\"a\\u0000b\"}]"}}`)
	row := w.storeFrom("create_document_ocr", testRunID, withDots)
	if row.Findings == nil || !strings.Contains(*row.Findings, `"text": "ab"`) || !strings.Contains(*row.Findings, `"label": "Text"`) {
		t.Errorf("got findings %s", text(row.Findings))
	}

	// A photo with EXIF orientation 6 that cannot be decoded goes to the model as it
	// is, and its boxes do not fit the upright picture.
	exif := "\xFF\xE1\x00\x22Exif\x00\x00MM\x00\x2A\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00"
	photo := w.hosts.jpeg
	w.hosts.jpeg = slices.Concat(photo[:2], []byte(exif), photo[2:len(photo)-20])
	if row := w.storeFrom("create_document_ocr", testRunID, withDots); row.Findings != nil {
		t.Errorf("a turned photo stored %s", *row.Findings)
	}
}
