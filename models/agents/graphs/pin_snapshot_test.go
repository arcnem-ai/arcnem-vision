package graphs

import (
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// sharedSnapshotHash is also in service.helpers.test.ts, for the same workflow.
const sharedSnapshotHash = "d3ee322f5e600dd3f3ccac0652897c53867e6d70187a704e714ba1c84a80bc64"

func TestPinSnapshotGivesTheHashOfTheAPI(t *testing.T) {
	text := func(value string) *string { return &value }
	// The configs are what PostgreSQL writes for a jsonb value.
	content, hash, err := PinSnapshot(&Snapshot{
		AgentGraph: &dbmodels.AgentGraph{
			ID: "workflow-1", Name: "棚 <A&B>", EntryNode: "check_load",
			StateSchema: text(`{"type": "object"}`), OrganizationID: "org-1",
		},
		Nodes: []*SnapshotNode{
			{
				Node: &dbmodels.AgentGraphNode{
					ID: "node-2", NodeKey: "check_load", NodeType: "decision",
					InputKey: text("temp_url"), OutputKey: text("check"),
					Config:       `{"note": "Say \"yes\": 1.0,\n\tor \u0001 \\", "list": [1, 0.50, -2], "tiny": 0.0000001, "large": 1000000000000000000000, "uiPosition": {"x": 10.5, "y": 0}}`,
					AgentGraphID: "workflow-1", ModelID: text("model-1"),
				},
				Model: &dbmodels.Model{
					ID: "model-1", Provider: "OPENAI", Name: "gpt-6-luna", Type: text("decision"),
					Version: "1", Config: `{}`,
				},
			},
			{
				Node: &dbmodels.AgentGraphNode{
					ID: "node-1", NodeKey: "checkArea", NodeType: "tool", Config: `{}`, AgentGraphID: "workflow-1",
				},
				Tools: []*dbmodels.Tool{
					{ID: "t2", Name: "read_text", InputSchema: `{}`, OutputSchema: `{}`},
					{ID: "t1", Name: "readText", InputSchema: `{"a": [ ]}`, OutputSchema: `{}`},
				},
			},
		},
		Edges: []*dbmodels.AgentGraphEdge{
			{ID: "edge-2", FromNode: "check_load", ToNode: "END", AgentGraphID: "workflow-1"},
			{ID: "edge-1", FromNode: "checkArea", ToNode: "check_load", AgentGraphID: "workflow-1"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if hash != sharedSnapshotHash {
		t.Errorf("hash = %s, want %s\ncontent: %s", hash, sharedSnapshotHash, content)
	}
}
