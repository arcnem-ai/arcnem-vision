import {
	CONDITION_OPERATORS,
	DECISION_INPUT_MODES,
	findUnfitModelNode,
	getCompatibleDecisionModels,
	getCompatibleWorkerModels,
	isNumericConditionOperator,
	normalizeConditionSourcePath,
	normalizeDecisionQuestions,
	parseConditionNumber,
} from "@arcnem-vision/shared";
import type {
	WorkflowDraft,
	WorkflowModelOption,
	WorkflowToolOption,
} from "@/features/dashboard/types";
import type { EditorNode } from "./shared";

const CANVAS_NODE_TYPES = [
	"worker",
	"supervisor",
	"condition",
	"tool",
	"decision",
];

const KEY_PATTERN = /^[a-zA-Z0-9._:-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asStringArray(value: unknown) {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function isConditionTarget(value: string) {
	return value === "END" || KEY_PATTERN.test(value);
}

function appendAdjacency(
	adjacency: Map<string, string[]>,
	fromNode: string,
	toNode: string,
) {
	const next = adjacency.get(fromNode) ?? [];
	if (!next.includes(toNode)) {
		next.push(toNode);
	}
	adjacency.set(fromNode, next);
}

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
	if (nodes.length === 0) return "Add at least one node to the canvas.";

	const workerModelIds = new Set(
		getCompatibleWorkerModels(modelCatalog).map((model) => model.id),
	);
	const decisionModelIds = new Set(
		getCompatibleDecisionModels(modelCatalog).map((model) => model.id),
	);
	const toolIds = new Set(toolCatalog.map((tool) => tool.id));
	const seenNodeKeys = new Set<string>();
	const nodeTypeByKey = new Map<string, string>();

	for (const node of nodes) {
		if (node.nodeKey.trim().length < 2) {
			return "Every node key must be at least 2 characters.";
		}
		if (!KEY_PATTERN.test(node.nodeKey.trim())) {
			return "Node keys can only use letters, numbers, dots, colons, dashes, and underscores.";
		}
		const normalized = node.nodeKey.trim();
		if (seenNodeKeys.has(normalized)) {
			return `Duplicate node key: ${normalized}.`;
		}
		seenNodeKeys.add(normalized);
		nodeTypeByKey.set(normalized, node.nodeType);

		if (!CANVAS_NODE_TYPES.includes(node.nodeType)) {
			return `Node ${normalized} must be worker, supervisor, condition, tool, or decision.`;
		}

		for (const stateKey of [node.inputKey, node.outputKey]) {
			if (!stateKey) continue;
			if (!KEY_PATTERN.test(stateKey.trim())) {
				return `Node ${normalized} has an invalid state key.`;
			}
		}

		if (node.nodeType === "worker" || node.nodeType === "supervisor") {
			if (!node.modelId) {
				return `Node ${normalized} requires a model.`;
			}
			if (!workerModelIds.has(node.modelId)) {
				return `Node ${normalized} must use a worker model.`;
			}
		}

		const config = isRecord(node.config) ? node.config : {};
		if (node.nodeType === "decision") {
			if (!node.modelId) {
				return `Decision node ${normalized} requires a model.`;
			}
			if (!decisionModelIds.has(node.modelId)) {
				return `Decision node ${normalized} must use a decision model.`;
			}
			if (node.toolIds.length > 0) {
				return `Decision node ${normalized} cannot have tools assigned.`;
			}
			if (!node.inputKey?.trim()) {
				return `Decision node ${normalized} needs an input key.`;
			}
			if (!node.outputKey?.trim()) {
				return `Decision node ${normalized} needs an output key.`;
			}
			const inputMode =
				typeof config.input_mode === "string" ? config.input_mode.trim() : "";
			if (!(DECISION_INPUT_MODES as readonly string[]).includes(inputMode)) {
				return `Decision node ${normalized} input mode must be image_url, text or json.`;
			}
			try {
				normalizeDecisionQuestions(config.questions, normalized);
			} catch (error) {
				return error instanceof Error
					? error.message
					: `Decision node ${normalized} has invalid questions.`;
			}
		}
		if (node.nodeType === "worker") {
			const uniqueToolIds = new Set(node.toolIds);
			if (uniqueToolIds.size !== node.toolIds.length) {
				return `Worker ${normalized} has duplicate tool assignments.`;
			}
			for (const toolId of uniqueToolIds) {
				if (!toolIds.has(toolId)) {
					return `Worker ${normalized} references an unknown tool.`;
				}
			}
			if (
				config.max_iterations != null &&
				(!Number.isInteger(config.max_iterations) ||
					Number(config.max_iterations) < 1 ||
					Number(config.max_iterations) > 100)
			) {
				return `Worker ${normalized} max_iterations must be between 1 and 100.`;
			}
		}

		if (node.nodeType === "supervisor") {
			if (node.toolIds.length > 0) {
				return `Supervisor ${normalized} cannot have tools assigned.`;
			}
			const members = asStringArray(config.members);
			if (members.length === 0) {
				return `Supervisor ${normalized} needs at least one member.`;
			}
			if (new Set(members).size !== members.length) {
				return `Supervisor ${normalized} has duplicate members in config.members.`;
			}
			const finishTarget =
				typeof config.finish_target === "string"
					? config.finish_target.trim()
					: "";
			if (finishTarget === "END") {
				return `Supervisor ${normalized} finish_target must reference a node or be left empty to end directly.`;
			}
			if (finishTarget && !KEY_PATTERN.test(finishTarget)) {
				return `Supervisor ${normalized} has an invalid finish_target.`;
			}
		}

		if (node.nodeType === "condition") {
			if (node.modelId) {
				return `Condition node ${normalized} cannot set a model.`;
			}
			if (node.toolIds.length > 0) {
				return `Condition node ${normalized} cannot have tools assigned.`;
			}
			if (
				typeof config.source_key !== "string" ||
				!KEY_PATTERN.test(config.source_key.trim())
			) {
				return `Condition node ${normalized} needs a valid source_key.`;
			}
			const operator =
				typeof config.operator === "string"
					? config.operator.trim().toLowerCase()
					: "";
			if (!(CONDITION_OPERATORS as readonly string[]).includes(operator)) {
				return `Condition node ${normalized} operator must be contains, equals, gt, gte, lt, or lte.`;
			}
			if (typeof config.value !== "string") {
				return `Condition node ${normalized} must compare against a string value.`;
			}
			if (
				isNumericConditionOperator(operator) &&
				parseConditionNumber(config.value) === null
			) {
				return `Condition node ${normalized} value must be a finite number for ${operator}.`;
			}
			try {
				normalizeConditionSourcePath(config.source_path, normalized);
			} catch (error) {
				return error instanceof Error
					? error.message
					: `Condition node ${normalized} has an invalid source path.`;
			}
			if (
				config.case_sensitive != null &&
				typeof config.case_sensitive !== "boolean"
			) {
				return `Condition node ${normalized} case_sensitive must be a boolean.`;
			}
			const trueTarget =
				typeof config.true_target === "string" ? config.true_target.trim() : "";
			const falseTarget =
				typeof config.false_target === "string"
					? config.false_target.trim()
					: "";
			if (!trueTarget || !isConditionTarget(trueTarget)) {
				return `Condition node ${normalized} needs a valid true_target.`;
			}
			if (!falseTarget || !isConditionTarget(falseTarget)) {
				return `Condition node ${normalized} needs a valid false_target.`;
			}
			if (trueTarget === falseTarget) {
				return `Condition node ${normalized} must branch to two different targets.`;
			}
		}

		if (node.nodeType === "tool") {
			if (node.modelId) {
				return `Tool node ${normalized} cannot set a model.`;
			}
			if (node.toolIds.length !== 1) {
				return `Tool node ${normalized} needs exactly one tool.`;
			}
			if (!toolIds.has(node.toolIds[0])) {
				return `Tool node ${normalized} references an unknown tool.`;
			}
			const inputMapping = config.input_mapping;
			const outputMapping = config.output_mapping;
			for (const [mappingName, mapping] of [
				["input_mapping", inputMapping],
				["output_mapping", outputMapping],
			] as const) {
				if (mapping == null) continue;
				if (!isRecord(mapping)) {
					return `Tool node ${normalized} ${mappingName} must be an object.`;
				}
				for (const value of Object.values(mapping)) {
					if (mappingName === "input_mapping" && typeof value !== "string") {
						continue;
					}
					if (typeof value !== "string" || value.trim().length === 0) {
						return `Tool node ${normalized} has an invalid ${mappingName} value.`;
					}
					if (
						mappingName === "input_mapping" &&
						value.trim().startsWith("_const:")
					) {
						continue;
					}
					if (!KEY_PATTERN.test(value.trim())) {
						return `Tool node ${normalized} has an invalid ${mappingName} key reference.`;
					}
				}
			}
		}
	}

	const unfit = findUnfitModelNode(nodes, modelCatalog);
	if (unfit) return unfit;

	if (!seenNodeKeys.has(entryNode.trim())) {
		return "Entry node must match one node key in the canvas.";
	}

	for (const node of nodes) {
		if (node.nodeType === "supervisor") {
			const config = isRecord(node.config) ? node.config : {};
			const members = asStringArray(config.members);
			for (const member of members) {
				if (!seenNodeKeys.has(member)) {
					return `Supervisor ${node.nodeKey} references unknown member ${member}.`;
				}
				if (nodeTypeByKey.get(member) !== "worker") {
					return `Supervisor ${node.nodeKey} member ${member} must be a worker.`;
				}
			}
			const finishTarget =
				typeof config.finish_target === "string"
					? config.finish_target.trim()
					: "";
			if (finishTarget && !seenNodeKeys.has(finishTarget)) {
				return `Supervisor ${node.nodeKey} references unknown finish_target ${finishTarget}.`;
			}
		}

		if (node.nodeType === "condition") {
			const config = isRecord(node.config) ? node.config : {};
			for (const key of ["true_target", "false_target"] as const) {
				const target =
					typeof config[key] === "string" ? config[key].trim() : "";
				if (target === "END") continue;
				if (!seenNodeKeys.has(target)) {
					return `Condition ${node.nodeKey} references unknown ${key} ${target}.`;
				}
			}
		}
	}

	const seenEdges = new Set<string>();
	for (const edge of edges) {
		if (!seenNodeKeys.has(edge.fromNode)) {
			return `Edge ${edge.fromNode} -> ${edge.toNode} references a missing source node.`;
		}
		if (edge.toNode !== "END" && !seenNodeKeys.has(edge.toNode)) {
			return `Edge ${edge.fromNode} -> ${edge.toNode} references a missing node.`;
		}
		if (edge.fromNode === edge.toNode) {
			return `Edge ${edge.fromNode} cannot point to itself.`;
		}
		const edgeKey = `${edge.fromNode}->${edge.toNode}`;
		if (seenEdges.has(edgeKey)) {
			return `Duplicate edge: ${edgeKey}.`;
		}
		seenEdges.add(edgeKey);
	}

	for (const node of nodes) {
		if (node.nodeType === "supervisor") {
			const config = isRecord(node.config) ? node.config : {};
			const finishTarget =
				typeof config.finish_target === "string"
					? config.finish_target.trim()
					: "";
			if (finishTarget) {
				const hasExplicitFinishEdge = edges.some(
					(edge) =>
						edge.fromNode === node.nodeKey && edge.toNode === finishTarget,
				);
				if (!hasExplicitFinishEdge) {
					return `Supervisor ${node.nodeKey} is missing an edge to finish_target ${finishTarget}.`;
				}
			}
		}

		if (node.nodeType !== "condition") continue;
		const config = isRecord(node.config) ? node.config : {};
		const expectedTargets = new Set([
			String(config.true_target ?? "").trim(),
			String(config.false_target ?? "").trim(),
		]);
		const actualTargets = new Set(
			edges
				.filter((edge) => edge.fromNode === node.nodeKey)
				.map((edge) => edge.toNode),
		);
		if (expectedTargets.size !== 2) {
			return `Condition node ${node.nodeKey} must have exactly two managed edges.`;
		}
		if (actualTargets.size === 0) {
			continue;
		}
		if (actualTargets.size !== 2) {
			return `Condition node ${node.nodeKey} must have exactly two managed edges.`;
		}
		for (const target of expectedTargets) {
			if (!actualTargets.has(target)) {
				return `Condition node ${node.nodeKey} is missing an edge to ${target}.`;
			}
		}
	}

	const adjacency = new Map<string, string[]>();
	for (const edge of edges) {
		appendAdjacency(adjacency, edge.fromNode, edge.toNode);
	}

	for (const node of nodes) {
		const config = isRecord(node.config) ? node.config : {};
		switch (node.nodeType) {
			case "supervisor": {
				const members = asStringArray(config.members);
				for (const member of members) {
					appendAdjacency(adjacency, node.nodeKey, member);
					appendAdjacency(adjacency, member, node.nodeKey);
				}
				const finishTarget =
					typeof config.finish_target === "string"
						? config.finish_target.trim()
						: "";
				appendAdjacency(adjacency, node.nodeKey, finishTarget || "END");
				break;
			}
			case "condition": {
				const trueTarget =
					typeof config.true_target === "string"
						? config.true_target.trim()
						: "";
				const falseTarget =
					typeof config.false_target === "string"
						? config.false_target.trim()
						: "";
				appendAdjacency(adjacency, node.nodeKey, trueTarget);
				appendAdjacency(adjacency, node.nodeKey, falseTarget);
				break;
			}
			default:
				break;
		}
	}

	const entry = entryNode.trim();
	const visited = new Set<string>();
	const queue = [entry];
	let reachesEnd = false;

	while (queue.length > 0) {
		const current = queue.shift();
		if (!current || visited.has(current)) continue;
		visited.add(current);
		for (const next of adjacency.get(current) ?? []) {
			if (next === "END") {
				reachesEnd = true;
				break;
			}
			if (!visited.has(next)) {
				queue.push(next);
			}
		}
		if (reachesEnd) break;
	}

	if (!reachesEnd) {
		return "Entry node must have a path to END.";
	}

	return null;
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
