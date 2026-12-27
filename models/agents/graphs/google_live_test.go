//go:build provider_live

package graphs

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/joho/godotenv"
	"github.com/smallnest/langgraphgo/prebuilt"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
)

// Opt-in: go test -tags provider_live ./graphs -run TestLiveGemini -v
// Runs a tool loop and the example workflow on every Gemini model in the catalog.
func TestLiveGemini(t *testing.T) {
	if env := os.Getenv("VISION_PROBE_ENV"); env != "" {
		if err := godotenv.Load(env); err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("GEMINI_API_KEY") == "" {
		t.Skip("GEMINI_API_KEY not set")
	}
	image, err := os.ReadFile("../../../server/scripts/fixtures/mountain-vista.jpg")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(image)
	}))
	t.Cleanup(server.Close)

	for _, modelName := range []string{"gemini-4-hydrogen", "gemini-helium", "gemini-4-neon", "gemini-4-carbon"} {
		t.Run(modelName, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer cancel()
			model, err := clients.NewGoogleClient(modelName)
			if err != nil {
				t.Fatal(err)
			}
			agent, err := prebuilt.CreateAgentMap(model, []tools.Tool{liveLookupTool{}}, 5)
			if err != nil {
				t.Fatal(err)
			}
			result, err := agent.Invoke(clients.WithGeneration(ctx, clients.GenerationConfig{ReasoningEffort: "low"}), map[string]any{
				"messages": []llms.MessageContent{llms.TextParts(llms.ChatMessageTypeHuman, "Use lookup_total and tell me the total in one sentence.")},
			})
			if err != nil {
				t.Fatal(err)
			}
			messages, err := loadResultMessages(result)
			if err != nil {
				t.Fatal(err)
			}
			answer, err := extractLastAIMessage(messages)
			if err != nil || !strings.Contains(answer, "42") || len(messages) < 4 {
				t.Fatalf("unexpected answer %q after %d messages: %v", answer, len(messages), err)
			}

			workflow := checkExampleWorkflow(t, "GOOGLE", modelName, "", server.URL)
			t.Logf("%s: %s / %v / %v", modelName, answer, workflow["description"], workflow["caption"])
		})
	}
}

// Opt-in: go test -tags provider_live ./graphs -run TestLiveGeminiDecision -v
// Asks the example decision, one question of each type about a photo.
func TestLiveGeminiDecision(t *testing.T) {
	if env := os.Getenv("VISION_PROBE_ENV"); env != "" {
		if err := godotenv.Load(env); err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("GEMINI_API_KEY") == "" {
		t.Skip("GEMINI_API_KEY not set")
	}
	answers, record := runExampleDecision(t, exampleDecisionNode("GOOGLE", "gemini-decision-2", "google_decisions"), "")
	if scene := answers["scene"].(map[string]any); scene["choice"] != "landscape" {
		t.Fatalf("unexpected scene: %v", scene)
	}
	t.Logf("%v\n%v tokens in %v ms", answers, record["usage"], record["latency_ms"])
}
