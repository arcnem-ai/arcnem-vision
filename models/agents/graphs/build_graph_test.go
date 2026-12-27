package graphs

import (
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// The error of a build is shown on the run, for every provider the same way.
func TestBuildGraphNamesTheMissingSetting(t *testing.T) {
	worker := func(provider string) *SnapshotNode {
		return &SnapshotNode{
			Node:  &dbmodels.AgentGraphNode{NodeKey: "gate", NodeType: "worker", InputKey: stringPtr("text"), OutputKey: stringPtr("answer"), Config: `{"input_mode":"text"}`},
			Model: &dbmodels.Model{Provider: provider, Name: "m", Config: `{}`},
		}
	}
	// The API records what an OpenRouter model can do; without it the model is refused first.
	openRouter := worker("OPENROUTER")
	openRouter.Model.Config = `{"openrouter":{"input_modalities":["text"]}}`
	for _, test := range []struct {
		name string
		node *SnapshotNode
		want string
	}{
		{"OpenAI", worker("OPENAI"), "model OPENAI/m: OPENAI_API_KEY not set"},
		{"Anthropic", worker("ANTHROPIC"), "model ANTHROPIC/m: ANTHROPIC_API_KEY not set"},
		{"Google", worker("GOOGLE"), "model GOOGLE/m: GEMINI_API_KEY not set"},
		{"OpenRouter", openRouter, "model OPENROUTER/m: OPENROUTER_API_KEY not set"},
		{"OpenAI decision", exampleDecisionNode("OPENAI", "m", "openai_decisions"), `failed to build node "gate": model OPENAI/m: OPENAI_API_KEY not set`},
		{"Google decision", exampleDecisionNode("GOOGLE", "m", "google_decisions"), `failed to build node "gate": model GOOGLE/m: GEMINI_API_KEY not set`},
		{"TypeSafe decision", exampleDecisionNode("TYPESAFE", "m", "typesafe_systemone"), `failed to build node "gate": model TYPESAFE/m: TYPESAFE_API_KEY not set`},
	} {
		t.Run(test.name, func(t *testing.T) {
			for _, setting := range []string{"OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "TYPESAFE_API_KEY"} {
				t.Setenv(setting, "")
			}
			_, err := BuildGraph(&Snapshot{
				AgentGraph: &dbmodels.AgentGraph{EntryNode: "gate"},
				Nodes:      []*SnapshotNode{test.node},
				Edges:      []*dbmodels.AgentGraphEdge{{FromNode: "gate", ToNode: "END"}},
			}, nil)
			if want := "the workflow cannot be built: " + test.want; err == nil || err.Error() != want {
				t.Fatalf("error = %v, want %q", err, want)
			}
		})
	}
}
