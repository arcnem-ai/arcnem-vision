package graphs

import (
	"errors"
	"fmt"
	"strings"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
)

// BuildGraphNode dispatches to the appropriate builder based on node type.
// BuildGraph builds supervisor, condition and decision nodes itself.
func BuildGraphNode(
	node *SnapshotNode,
	modelClient any,
	mcpClient *clients.MCPClient,
) (*NodeToAdd, error) {
	if node == nil {
		return nil, errors.New("node is nil in build function")
	}
	if node.Node == nil {
		return nil, errors.New("node metadata is nil in build function")
	}

	switch strings.ToLower(strings.TrimSpace(node.Node.NodeType)) {
	case "worker":
		return BuildWorkerNode(node, modelClient, mcpClient)
	case "tool":
		return BuildToolNode(node, mcpClient)
	default:
		return nil, fmt.Errorf("unknown node type %q", node.Node.NodeType)
	}
}
