package graphs

import (
	"context"
	"log"
	"maps"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
)

const modelRecordKeyPrefix = "__model:"

func modelRecordStateKey(nodeKey string) string {
	return modelRecordKeyPrefix + nodeKey
}

type nodeFunc = func(ctx context.Context, state map[string]any) (map[string]any, error)

// nodeFailure is a failed node's error with its model record. The graph drops
// the state of a failed node, so the record goes to the RunTracker with the error.
type nodeFailure struct {
	error
	record map[string]any
}

func (f *nodeFailure) Unwrap() error { return f.error }

// withModelRecord adds to a node's result which model and host answered each
// call, and the cost when the provider gave one. A failed node was still
// answered and paid for, so its error has the same record.
func withModelRecord(snapshotNode *SnapshotNode, run nodeFunc) nodeFunc {
	return func(ctx context.Context, state map[string]any) (map[string]any, error) {
		ctx = clients.WithModelAnswers(ctx)
		delta, err := run(ctx, state)
		record := modelRecord(snapshotNode, clients.ModelAnswers(ctx))
		if len(record) == 0 {
			return delta, err
		}
		if err != nil {
			return nil, &nodeFailure{error: err, record: record}
		}
		if delta == nil {
			delta = make(map[string]any, len(record))
		}
		maps.Copy(delta, record)
		return delta, nil
	}
}

// modelRecord is the state entry for a node's answers. A provider that answers
// itself reports nothing, so its nodes get no entry.
func modelRecord(snapshotNode *SnapshotNode, answers []clients.ModelAnswer) map[string]any {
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
		log.Printf("graph model_record_error node=%s err=%v", snapshotNode.Node.NodeKey, err)
		return nil
	}
	return map[string]any{modelRecordStateKey(snapshotNode.Node.NodeKey): plain}
}
