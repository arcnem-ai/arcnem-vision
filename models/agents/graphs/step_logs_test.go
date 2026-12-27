package graphs

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"gorm.io/gorm"
)

// The tracker says when a step starts and ends, so the node does not say it again.
func TestAWorkerStepThatReadsAPictureLogsFiveLines(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "test-key")
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_ = png.Encode(w, image.NewGray(image.Rect(0, 0, 8, 8)))
	}))
	t.Cleanup(storage.Close)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, openAIExampleReply(t, body, string(raw)))
	}))
	t.Cleanup(provider.Close)

	snapshot := exampleWorkflowSnapshot("OPENAI", "test-model")
	snapshot.Nodes = snapshot.Nodes[:1]
	snapshot.Edges = []*dbmodels.AgentGraphEdge{{FromNode: "describe", ToNode: "END"}}
	runnable, err := buildGraphWithModelFactory(snapshot, nil, func(name string, model string, _ string) (any, error) {
		return clients.NewModelClientAt(name, model, provider.URL)
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatal(err)
	}
	ctx, link := imageRun(t, storage.URL)
	tracker := newTestTracker(t, recordedSteps{}, time.Minute)
	// The dry run stores nothing, so the step's row gets its ID here.
	if err := tracker.db.Callback().Create().After("gorm:create").Register("step_id", func(tx *gorm.DB) {
		if row, ok := tx.Statement.Dest.(*dbmodels.AgentGraphRunStep); ok {
			row.ID = "step-1"
		}
	}); err != nil {
		t.Fatal(err)
	}

	var logged bytes.Buffer
	log.SetOutput(&logged)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	outcome, err := InvokeRun(ctx, runnable, tracker, map[string]any{"temp_url": link})
	if err != nil || outcome.Status != "completed" {
		t.Fatalf("InvokeRun = %+v, %v", outcome, err)
	}
	if lines := strings.Count(logged.String(), "\n"); lines > 5 {
		t.Fatalf("%d log lines for one step:\n%s", lines, logged.String())
	}
}
