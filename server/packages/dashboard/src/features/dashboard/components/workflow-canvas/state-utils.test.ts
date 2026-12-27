import { describe, expect, test } from "bun:test";
import type { EditorNode } from "./shared";
import { validateCanvasGraph } from "./state-utils";

const baseModelCatalog = [
	{
		id: "00000000-0000-4000-8000-000000000001",
		provider: "openai",
		name: "gpt-4.1-mini",
		type: "chat",
		label: "openai / gpt-4.1-mini",
		decisionAdapter: null,
	},
	{
		id: "00000000-0000-4000-8000-000000000003",
		provider: "OPENAI",
		name: "gpt-6-luna",
		type: "decision",
		label: "OPENAI / gpt-6-luna",
		decisionAdapter: "openai_decisions",
	},
];

const workerModelId = "00000000-0000-4000-8000-000000000001";
const decisionModelId = "00000000-0000-4000-8000-000000000003";

function editorNode(
	node: Partial<EditorNode> & Pick<EditorNode, "nodeKey" | "nodeType">,
): EditorNode {
	return {
		localId: node.nodeKey,
		id: undefined,
		x: 0,
		y: 0,
		inputKey: null,
		outputKey: null,
		modelId: null,
		modelLabel: null,
		toolIds: [],
		tools: [],
		toolNames: [],
		config: {},
		...node,
	};
}

function decisionNode(
	config: Record<string, unknown> = {},
	node: Partial<EditorNode> = {},
) {
	return editorNode({
		nodeKey: "inspect",
		nodeType: "decision",
		inputKey: "temp_url",
		outputKey: "answers",
		modelId: decisionModelId,
		config: {
			input_mode: "image_url",
			questions: [
				{ name: "sharp", type: "predicate", instructions: "Is it sharp?" },
			],
			...config,
		},
		...node,
	});
}

function validateSingle(node: EditorNode) {
	return validateCanvasGraph({
		entryNode: node.nodeKey,
		nodes: [node],
		edges: [{ fromNode: node.nodeKey, toNode: "END" }],
		modelCatalog: baseModelCatalog,
		toolCatalog: [],
	});
}

