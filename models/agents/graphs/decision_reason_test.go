package graphs

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// No provider documents a reason yet, so these are the documented answers with one
// added.
func TestADecisionKeepsTheReasonOfTheModel(t *testing.T) {
	answers := map[string]struct{ provider, model, adapter, key, reply string }{
		"openai": {"OPENAI", "gpt-6-luna", "openai_decisions", "OPENAI_API_KEY",
			`{"answers":[{"type":"predicate","name":"sharp","probability":0.9REASON}]}`},
		"google": {"GOOGLE", "gemini-decision-2", "google_decisions", "GEMINI_API_KEY",
			`{"answers":{"sharp":{"type":"noul","noul":0.9REASON}}}`},
		"typesafe": {"TYPESAFE", "jev-1.16.0", "typesafe_systemone", "TYPESAFE_API_KEY",
			`{"answers":{"sharp":{"type":"noul","noul":0.9REASON}}}`},
	}
	reasons := map[string]struct {
		field string
		want  any
	}{
		"none":           {``, nil},
		"not text":       {`,"reason":{"code":3}`, nil},
		"one sentence":   {`,"reason":" All signs were\n read. "`, "All signs were read."},
		"three":          {`,"reason":"All 4.5 cm signs are in the frame. Each was read! The light is good."`, "All 4.5 cm signs are in the frame. Each was read!"},
		"three Japanese": {`,"reason":"値札は四つです。すべて読めます。明るいです。"`, "値札は四つです。すべて読めます。"},
		"very long":      {`,"reason":"` + strings.Repeat("あ", 500) + `"`, strings.Repeat("あ", 399) + "…"},
	}
	for provider, tc := range answers {
		t.Setenv(tc.key, "test-key")
		for name, reason := range reasons {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, strings.Replace(tc.reply, "REASON", reason.field, 1))
			}))
			node := decisionSnapshotNode(`{"input_mode":"text","questions":[{"name":"sharp","type":"predicate","instructions":"Sharp."}]}`)
			node.Model = &dbmodels.Model{Provider: tc.provider, Name: tc.model, Config: `{"decision_adapter":"` + tc.adapter + `"}`}
			built, err := buildDecisionGraphNode(node, func(model *dbmodels.Model) (clients.Decider, error) {
				return clients.NewDeciderAt(model.Provider, model.Name, model.Config, server.URL)
			})
			if err != nil {
				t.Fatal(err)
			}
			delta, err := built.Fn(context.Background(), map[string]any{"ocr_text": "Total 12"})
			server.Close()
			if err != nil {
				t.Fatalf("%s, %s: %v", provider, name, err)
			}
			if got := delta["quality"].(map[string]any)["sharp"].(map[string]any)["reason"]; got != reason.want {
				t.Errorf("%s, %s: got reason %v, want %v", provider, name, got, reason.want)
			}
		}
	}
}
