package graphs

import (
	"strings"
	"testing"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

func TestOpenRouterModelMustDoWhatTheNodeNeeds(t *testing.T) {
	t.Setenv("OPENROUTER_API_KEY", "test-key")
	record := func(modalities string, hosts ...string) string {
		for index, host := range hosts {
			hosts[index] = `{"name":"h","supports":[` + host + `]}`
		}
		return `{"openrouter":{"input_modalities":[` + modalities + `],"hosts":[` + strings.Join(hosts, ",") + `]}}`
	}
	const everything = `"tools","forced_tool","structured_output","reasoning"`
	const image = `"text","image"`

	for _, tc := range []struct {
		name, node, config, want string
		change                   func(node *SnapshotNode)
	}{
		{name: "fits", node: "describe", config: record(image, everything)},
		{name: "no images", node: "describe", config: record(`"text"`, everything), want: "cannot read images"},
		{name: "no structured output", node: "describe", config: record(image, `"tools","reasoning"`), want: "cannot return structured output"},
		{name: "no reasoning", node: "describe", config: record(image, `"structured_output"`), want: "cannot set a reasoning effort"},
		{name: "no single host does both", node: "describe", config: record(image, `"structured_output"`, `"reasoning"`), want: "which the node needs"},
		{name: "one of the hosts does both", node: "describe", config: record(image, `"structured_output"`, everything)},
		{name: "no forced tool", node: "review", config: record(image, `"tools","reasoning"`), want: "cannot be made to call the routing tool"},
		{name: "no tools", node: "writer", config: record(image, `"reasoning"`), want: "cannot call tools", change: func(node *SnapshotNode) {
			node.Tools = []*dbmodels.Tool{{Name: "lookup"}}
		}},
		{name: "text only is enough for text", node: "writer", config: record(`"text"`, `"reasoning"`)},
		{name: "not described", node: "writer", config: `{}`, want: "has no record of what it can do"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snapshot := exampleWorkflowSnapshot("OPENROUTER", "test-model")
			for _, node := range snapshot.Nodes {
				if node.Node.NodeKey != tc.node {
					continue
				}
				model := *node.Model
				model.Name, model.Config = "other-model", tc.config
				node.Model = &model
				if tc.change != nil {
					tc.change(node)
				}
			}
			_, _, members, err := collectRoutingNodeInfo(snapshot)
			if err != nil {
				t.Fatal(err)
			}
			err = validateModelCapabilities(snapshot, members)
			if tc.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), tc.node) || !strings.Contains(err.Error(), "other-model") {
				t.Fatalf("unexpected error %v", err)
			}
			if _, buildErr := BuildGraph(snapshot, nil); buildErr == nil || !strings.Contains(buildErr.Error(), tc.want) {
				t.Fatalf("the graph must not build: %v", buildErr)
			}
		})
	}
}

// A member reads the supervisor's conversation, which starts with its image.
func TestMemberOfAnImageSupervisorNeedsImages(t *testing.T) {
	snapshot := exampleWorkflowSnapshot("OPENROUTER", "test-model")
	for _, node := range snapshot.Nodes {
		switch node.Node.NodeKey {
		case "review":
			node.Node.InputKey = stringPtr("temp_url")
		case "writer":
			model := *node.Model
			model.Config = strings.Replace(openRouterCapableConfig, `"text","image"`, `"text"`, 1)
			node.Model = &model
		}
	}
	_, err := BuildGraph(snapshot, nil)
	if err == nil || !strings.Contains(err.Error(), `node "writer"`) || !strings.Contains(err.Error(), "read images") {
		t.Fatalf("unexpected error %v", err)
	}
}
