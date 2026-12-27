package inference_test

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"gorm.io/gorm"
)

type writeOnceTest struct {
	t         *testing.T
	db        *gorm.DB
	exec      func(statement string, args ...any)
	session   *mcp.ClientSession
	hosts     *fakeHosts
	serverURL string
}

func newWriteOnceTest(t *testing.T) *writeOnceTest {
	t.Helper()
	db, exec, hosts, serverURL := newToolsDatabase(t)
	w := &writeOnceTest{t: t, db: db, exec: exec, session: connectTools(t), hosts: hosts, serverURL: serverURL}
	for _, name := range []string{"lang", "deepseek"} {
		model := storedModels[name]
		w.exec("INSERT INTO models (provider, name, version, type, config) VALUES ('REPLICATE', ?, ?, ?, ?::jsonb)", model.name, model.version, model.modelType, model.migrated)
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

func (w *writeOnceTest) call(tool string, documentID string, key string) (*mcp.CallToolResult, error) {
	model := storedModels["deepseek"]
	if tool == "create_document_segmentation" {
		model = storedModels["lang"]
	}
	params := &mcp.CallToolParams{Name: tool, Arguments: map[string]any{
		"document_id": documentID, "temp_url": w.serverURL + "/source.jpg",
		"model_provider": "REPLICATE", "model_name": model.name, "model_version": model.version,
	}}
	if key != "" {
		params.Meta = mcp.Meta{"arcnem-vision/idempotency-key": key}
	}
	return w.session.CallTool(context.Background(), params)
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

	w.exec("ALTER TABLE document_segmentations DROP CONSTRAINT test_refuse")
	w.output("create_document_segmentation", testDocumentID, "step-1")
	if masks := w.count("documents") - documents; masks != 1 {
		t.Errorf("%d mask documents after the repeat, want 1", masks)
	}
}