describe("validateCanvasGraph", () => {
	test("returns null for a valid supervisor + worker graph", () => {
		const message = validateCanvasGraph({
			entryNode: "supervisor",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: { members: ["worker_a"] },
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "worker_a",
					nodeType: "worker",
					x: 240,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: { max_iterations: 3 },
				},
			],
			edges: [
				{ fromNode: "supervisor", toNode: "worker_a" },
				{ fromNode: "worker_a", toNode: "END" },
			],
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});

		expect(message).toBeNull();
	});

	test("allows supervisor graphs that rely on implicit finish routing", () => {
		const message = validateCanvasGraph({
			entryNode: "quality_review_supervisor",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "quality_review_supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {
						members: ["image_quality_good_worker", "image_quality_bad_worker"],
					},
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "image_quality_good_worker",
					nodeType: "worker",
					x: 240,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {},
				},
				{
					localId: "3",
					id: "node-3",
					nodeKey: "image_quality_bad_worker",
					nodeType: "worker",
					x: 240,
					y: 100,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {},
				},
			],
			edges: [],
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});

		expect(message).toBeNull();
	});

	test("rejects supervisor finish_target set to END", () => {
		const message = validateCanvasGraph({
			entryNode: "supervisor",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {
						members: ["worker_a"],
						finish_target: "END",
					},
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "worker_a",
					nodeType: "worker",
					x: 240,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {},
				},
			],
			edges: [],
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});

		expect(message).toMatch(/finish_target/i);
	});

	test("requires an explicit edge to a supervisor finish_target", () => {
		const message = validateCanvasGraph({
			entryNode: "supervisor",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {
						members: ["worker_a"],
						finish_target: "save_summary",
					},
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "worker_a",
					nodeType: "worker",
					x: 240,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {},
				},
				{
					localId: "3",
					id: "node-3",
					nodeKey: "save_summary",
					nodeType: "tool",
					x: 480,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: null,
					modelLabel: null,
					toolIds: ["00000000-0000-4000-8000-000000000002"],
					tools: [],
					toolNames: [],
					config: {},
				},
			],
			edges: [
				{ fromNode: "worker_a", toNode: "END" },
				{ fromNode: "save_summary", toNode: "END" },
			],
			modelCatalog: baseModelCatalog,
			toolCatalog: [
				{
					id: "00000000-0000-4000-8000-000000000002",
					name: "create_document_description",
					description: "Save description",
					inputSchema: {},
					outputSchema: {},
					inputFields: [],
					outputFields: [],
				},
			],
		});

		expect(message).toMatch(/missing an edge to finish_target/i);
	});

	test("rejects duplicate supervisor members", () => {
		const message = validateCanvasGraph({
			entryNode: "supervisor",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: { members: ["worker_a", "worker_a"] },
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "worker_a",
					nodeType: "worker",
					x: 240,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {},
				},
			],
			edges: [
				{ fromNode: "supervisor", toNode: "worker_a" },
				{ fromNode: "worker_a", toNode: "END" },
			],
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});

		expect(message).toMatch(/duplicate members/i);
	});

	test("validates a condition graph with managed edges", () => {
		const message = validateCanvasGraph({
			entryNode: "extract_ocr",
			nodes: [
				{
					localId: "1",
					id: "node-1",
					nodeKey: "extract_ocr",
					nodeType: "tool",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: null,
					modelLabel: null,
					toolIds: ["00000000-0000-4000-8000-000000000002"],
					tools: [],
					toolNames: [],
					config: {},
				},
				{
					localId: "2",
					id: "node-2",
					nodeKey: "route_keyword",
					nodeType: "condition",
					x: 160,
					y: 0,
					inputKey: null,
					outputKey: "contains_urgent",
					modelId: null,
					modelLabel: null,
					toolIds: [],
					tools: [],
					toolNames: [],
					config: {
						source_key: "ocr_text",
						operator: "contains",
						value: "URGENT",
						case_sensitive: false,
						true_target: "urgent_worker",
						false_target: "general_worker",
					},
				},
				{
					localId: "3",
					id: "node-3",
					nodeKey: "urgent_worker",
					nodeType: "worker",
					x: 320,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: { max_iterations: 3 },
				},
				{
					localId: "4",
					id: "node-4",
					nodeKey: "general_worker",
					nodeType: "worker",
					x: 320,
					y: 100,
					inputKey: null,
					outputKey: null,
					modelId: "00000000-0000-4000-8000-000000000001",
					modelLabel: "openai / gpt-4.1-mini",
					toolIds: [],
					tools: [],
					toolNames: [],
					config: { max_iterations: 3 },
				},
			],
			edges: [
				{ fromNode: "extract_ocr", toNode: "route_keyword" },
				{ fromNode: "route_keyword", toNode: "urgent_worker" },
				{ fromNode: "route_keyword", toNode: "general_worker" },
				{ fromNode: "urgent_worker", toNode: "END" },
				{ fromNode: "general_worker", toNode: "END" },
			],
			modelCatalog: baseModelCatalog,
			toolCatalog: [
				{
					id: "00000000-0000-4000-8000-000000000002",
					name: "create_document_ocr",
					description: "OCR",
					inputSchema: {},
					outputSchema: {},
					inputFields: [],
					outputFields: [],
				},
			],
		});

		expect(message).toBeNull();
	});

	test("accepts a decision node with a decision model", () => {
		expect(validateSingle(decisionNode())).toBeNull();
	});

	test("matches decision and worker nodes to their kind of model", () => {
		expect(
			validateSingle(decisionNode({}, { modelId: workerModelId })),
		).toMatch(/must use a decision model/);
		expect(
			validateSingle(
				editorNode({
					nodeKey: "worker",
					nodeType: "worker",
					modelId: decisionModelId,
				}),
			),
		).toMatch(/must use a worker model/);
	});

	test("mirrors decision node rules", () => {
		expect(validateSingle(decisionNode({}, { inputKey: null }))).toMatch(
			/input key/,
		);
		expect(validateSingle(decisionNode({}, { outputKey: null }))).toMatch(
			/output key/,
		);
		expect(validateSingle(decisionNode({ input_mode: "audio" }))).toMatch(
			/input_mode/,
		);
		expect(validateSingle(decisionNode({ questions: [] }))).toMatch(
			/1 to 400 entries/,
		);
		expect(
			validateSingle(
				decisionNode({
					questions: [
						{ name: "doc type", type: "predicate", instructions: "x" },
					],
				}),
			),
		).toMatch(/must start with a letter/);
		expect(
			validateSingle(
				decisionNode({
					questions: [
						{
							name: "doc_type",
							type: "choice",
							instructions: "Kind?",
							choices: [{ value: "receipt" }],
						},
					],
				}),
			),
		).toMatch(/2 to 255 choices/);
		expect(
			validateSingle(
				decisionNode({
					questions: [
						{
							name: "legibility",
							type: "score",
							instructions: "Legible?",
							levels: [{ value: "low" }, { value: "low" }],
						},
					],
				}),
			),
		).toMatch(/more than once/);
		expect(validateSingle(decisionNode({}, { toolIds: ["tool-1"] }))).toMatch(
			/Only tool and worker nodes/,
		);
	});

	test("accepts a worker with catalog tools and a model that can call them", () => {
		const toollessModelId = "00000000-0000-4000-8000-000000000004";
		const validate = (toolIds: string[], modelId = workerModelId) =>
			validateCanvasGraph({
				entryNode: "read",
				nodes: [
					editorNode({ nodeKey: "read", nodeType: "worker", modelId, toolIds }),
				],
				edges: [{ fromNode: "read", toNode: "END" }],
				modelCatalog: [
					...baseModelCatalog,
					{
						id: toollessModelId,
						provider: "OPENROUTER",
						name: "vendor/model",
						type: "chat",
						label: "OPENROUTER / vendor/model",
						decisionAdapter: null,
						openRouter: {
							input_modalities: ["text"],
							hosts: [{ name: "Host", supports: [], safety_retention: false }],
						},
					},
				],
				toolCatalog: ["tool-1", "tool-2"].map((id) => ({
					id,
					name: id,
					description: "",
					inputSchema: {},
					outputSchema: {},
					inputFields: [],
					outputFields: [],
				})),
			});
		expect(validate(["tool-1", "tool-2"])).toBeNull();
		expect(validate(["tool-1", "tool-3"])).toMatch(/unknown tool/);
		expect(validate(["tool-1"], toollessModelId)).toMatch(/cannot call tools/);
		expect(validate([], toollessModelId)).toBeNull();
	});

	test("rejects a decision node as a supervisor member", () => {
		const message = validateCanvasGraph({
			entryNode: "lead",
			nodes: [
				editorNode({
					nodeKey: "lead",
					nodeType: "supervisor",
					modelId: workerModelId,
					config: { members: ["inspect"] },
				}),
				decisionNode(),
			],
			edges: [],
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});
		expect(message).toMatch(/only route to worker nodes/);
	});

	test("validates condition numeric operators and source paths", () => {
		const graph = (config: Record<string, unknown>) =>
			validateCanvasGraph({
				entryNode: "route",
				nodes: [
					editorNode({
						nodeKey: "route",
						nodeType: "condition",
						config: {
							source_key: "answers",
							source_path: "sharp.probability",
							operator: "gte",
							value: "0.8",
							true_target: "worker",
							false_target: "END",
							...config,
						},
					}),
					editorNode({
						nodeKey: "worker",
						nodeType: "worker",
						modelId: workerModelId,
					}),
				],
				edges: [
					{ fromNode: "route", toNode: "worker" },
					{ fromNode: "route", toNode: "END" },
					{ fromNode: "worker", toNode: "END" },
				],
				modelCatalog: baseModelCatalog,
				toolCatalog: [],
			});
		expect(graph({})).toBeNull();
		expect(graph({ value: "high" })).toMatch(/finite number/);
		expect(graph({ source_path: "a..b" })).toMatch(/invalid segment/);
		expect(graph({ operator: "between" })).toMatch(/must use operator/);
	});
});

