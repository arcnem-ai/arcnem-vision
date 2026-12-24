//go:build provider_live

package graphs

import (
	"os"
	"testing"

	"github.com/joho/godotenv"
)

// Opt-in: go test -tags provider_live ./graphs -run TestLiveJev -v
// Asks the example decision, one question of each type about a photo.
func TestLiveJev(t *testing.T) {
	if env := os.Getenv("VISION_PROBE_ENV"); env != "" {
		if err := godotenv.Load(env); err != nil {
			t.Fatal(err)
		}
	}
	if os.Getenv("TYPESAFE_API_KEY") == "" {
		t.Skip("TYPESAFE_API_KEY not set")
	}
	answers, record := runExampleDecision(t, exampleDecisionNode("TYPESAFE", "jev-1.16.0", "typesafe_systemone"), "")
	if record["model_version"] != "jev-1.16.0" {
		t.Fatalf("the pinned model did not answer: %v", record["model_version"])
	}
	if scene := answers["scene"].(map[string]any); scene["choice"] != "landscape" {
		t.Fatalf("unexpected scene: %v", scene)
	}
	t.Logf("%v\n%v tokens in %v ms", answers, record["usage"], record["latency_ms"])
}
