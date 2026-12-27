//go:build provider_live

package graphs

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
	"github.com/joho/godotenv"
	"github.com/smallnest/langgraphgo/prebuilt"
	"github.com/tmc/langchaingo/llms"
	"github.com/tmc/langchaingo/tools"
)

// Opt-in: go test -tags provider_live ./graphs -run TestLiveOpenRouter -v
// Runs a tool loop and the example workflow on models that had hosts with zero
// data retention when this was written. OPENROUTER_LIVE_MODELS (comma separated)
// names others; they need images, tools, structured output and reasoning.
func TestLiveOpenRouter(t *testing.T) {
	if env := os.Getenv("VISION_PROBE_ENV"); env != "" {
		if err := godotenv.Load(env); err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("OPENROUTER_API_KEY") == "" {
		t.Skip("OPENROUTER_API_KEY not set")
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

	models := os.Getenv("OPENROUTER_LIVE_MODELS")
	if models == "" {
		models = "mistralai/mistral-5-flash,qwen/qwen4-35b-a3b"
	}
	for _, modelName := range strings.Split(models, ",") {
		t.Run(modelName, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer cancel()
			model, err := clients.NewOpenRouterClient(modelName)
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

			workflow := checkExampleWorkflow(t, "OPENROUTER", modelName, "", server.URL)
			record, _ := workflow[modelRecordStateKey("describe")].(map[string]any)
			calls, _ := record["calls"].([]any)
			if len(calls) == 0 || calls[0].(map[string]any)["host"] == nil {
				t.Fatalf("the run must say which host answered: %v", record)
			}
			encoded, _ := json.Marshal(record)
			t.Logf("%s: %s / %v / %v / %s", modelName, answer, workflow["description"], workflow["caption"], encoded)
		})
	}
}
