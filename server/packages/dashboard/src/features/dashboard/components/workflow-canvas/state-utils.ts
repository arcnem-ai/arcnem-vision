import {
	findUnfitModelNode,
	getCompatibleDecisionModels,
	getCompatibleWorkerModels,
	MAX_NODE_ITERATIONS,
	normalizeGraphData,
} from "@arcnem-vision/shared";
import type {
	WorkflowDraft,
	WorkflowModelOption,
	WorkflowToolOption,
} from "@/features/dashboard/types";
import type { EditorNode } from "./shared";

/**
 * Says why a graph cannot be saved, or null when it can. The rules of a graph
 * are the shared ones that the API applies. The checks here add the catalogs
 * and the edges and limits that only the canvas manages.
 */
export function validateCanvasGraph({
	nodes,
	entryNode,
	edges,
	modelCatalog,
	toolCatalog,
}: {
	nodes: EditorNode[];
	entryNode: string;
	edges: WorkflowDraft["edges"];
	modelCatalog: WorkflowModelOption[];
	toolCatalog: WorkflowToolOption[];
}) {
	let graph: ReturnType<typeof normalizeGraphData>;
	try {
		graph = normalizeGraphData({ nodes, edges, entryNode: entryNode.trim() });
	} catch (error) {
		return error instanceof Error ? error.message : "The graph is not valid.";
	}

	const workerModelIds = new Set(
		getCompatibleWorkerModels(modelCatalog).map((model) => model.id),
	);
	const decisionModelIds = new Set(
		getCompatibleDecisionModels(modelCatalog).map((model) => model.id),
	);
	const toolIds = new Set(toolCatalog.map((tool) => tool.id));

	for (const {
		nodeKey,
		nodeType,
		modelId,
		toolIds: assigned,
		config,
	} of graph.nodes) {
		if (nodeType === "condition" || nodeType === "tool") {
			if (modelId) return `Node ${nodeKey} cannot set a model.`;
		} else {
			const isDecision = nodeType === "decision";
			const modelIds = isDecision ? decisionModelIds : workerModelIds;
			if (!modelId || !modelIds.has(modelId)) {
				return `Node ${nodeKey} must use a ${isDecision ? "decision" : "worker"} model.`;
			}
		}
		if (assigned.some((toolId) => !toolIds.has(toolId))) {
			return `Node ${nodeKey} references an unknown tool.`;
		}

		const targets = graph.edges
			.filter((edge) => edge.fromNode === nodeKey)
			.map((edge) => edge.toNode);
		if (
			nodeType === "worker" &&
			config.max_iterations != null &&
			(!Number.isInteger(config.max_iterations) ||
				Number(config.max_iterations) < 1 ||
				Number(config.max_iterations) > MAX_NODE_ITERATIONS)
		) {
			return `Worker ${nodeKey} max_iterations must be between 1 and ${MAX_NODE_ITERATIONS}.`;
		}
		if (
			nodeType === "supervisor" &&
			config.finish_target &&
			!targets.includes(String(config.finish_target))
		) {
			return `Supervisor ${nodeKey} is missing an edge to finish_target ${config.finish_target}.`;
		}
		if (nodeType === "condition") {
			if (
				config.case_sensitive != null &&
				typeof config.case_sensitive !== "boolean"
			) {
				return `Condition node ${nodeKey} case_sensitive must be a boolean.`;
			}
			if (targets.length !== 2) {
				return `Condition node ${nodeKey} must have exactly two managed edges.`;
			}
		}
	}

	return findUnfitModelNode(graph.nodes, modelCatalog);
}

export function buildUniqueNodeKey(
	candidate: string,
	existingNodeKeys: string[],
) {
	const normalized = candidate.trim().toLowerCase().replace(/\s+/g, "_");
	const base =
		normalized.replace(/[^a-z0-9._:-]/g, "_").replace(/^_+|_+$/g, "") || "node";
	const existing = new Set(existingNodeKeys);
	if (!existing.has(base)) return base;
	let index = 2;
	while (existing.has(`${base}_${index}`)) {
		index += 1;
	}
	return `${base}_${index}`;
}