test("a graph with a model that cannot do what its node needs is not saved", () => {
	const model = {
		id: "00000000-0000-4000-8000-000000000009",
		provider: "OPENROUTER",
		name: "vendor/text-only",
		type: "chat",
		label: "OPENROUTER / vendor/text-only",
		decisionAdapter: null,
		openRouter: { input_modalities: ["text"], hosts: [] },
	};
	const validate = (config: EditorNode["config"]) =>
		validateCanvasGraph({
			nodes: [
				editorNode({
					nodeKey: "describe",
					nodeType: "worker",
					modelId: model.id,
					config,
				}),
			],
			entryNode: "describe",
			edges: [{ fromNode: "describe", toNode: "END" }],
			modelCatalog: [model],
			toolCatalog: [],
		});
	expect(validate({})).toBeNull();
	expect(validate({ input_mode: "image_url" })).toBe(
		'Node "describe": OPENROUTER / vendor/text-only cannot read images, which this node needs.',
	);
});

describe("the canvas and the API refuse the same graphs", () => {
	const worker = (nodeKey: string, config: EditorNode["config"] = {}) =>
		editorNode({ nodeKey, nodeType: "worker", modelId: workerModelId, config });
	const validate = (
		nodes: EditorNode[],
		edges: Array<{ fromNode: string; toNode: string }>,
	) =>
		validateCanvasGraph({
			entryNode: nodes[0]?.nodeKey ?? "",
			nodes,
			edges,
			modelCatalog: baseModelCatalog,
			toolCatalog: [],
		});

	test("a node key over 120 characters", () => {
		expect(validateSingle(worker("n".repeat(121)))).toMatch(/120 characters/);
	});

	test("a node that the entry node does not reach", () => {
		expect(
			validate(
				[worker("start"), worker("stray")],
				[{ fromNode: "start", toNode: "END" }],
			),
		).toMatch(/Unreachable: stray/);
	});

	test("a node that leads nowhere", () => {
		expect(
			validate(
				[worker("start"), worker("stop")],
				[
					{ fromNode: "start", toNode: "END" },
					{ fromNode: "start", toNode: "stop" },
				],
			),
		).toMatch(/"stop" leads nowhere/);
	});

	test("an output_schema that a worker cannot read", () => {
		expect(
			validateSingle(
				worker("start", {
					output_schema: {
						type: "object",
						properties: { label: { type: "string", maxLength: 10 } },
					},
				}),
			),
		).toMatch(/unsupported keyword "maxLength"/);
	});
});
