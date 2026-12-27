package graphs

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/arcnem-ai/arcnem-vision/models/agents/clients"
	"github.com/smallnest/langgraphgo/graph"
	"github.com/tmc/langchaingo/llms"
)

func buildModelClients(
	agentGraphSnapshot *Snapshot,
	newModelClient modelClientFactory,
) (map[string]any, error) {
	modelClients := make(map[string]any)
	for _, node := range agentGraphSnapshot.Nodes {
		if node.Model == nil || isDecisionNode(node) {
			continue
		}

		key := fmt.Sprintf(
			"%s:%s:%s",
			node.Model.Provider,
			node.Model.Name,
			node.Model.Version,
		)
		if _, ok := modelClients[key]; ok {
			continue
		}

		client, err := newModelClient(
			node.Model.Provider,
			node.Model.Name,
			node.Model.Version,
		)
		if err != nil {
			return nil, fmt.Errorf("failed to create model client for %s: %w", key, err)
		}

		modelClients[key] = client
	}

	return modelClients, nil
}

func buildWorkerAndToolNodes(
	agentGraphSnapshot *Snapshot,
	mcpClient *clients.MCPClient,
	modelClients map[string]any,
	newDecider deciderFactory,
	supervisorMembers map[string]string,
	images *supervisorImages,
) (map[string]*NodeToAdd, error) {
	builtNodes := make(map[string]*NodeToAdd)
	for _, node := range agentGraphSnapshot.Nodes {
		nodeType := strings.ToLower(strings.TrimSpace(node.Node.NodeType))
		if nodeType == "supervisor" || nodeType == "condition" {
			continue
		}
		if nodeType == "decision" {
			built, err := buildDecisionGraphNode(node, newDecider)
			if err != nil {
				return nil, fmt.Errorf("failed to build node %q: %w", node.Node.NodeKey, err)
			}
			builtNodes[node.Node.NodeKey] = built
			continue
		}

		modelClient := graphNodeModelClient(node, modelClients)
		if _, isMember := supervisorMembers[node.Node.NodeKey]; isMember && nodeType == "worker" {
			built, err := BuildSupervisorMemberWorkerNode(node, modelClient, mcpClient, images)
			if err != nil {
				return nil, fmt.Errorf(
					"failed to build member worker %q: %w",
					node.Node.NodeKey,
					err,
				)
			}
			builtNodes[node.Node.NodeKey] = built
			continue
		}

		built, err := BuildGraphNode(node, modelClient, mcpClient)
		if err != nil {
			return nil, fmt.Errorf(
				"failed to build node %q: %w",
				node.Node.NodeKey,
				err,
			)
		}
		builtNodes[node.Node.NodeKey] = built
	}

	return builtNodes, nil
}

func buildRoutingNodes(
	agentGraphSnapshot *Snapshot,
	modelClients map[string]any,
	builtNodes map[string]*NodeToAdd,
	supervisors map[string]*supervisorInfo,
	conditions map[string]*conditionInfo,
	images *supervisorImages,
) error {
	for _, node := range agentGraphSnapshot.Nodes {
		nodeType := strings.ToLower(strings.TrimSpace(node.Node.NodeType))
		switch nodeType {
		case "supervisor":
			result, err := BuildSupervisorRoutingNode(node, graphNodeModelClient(node, modelClients), images)
			if err != nil {
				return fmt.Errorf(
					"failed to build supervisor %q: %w",
					node.Node.NodeKey,
					err,
				)
			}
			builtNodes[node.Node.NodeKey] = result.RoutingNode
			supervisors[node.Node.NodeKey].result = result
		case "condition":
			result, err := BuildConditionNode(node)
			if err != nil {
				return fmt.Errorf(
					"failed to build condition node %q: %w",
					node.Node.NodeKey,
					err,
				)
			}
			builtNodes[node.Node.NodeKey] = result.Node
			conditions[node.Node.NodeKey].result = result
		}
	}

	return nil
}

func addBuiltNodesToGraph(
	g *graph.StateGraph[map[string]any],
	agentGraphSnapshot *Snapshot,
	builtNodes map[string]*NodeToAdd,
	supervisors map[string]*supervisorInfo,
	supervisorMembers map[string]string,
) {
	for _, node := range agentGraphSnapshot.Nodes {
		key := node.Node.NodeKey
		built, ok := builtNodes[key]
		if !ok {
			continue
		}

		timeLimit := nodeTimeLimit
		info, isSupervisor := supervisors[key]
		_, isMember := supervisorMembers[key]
		if isSupervisor {
			timeLimit = info.result.RoutingTimeout
		} else if isMember {
			timeLimit = defaultMemberWorkerTimeout
		}
		run := withNodeTimeout(built, timeLimit)
		// The model record is outside the timeout, so a step that ran out of time
		// keeps it, and inside the recorded step, so a repeat keeps it too.
		g.AddNode(built.Name, built.Description, withRecordedSteps(key, isSupervisor || isMember, withModelRecord(node, run)))
	}
}

// withNodeTimeout ends a node at its time limit, also one that ignores its
// context. langgraphgo's TimeoutNode does not recover a panic in its goroutine,
// so one bad node would end the agents process with every run in it.
func withNodeTimeout(built *NodeToAdd, timeout time.Duration) nodeFunc {
	return func(ctx context.Context, state map[string]any) (map[string]any, error) {
		nodeCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()

		type result struct {
			delta map[string]any
			err   error
		}
		done := make(chan result, 1)
		go func() {
			defer func() {
				if cause := recover(); cause != nil {
					done <- result{err: fmt.Errorf("panic in node %s: %v", built.Name, cause)}
				}
			}()
			delta, err := built.Fn(nodeCtx, state)
			done <- result{delta, err}
		}()

		select {
		case ended := <-done:
			return ended.delta, ended.err
		case <-nodeCtx.Done():
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, fmt.Errorf("node %s timed out after %v", built.Name, timeout)
		}
	}
}

func graphNodeModelClient(snapshotNode *SnapshotNode, modelClients map[string]any) any {
	if snapshotNode.Model == nil {
		return nil
	}

	key := fmt.Sprintf(
		"%s:%s:%s",
		snapshotNode.Model.Provider,
		snapshotNode.Model.Name,
		snapshotNode.Model.Version,
	)

	modelClient := modelClients[key]
	model, ok := modelClient.(llms.Model)
	if !ok {
		return modelClient
	}
	return clients.WithProviderRetry(
		model,
		snapshotNode.Node.NodeKey,
		snapshotNode.Model.Provider,
		snapshotNode.Model.Name,
	)
}

func isDecisionNode(snapshotNode *SnapshotNode) bool {
	return snapshotNode.Node != nil && strings.ToLower(strings.TrimSpace(snapshotNode.Node.NodeType)) == "decision"
}

func buildDecisionGraphNode(snapshotNode *SnapshotNode, newDecider deciderFactory) (*NodeToAdd, error) {
	if err := validateDecisionNode(snapshotNode); err != nil {
		return nil, err
	}
	decider, err := newDecider(snapshotNode.Model)
	if err != nil {
		return nil, fmt.Errorf("failed to create decider for %s/%s: %w", snapshotNode.Model.Provider, snapshotNode.Model.Name, err)
	}
	return BuildDecisionNode(snapshotNode, clients.WithDeciderRetry(
		decider,
		snapshotNode.Node.NodeKey,
		snapshotNode.Model.Provider,
		snapshotNode.Model.Name,
	))
}
