package graphs

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	dbmodels "github.com/arcnem-ai/arcnem-vision/models/db/gen/models"
)

// PinSnapshot returns the workflow as a run stores it, and the hash that names
// this version of it. The API pins the runs that it accepts in the same way
// (buildWorkflowExecutionSnapshot in service.helpers.ts), and the reviews of a
// version are counted by the hash, so both must give the same one: a change here
// is a change there. An object in a config with whole numbers as keys, or a text
// with U+2028 or U+2029, can still give two hashes, which only counts the version
// twice.
func PinSnapshot(snapshot *Snapshot) (content string, hash string, err error) {
	graph := snapshot.AgentGraph
	texts := jsonTexts{}
	nodes := make([]any, 0, len(snapshot.Nodes))
	for _, item := range sorted(snapshot.Nodes, func(a, b *SnapshotNode) int {
		return cmp.Compare(a.Node.NodeKey, b.Node.NodeKey)
	}) {
		node := item.Node
		tools := make([]any, 0, len(item.Tools))
		for _, tool := range sorted(item.Tools, func(a, b *dbmodels.Tool) int {
			return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
		}) {
			tools = append(tools, map[string]any{
				"id":            tool.ID,
				"name":          tool.Name,
				"description":   tool.Description,
				"input_schema":  texts.compact(&tool.InputSchema),
				"output_schema": texts.compact(&tool.OutputSchema),
			})
		}
		var model any
		if item.Model != nil {
			model = map[string]any{
				"id":            item.Model.ID,
				"provider":      item.Model.Provider,
				"name":          item.Model.Name,
				"type":          item.Model.Type,
				"embedding_dim": item.Model.EmbeddingDim,
				"version":       item.Model.Version,
				"input_schema":  texts.compact(item.Model.InputSchema),
				"output_schema": texts.compact(item.Model.OutputSchema),
				"config":        texts.compact(&item.Model.Config),
			}
		}
		nodes = append(nodes, map[string]any{
			"node": map[string]any{
				"id":             node.ID,
				"node_key":       node.NodeKey,
				"node_type":      node.NodeType,
				"input_key":      node.InputKey,
				"output_key":     node.OutputKey,
				"config":         texts.compact(&node.Config),
				"agent_graph_id": node.AgentGraphID,
				"model_id":       node.ModelID,
			},
			"model": model,
			"tools": tools,
		})
	}
	edges := make([]any, 0, len(snapshot.Edges))
	for _, edge := range sorted(snapshot.Edges, func(a, b *dbmodels.AgentGraphEdge) int {
		return cmp.Or(cmp.Compare(a.FromNode, b.FromNode), cmp.Compare(a.ToNode, b.ToNode))
	}) {
		edges = append(edges, map[string]any{
			"id":             edge.ID,
			"from_node":      edge.FromNode,
			"to_node":        edge.ToNode,
			"agent_graph_id": edge.AgentGraphID,
		})
	}
	pinned := map[string]any{
		"agent_graph": map[string]any{
			"id":                              graph.ID,
			"name":                            graph.Name,
			"description":                     graph.Description,
			"entry_node":                      graph.EntryNode,
			"state_schema":                    texts.compact(graph.StateSchema),
			"agent_graph_template_id":         graph.AgentGraphTemplateID,
			"agent_graph_template_version_id": graph.AgentGraphTemplateVersionID,
			"organization_id":                 graph.OrganizationID,
		},
		"nodes": nodes,
		"edges": edges,
	}
	if texts.err != nil {
		return "", "", fmt.Errorf("failed to pin workflow %s: %w", graph.ID, texts.err)
	}

	// A map is written with its keys in order.
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(pinned); err != nil {
		return "", "", fmt.Errorf("failed to pin workflow %s: %w", graph.ID, err)
	}
	plain := bytes.TrimSuffix(encoded.Bytes(), []byte("\n"))
	sum := sha256.Sum256(plain)
	return string(plain), hex.EncodeToString(sum[:]), nil
}

func sorted[T any](items []T, compare func(a, b T) int) []T {
	items = slices.Clone(items)
	slices.SortFunc(items, compare)
	return items
}

// jsonTexts writes jsonb columns as JSON.stringify does, and keeps the first error.
type jsonTexts struct{ err error }

// compact takes the spaces out of PostgreSQL's text of a jsonb value and writes
// its numbers as JavaScript does. The keys keep their order.
func (t *jsonTexts) compact(text *string) any {
	if text == nil {
		return nil
	}
	var compacted bytes.Buffer
	if err := json.Compact(&compacted, []byte(*text)); err != nil {
		t.err = cmp.Or(t.err, err)
		return nil
	}
	source := compacted.Bytes()
	out := make([]byte, 0, len(source))
	for i := 0; i < len(source); {
		end := i + 1
		switch char := source[i]; {
		case char == '"':
			for source[end] != '"' {
				if source[end] == '\\' {
					end++
				}
				end++
			}
			end++
		case char == '-' || char >= '0' && char <= '9':
			for end < len(source) && bytes.IndexByte([]byte("+-.eE0123456789"), source[end]) >= 0 {
				end++
			}
			number, err := strconv.ParseFloat(string(source[i:end]), 64)
			if err != nil {
				t.err = cmp.Or(t.err, err)
				return nil
			}
			written, err := json.Marshal(number)
			if err != nil {
				t.err = cmp.Or(t.err, err)
				return nil
			}
			out = append(out, written...)
			i = end
			continue
		}
		out = append(out, source[i:end]...)
		i = end
	}
	return string(out)
}
