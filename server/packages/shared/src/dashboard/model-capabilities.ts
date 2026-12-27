import type { WorkflowModelOption } from "../contracts/dashboard";
import type {
	ModelHostCapability,
	OpenRouterModelRecord,
} from "../contracts/dashboard-shapes";
import { getCompatibleWorkerModels } from "./workflow-model-compatibility";

// What a node needs from its model, and what a model can do. The Go runtime
// checks the same rules before a run, in
// models/agents/graphs/model_capabilities.go.

type ModelCapability = "images" | ModelHostCapability;

const CAPABILITY_PHRASES: Record<ModelCapability, string> = {
	images: "read images",
	tools: "call tools",
	forced_tool: "be made to call the routing tool",
	structured_output: "return structured output",
	reasoning: "set a reasoning effort",
};

type ModelNode = {
	nodeKey: string;
	nodeType: string;
	inputKey?: string | null;
	modelId?: string | null;
	toolIds: string[];
	config?: unknown;
};

function readConfig(node: ModelNode) {
	return node.config &&
		typeof node.config === "object" &&
		!Array.isArray(node.config)
		? (node.config as Record<string, unknown>)
		: {};
}

function readText(value: unknown) {
	return typeof value === "string" ? value.trim() : "";
}

// Without an input mode, the well-known image URL keys are sent as images.
function readsImage(node: ModelNode) {
	const mode = readText(readConfig(node).input_mode).toLowerCase();
	if (mode) return mode === "image_url";
	return ["temp_url", "segmented_temp_url"].includes(node.inputKey ?? "");
}

function findSupervisor(node: ModelNode, nodes: ModelNode[]) {
	return nodes.find((candidate) => {
		const members = readConfig(candidate).members;
		return (
			candidate.nodeType === "supervisor" &&
			Array.isArray(members) &&
			members.some((member) => readText(member) === node.nodeKey.trim())
		);
	});
}

/** What a worker or supervisor node needs its model to do. */
export function getModelNeeds(
	node: ModelNode,
	nodes: ModelNode[],
): ModelCapability[] {
	const needs: ModelCapability[] = [];
	const config = readConfig(node);
	// A supervisor's member reads the conversation, not its own input.
	if (readsImage(findSupervisor(node, nodes) ?? node)) needs.push("images");
	if (node.nodeType === "supervisor") {
		needs.push("forced_tool");
	} else {
		if (node.toolIds.length > 0) needs.push("tools");
		if (config.provider_strict_output === true) needs.push("structured_output");
	}
	if (config.reasoning_effort) needs.push("reasoning");
	return needs;
}

function getMissingCapabilities(
	record: OpenRouterModelRecord,
	needs: ModelCapability[],
): ModelCapability[] {
	const images: ModelCapability[] =
		needs.includes("images") && !record.input_modalities.includes("image")
			? ["images"]
			: [];
	// One host must do all of it, so the closest host decides what is missing.
	const others = needs.filter((need) => need !== "images");
	const closest = record.hosts
		.map((host) => others.filter((need) => !host.supports.includes(need)))
		.reduce(
			(best, missing) => (missing.length < best.length ? missing : best),
			others,
		);
	return [...images, ...closest];
}

// The efforts that a provider's models have, for a model whose record does not
// name its own. The Go runtime has the same rules in the ValidateGeneration of
// each client. A provider that is not here gets every effort.
const PROVIDER_EFFORTS: Record<string, string[]> = {
	ANTHROPIC: ["low", "medium", "high", "xhigh", "max"],
	GOOGLE: ["minimal", "low", "medium", "high", "xhigh"],
};

// British English has no comma before "or".
const EFFORT_LIST = new Intl.ListFormat("en-GB", { type: "disjunction" });

function describeUnfitEffort(model: WorkflowModelOption, node: ModelNode) {
	const effort = readConfig(node).reasoning_effort;
	const efforts =
		model.reasoningEfforts ??
		PROVIDER_EFFORTS[model.provider.trim().toUpperCase()];
	if (!effort || !efforts || efforts.includes(String(effort))) return null;
	return `cannot use reasoning_effort "${effort}". Use ${EFFORT_LIST.format(efforts)}.`;
}

/**
 * Says why a model cannot do these things, or null when it can. Only
 * OpenRouter's models are described; every worker model of the direct providers
 * in the catalog can do all of it.
 */
export function describeUnfitModel(
	model: WorkflowModelOption,
	needs: ModelCapability[],
) {
	if (model.provider.trim().toUpperCase() !== "OPENROUTER") return null;
	if (!model.openRouter)
		return "has no record of what it can do. Add it again in the workflow editor.";
	const missing = getMissingCapabilities(model.openRouter, needs);
	if (missing.length === 0) return null;
	const phrases = missing.map((capability) => CAPABILITY_PHRASES[capability]);
	return `cannot ${phrases.join(" or ")}, which this node needs.`;
}

/** Says why a model cannot run a node as it is set, or null when it can. */
export function describeUnfitNodeModel(
	model: WorkflowModelOption,
	node: ModelNode,
	nodes: ModelNode[],
) {
	return (
		describeUnfitModel(model, getModelNeeds(node, nodes)) ??
		describeUnfitEffort(model, node)
	);
}

/** The worker models that can do what a node needs. */
export function getFittingWorkerModels(
	modelCatalog: WorkflowModelOption[],
	node: ModelNode,
	nodes: ModelNode[],
) {
	return getCompatibleWorkerModels(modelCatalog).filter(
		(model) => describeUnfitNodeModel(model, node, nodes) === null,
	);
}

/** The first node whose model cannot do what the node needs, as a message. */
export function findUnfitModelNode(
	nodes: ModelNode[],
	modelCatalog: WorkflowModelOption[],
) {
	const models = new Map(modelCatalog.map((model) => [model.id, model]));
	for (const node of nodes) {
		if (node.nodeType !== "worker" && node.nodeType !== "supervisor") continue;
		const model = node.modelId ? models.get(node.modelId) : undefined;
		const reason = model && describeUnfitNodeModel(model, node, nodes);
		if (reason) return `Node "${node.nodeKey}": ${model.label} ${reason}`;
	}
	return null;
}
