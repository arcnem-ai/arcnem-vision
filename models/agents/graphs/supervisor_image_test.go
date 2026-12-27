package graphs

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
	"github.com/smallnest/langgraphgo/graph"
	"github.com/tmc/langchaingo/llms"
)

const testSignature = "X-Amz-Signature=test-signature"

type spanRecorder struct {
	states []map[string]any
}

func (r *spanRecorder) OnEvent(_ context.Context, span *graph.TraceSpan) {
	if span.Event == graph.TraceEventNodeEnd {
		if state, ok := span.State.(map[string]any); ok {
			r.states = append(r.states, state)
		}
	}
}

func imageSupervisorSnapshot() *Snapshot {
	return &Snapshot{
		AgentGraph: &dbmodels.AgentGraph{EntryNode: "review_supervisor"},
		Nodes: []*SnapshotNode{
			{
				Node: &dbmodels.AgentGraphNode{
					NodeKey:   "review_supervisor",
					NodeType:  "supervisor",
					InputKey:  stringPtr("temp_url"),
					OutputKey: stringPtr("review"),
					Config:    `{"members":["review_worker"],"input_mode":"image_url","input_prompt":"Review this photo.","max_iterations":4}`,
				},
				Model: fakeModel("OPENAI", "router-model"),
			},
			{
				Node: &dbmodels.AgentGraphNode{
					NodeKey:  "review_worker",
					NodeType: "worker",
					Config:   `{"system_message":"review specialist","max_iterations":1}`,
				},
				Model: fakeModel("OPENAI", "worker-model"),
			},
		},
	}
}

func messageImageURLs(messages []llms.MessageContent) []string {
	var urls []string
	for _, message := range messages {
		for _, part := range message.Parts {
			if image, ok := part.(llms.ImageURLContent); ok {
				urls = append(urls, image.URL)
			}
		}
	}
	return urls
}

func TestSupervisorRunWithLargeImageKeepsImageOutOfState(t *testing.T) {
	photo := append([]byte{0xff, 0xd8, 0xff, 0xe0}, bytes.Repeat([]byte("large photo "), 4<<20/12)...)
	photoBase64 := base64.StdEncoding.EncodeToString(photo)
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		downloads.Add(1)
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(photo)
	}))
	defer server.Close()

	calls := map[string]int{}
	runnable, err := buildGraphWithModelFactory(imageSupervisorSnapshot(), nil, func(_ string, modelName string, _ string) (any, error) {
		return &scriptedLLM{
			generate: func(_ context.Context, messages []llms.MessageContent, _ ...llms.CallOption) (*llms.ContentResponse, error) {
				calls[modelName]++
				urls := messageImageURLs(messages)
				if len(urls) != 1 || urls[0] != "data:image/jpeg;base64,"+photoBase64 {
					t.Errorf("%s call %d did not get the photo exactly once: %d images", modelName, calls[modelName], len(urls))
				}
				if modelName == "worker-model" {
					return textResponse("Review specialist summary"), nil
				}
				if hasSpecialistReply(messages) {
					return toolCallResponse("FINISH"), nil
				}
				return toolCallResponse("review_worker"), nil
			},
		}, nil
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatalf("build graph: %v", err)
	}
	recorder := &spanRecorder{}
	tracer := graph.NewTracer()
	tracer.AddHook(recorder)
	runnable.SetTracer(tracer)

	outcome := GraphRunOutcome(runnable.Invoke(context.Background(), map[string]any{
		"temp_url": server.URL + "/bucket/photo.jpg?" + testSignature,
	}))
	if outcome.Status != "completed" {
		t.Fatalf("run %s: %s", outcome.Status, outcome.Error)
	}
	if got := outcome.FinalState["review"]; got != "Review specialist summary" {
		t.Fatalf("unexpected review: %#v", got)
	}
	if calls["router-model"] != 2 || calls["worker-model"] != 1 {
		t.Fatalf("unexpected model calls: %v", calls)
	}
	if got := downloads.Load(); got != 1 {
		t.Fatalf("photo was downloaded %d times, expected once per run", got)
	}

	if len(recorder.states) != 3 {
		t.Fatalf("expected 3 recorded steps, got %d", len(recorder.states))
	}
	for i, state := range append(recorder.states, outcome.FinalState) {
		encoded, err := json.Marshal(state)
		if err != nil {
			t.Fatalf("marshal state %d: %v", i, err)
		}
		if strings.Contains(string(encoded), ";base64,") || len(encoded) > 64<<10 {
			t.Errorf("state %d holds the image (%d bytes)", i, len(encoded))
		}
		messages, err := json.Marshal(state["messages"])
		if err != nil {
			t.Fatalf("marshal messages %d: %v", i, err)
		}
		if strings.Contains(string(messages), testSignature) {
			t.Errorf("messages %d hold a signed link", i)
		}
	}
}

func TestSupervisorFinishOnFirstTurnWithOutputKeyCompletes(t *testing.T) {
	snapshot := supervisorRouteSnapshot()
	snapshot.Nodes[0].Node.Config = `{"members":["billing_worker","operations_worker"]}`
	runnable, err := buildGraphWithModelFactory(snapshot, nil, func(string, string, string) (any, error) {
		return &scriptedLLM{
			generate: func(context.Context, []llms.MessageContent, ...llms.CallOption) (*llms.ContentResponse, error) {
				return toolCallResponse("FINISH"), nil
			},
		}, nil
	}, unexpectedDeciderFactory)
	if err != nil {
		t.Fatalf("build graph: %v", err)
	}

	outcome := GraphRunOutcome(runnable.Invoke(context.Background(), map[string]any{"ocr_text": "nothing to review"}))
	if outcome.Status != "completed" {
		t.Fatalf("run %s: %s", outcome.Status, outcome.Error)
	}
	if output, ok := outcome.FinalState["ocr_review_summary"]; ok {
		t.Fatalf("no specialist answered, but the output is %#v", output)
	}
}

func TestSupervisorImageOfNoRunInputIsAnError(t *testing.T) {
	downloads := 0
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { downloads++ }))
	defer server.Close()
	images := newSupervisorImages(map[string]*supervisorInfo{
		"review_supervisor": {snapshotNode: imageSupervisorSnapshot().Nodes[0]},
	})
	_, err := images.load(context.Background(), map[string]any{
		"temp_url": server.URL + "/bucket/photo.jpg?" + testSignature,
		"messages": []llms.MessageContent{{
			Role:  llms.ChatMessageTypeHuman,
			Parts: []llms.ContentPart{llms.ImageURLPart(server.URL + "/bucket/other.jpg")},
		}},
	})
	if err == nil || !strings.Contains(err.Error(), "belongs to no input of the run") {
		t.Fatalf("expected an error for an unknown image, got %v", err)
	}
	if downloads != 0 {
		t.Fatalf("downloaded %d images for an unknown reference", downloads)
	}
}
