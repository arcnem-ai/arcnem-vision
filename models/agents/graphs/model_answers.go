package graphs

import (
	"context"
	"fmt"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
)

const modelRecordKeyPrefix = "__model:"

func modelRecordStateKey(nodeKey string) string {
	return modelRecordKeyPrefix + nodeKey
}

// recordModelAnswers adds to a node's delta which model and host answered each
// call, and the cost when the provider gave one. A provider that answers itself
// reports nothing, so its nodes add no key.
func recordModelAnswers(ctx context.Context, snapshotNode *SnapshotNode, delta map[string]any) error {
	answers := clients.ModelAnswers(ctx)
	if len(answers) == 0 {
		return nil
	}
	record := map[string]any{
		"provider": snapshotNode.Model.Provider,
		"model":    snapshotNode.Model.Name,
		"calls":    answers,
	}
	total := 0.0
	complete := true
	for _, answer := range answers {
		if answer.CostUSD == nil {
			complete = false
			break
		}
		total += *answer.CostUSD
	}
	if complete {
		record["cost_usd"] = total
	}
	plain, err := plainJSONValue(record)
	if err != nil {
		return fmt.Errorf("encode model record: %w", err)
	}
	delta[modelRecordStateKey(snapshotNode.Node.NodeKey)] = plain
	return nil
}
