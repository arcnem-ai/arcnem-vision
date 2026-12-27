package graphs

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/enums"
)

// What a node can need from its model. The API writes the last four into a model
// record, and offers models by the same rules, in
// server/packages/shared/src/dashboard/model-capabilities.ts.
const (
	capabilityImages           = "images"
	capabilityTools            = "tools"
	capabilityForcedTool       = "forced_tool"
	capabilityStructuredOutput = "structured_output"
	capabilityReasoning        = "reasoning"
)

var capabilityPhrases = map[string]string{
	capabilityImages:           "read images",
	capabilityTools:            "call tools",
	capabilityForcedTool:       "be made to call the routing tool",
	capabilityStructuredOutput: "return structured output",
	capabilityReasoning:        "set a reasoning effort",
}

// openRouterModelRecord is what OpenRouter said about a model when a person
// added it. One host must do everything a node needs, so hosts stay separate.
type openRouterModelRecord struct {
	InputModalities []string `json:"input_modalities"`
	Hosts           []struct {
		Supports []string `json:"supports"`
	} `json:"hosts"`
}

// validateModelCapabilities stops a graph before it runs when a node's model
// cannot do what the node needs. Only OpenRouter's models are described; every
// model of the direct providers in the catalog can do all of it.
func validateModelCapabilities(snapshot *Snapshot, supervisorMembers map[string]string) error {
	nodes := make(map[string]*SnapshotNode, len(snapshot.Nodes))
	for _, node := range snapshot.Nodes {
		nodes[node.Node.NodeKey] = node
	}
	for _, node := range snapshot.Nodes {
		nodeType := strings.ToLower(strings.TrimSpace(node.Node.NodeType))
		if node.Model == nil || node.Model.Provider != enums.ModelProviderOpenRouter || (nodeType != "worker" && nodeType != "supervisor") {
			continue
		}
		needs, err := modelNeeds(node, nodes[supervisorMembers[node.Node.NodeKey]])
		if err != nil {
			return err
		}
		missing, err := missingCapabilities(node.Model.Config, needs)
		if err != nil {
			return fmt.Errorf("node %q: model %s/%s %w", node.Node.NodeKey, node.Model.Provider, node.Model.Name, err)
		}
		if len(missing) > 0 {
			phrases := make([]string, len(missing))
			for index, capability := range missing {
				phrases[index] = capabilityPhrases[capability]
			}
			return fmt.Errorf("node %q: model %s/%s cannot %s, which the node needs", node.Node.NodeKey, node.Model.Provider, node.Model.Name, strings.Join(phrases, " or "))
		}
	}
	return nil
}

func modelNeeds(node *SnapshotNode, supervisor *SnapshotNode) ([]string, error) {
	var config struct {
		ReasoningEffort      string `json:"reasoning_effort"`
		ProviderStrictOutput bool   `json:"provider_strict_output"`
	}
	if err := json.Unmarshal([]byte(node.Node.Config), &config); err != nil {
		return nil, fmt.Errorf("node %q: invalid config json: %w", node.Node.NodeKey, err)
	}
	// A supervisor's member reads the conversation, not its own input.
	reader := node
	if supervisor != nil {
		reader = supervisor
	}
	input, err := parseNodeInputConfig(reader.Node.Config)
	if err != nil {
		return nil, fmt.Errorf("node %q: invalid input config json: %w", reader.Node.NodeKey, err)
	}

	var needs []string
	if readsImage(strings.ToLower(strings.TrimSpace(input.InputMode)), reader.Node.InputKey) {
		needs = append(needs, capabilityImages)
	}
	if strings.EqualFold(strings.TrimSpace(node.Node.NodeType), "supervisor") {
		needs = append(needs, capabilityForcedTool)
	} else {
		if len(node.Tools) > 0 {
			needs = append(needs, capabilityTools)
		}
		if config.ProviderStrictOutput {
			needs = append(needs, capabilityStructuredOutput)
		}
	}
	if config.ReasoningEffort != "" {
		needs = append(needs, capabilityReasoning)
	}
	return needs, nil
}

// readsImage says whether a node's input is known to be an image before it runs.
// Without an input mode, the well-known image URL keys are sent as images.
func readsImage(mode string, inputKey *string) bool {
	if mode != "" {
		return mode == "image_url"
	}
	return inputKey != nil && (*inputKey == "temp_url" || *inputKey == "segmented_temp_url")
}

func missingCapabilities(modelConfig string, needs []string) ([]string, error) {
	var config struct {
		OpenRouter *openRouterModelRecord `json:"openrouter"`
	}
	if err := json.Unmarshal([]byte(modelConfig), &config); err != nil || config.OpenRouter == nil {
		return nil, fmt.Errorf("has no record of what it can do; add it again in the workflow editor")
	}
	var images, others []string
	for _, need := range needs {
		if need != capabilityImages {
			others = append(others, need)
		} else if !slices.Contains(config.OpenRouter.InputModalities, "image") {
			images = append(images, need)
		}
	}
	closest := others
	for _, host := range config.OpenRouter.Hosts {
		var missing []string
		for _, need := range others {
			if !slices.Contains(host.Supports, need) {
				missing = append(missing, need)
			}
		}
		if len(missing) < len(closest) {
			closest = missing
		}
	}
	return append(images, closest...), nil
}
