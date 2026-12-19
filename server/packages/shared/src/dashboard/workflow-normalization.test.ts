import { describe, expect, test } from "bun:test";
import { normalizeGraphData } from "./workflow-normalization";

const modelId = "019d666d-dfc2-7ec6-8796-c44cff2bbb0a";

describe("shared workflow normalization", () => {
	test("allows supervisor graphs that finish through an implicit finish_target", () => {
		const result = normalizeGraphData({
			entryNode: "ocr_review_supervisor",
			nodes: [
				{
					nodeKey: "ocr_review_supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					modelId,
					config: {
						members: ["billing_worker", "operations_worker"],
						finish_target: "save_review_summary",
					},
				},
				{
					nodeKey: "billing_worker",
					nodeType: "worker",
					x: 240,
					y: 0,
					modelId,
					config: {},
				},
				{
					nodeKey: "operations_worker",
					nodeType: "worker",
					x: 240,
					y: 120,
					modelId,
					config: {},
				},
				{
					nodeKey: "save_review_summary",
					nodeType: "worker",
					x: 480,
					y: 60,
					modelId,
					config: {},
				},
			],
			edges: [{ fromNode: "save_review_summary", toNode: "END" }],
		});

		expect(result.nodes).toHaveLength(4);
	});

	test("rejects the unsupported exists operator for condition nodes", () => {
		expect(() =>
			normalizeGraphData({
				entryNode: "route_keyword",
				nodes: [
					{
						nodeKey: "route_keyword",
						nodeType: "condition",
						x: 0,
						y: 0,
						config: {
							source_key: "ocr_text",
							operator: "exists",
							value: "ignored",
							true_target: "worker_a",
							false_target: "worker_b",
						},
					},
					{
						nodeKey: "worker_a",
						nodeType: "worker",
						x: 240,
						y: 0,
						modelId,
						config: {},
					},
					{
						nodeKey: "worker_b",
						nodeType: "worker",
						x: 240,
						y: 120,
						modelId,
						config: {},
					},
				],
				edges: [
					{ fromNode: "route_keyword", toNode: "worker_a" },
					{ fromNode: "route_keyword", toNode: "worker_b" },
					{ fromNode: "worker_a", toNode: "END" },
					{ fromNode: "worker_b", toNode: "END" },
				],
			}),
		).toThrow(/equals, contains, gt, gte, lt or lte/i);
	});

	test("rejects condition nodes that branch to the same target twice", () => {
		expect(() =>
			normalizeGraphData({
				entryNode: "route_keyword",
				nodes: [
					{
						nodeKey: "route_keyword",
						nodeType: "condition",
						x: 0,
						y: 0,
						config: {
							source_key: "ocr_text",
							operator: "contains",
							value: "invoice",
							true_target: "billing_worker",
							false_target: "billing_worker",
						},
					},
					{
						nodeKey: "billing_worker",
						nodeType: "worker",
						x: 240,
						y: 0,
						modelId,
						config: {},
					},
				],
				edges: [
					{ fromNode: "route_keyword", toNode: "billing_worker" },
					{ fromNode: "billing_worker", toNode: "END" },
				],
			}),
		).toThrow(/two different targets/i);
	});
});

test("rejects duplicate node keys and IDs, self edges, and multiple tools", () => {
	const node = { nodeKey: "worker", nodeType: "worker", modelId, x: 0, y: 0 };
	const graph = {
		entryNode: "worker",
		nodes: [node],
		edges: [{ fromNode: "worker", toNode: "END" }],
	};
	expect(() => normalizeGraphData({ ...graph, nodes: [node, node] })).toThrow(
		/unique node key/,
	);
	expect(() =>
		normalizeGraphData({
			...graph,
			nodes: [
				{ ...node, id: "one" },
				{ ...node, id: "one", nodeKey: "second" },
			],
		}),
	).toThrow(/ID can appear only once/);
	expect(() =>
		normalizeGraphData({
			...graph,
			edges: [{ fromNode: "worker", toNode: "worker" }],
		}),
	).toThrow(/itself/);
	expect(() =>
		normalizeGraphData({
			...graph,
			nodes: [{ ...node, nodeType: "tool", toolIds: ["tool-1", "tool-2"] }],
		}),
	).toThrow(/exactly one tool/);
});

const decisionModelId = "019d666d-dfc2-7ec6-8796-c44cff2bbb0b";

function decisionGraph(
	config: Record<string, unknown>,
	node: Record<string, unknown> = {},
) {
	return {
		entryNode: "inspect",
		nodes: [
			{
				nodeKey: "inspect",
				nodeType: "decision",
				x: 0,
				y: 0,
				modelId: decisionModelId,
				inputKey: "temp_url",
				outputKey: "answers",
				config: {
					input_mode: "image_url",
					questions: [
						{ name: "sharp", type: "predicate", instructions: "Sharp?" },
					],
					...config,
				},
				...node,
			},
		],
		edges: [{ fromNode: "inspect", toNode: "END" }],
	};
}

describe("decision node normalization", () => {
	test("trims and keeps typed questions", () => {
		const result = normalizeGraphData(
			decisionGraph({
				input_mode: " text ",
				input_prompt: "  Read the receipt. ",
				questions: [
					{ name: " sharp ", type: "predicate", instructions: " Sharp? " },
					{
						name: "doc_type",
						type: "choice",
						instructions: "Kind?",
						choices: [
							{ value: " receipt " },
							{ value: "other", description: " Anything else " },
						],
					},
					{
						name: "legibility",
						type: "score",
						instructions: "Legible?",
						levels: [{ value: "unreadable" }, { value: "clear" }],
					},
				],
			}),
		);
		expect(result.nodes[0]?.config).toEqual({
			input_mode: "text",
			input_prompt: "Read the receipt.",
			questions: [
				{ name: "sharp", type: "predicate", instructions: "Sharp?" },
				{
					name: "doc_type",
					type: "choice",
					instructions: "Kind?",
					choices: [
						{ value: "receipt" },
						{ value: "other", description: "Anything else" },
					],
				},
				{
					name: "legibility",
					type: "score",
					instructions: "Legible?",
					levels: [{ value: "unreadable" }, { value: "clear" }],
				},
			],
		});
	});

	test("requires a model, keys and input mode, and rejects tools", () => {
		expect(() =>
			normalizeGraphData(decisionGraph({}, { modelId: null })),
		).toThrow(/must select a model/);
		expect(() =>
			normalizeGraphData(decisionGraph({}, { inputKey: null })),
		).toThrow(/input key/);
		expect(() =>
			normalizeGraphData(decisionGraph({}, { outputKey: " " })),
		).toThrow(/output key/);
		expect(() =>
			normalizeGraphData(decisionGraph({ input_mode: "audio" })),
		).toThrow(/image_url, text or json/);
		expect(() =>
			normalizeGraphData(decisionGraph({}, { toolIds: ["tool-1"] })),
		).toThrow(/Only tool nodes/);
	});

	test("cannot be a supervisor member", () => {
		expect(() =>
			normalizeGraphData({
				entryNode: "lead",
				nodes: [
					{
						nodeKey: "lead",
						nodeType: "supervisor",
						x: 0,
						y: 0,
						modelId,
						config: { members: ["inspect"] },
					},
					decisionGraph({}).nodes[0] as never,
				],
				edges: [],
			}),
		).toThrow(/only route to worker nodes/);
	});
});

describe("condition node extensions", () => {
	function conditionGraph(config: Record<string, unknown>) {
		return {
			entryNode: "route",
			nodes: [
				{
					nodeKey: "route",
					nodeType: "condition",
					x: 0,
					y: 0,
					config: {
						source_key: "answers",
						operator: "gt",
						value: "0.5",
						true_target: "worker_a",
						false_target: "END",
						...config,
					},
				},
				{ nodeKey: "worker_a", nodeType: "worker", x: 0, y: 0, modelId },
			],
			edges: [
				{ fromNode: "route", toNode: "worker_a" },
				{ fromNode: "route", toNode: "END" },
				{ fromNode: "worker_a", toNode: "END" },
			],
		};
	}

	test("accepts numeric operators and a dot source path", () => {
		for (const operator of ["gt", "gte", "lt", "lte"]) {
			const result = normalizeGraphData(
				conditionGraph({
					operator: operator.toUpperCase(),
					value: " -1.5e2 ",
					source_path: " doc type.probabilities.receipt ",
				}),
			);
			expect(result.nodes[0]?.config).toMatchObject({
				operator,
				source_path: "doc type.probabilities.receipt",
			});
		}
		const withoutPath = normalizeGraphData(conditionGraph({ source_path: "" }));
		expect(withoutPath.nodes[0]?.config).not.toHaveProperty("source_path");
	});

	test("rejects non-numeric values and bad path segments", () => {
		for (const value of ["high", "Infinity", "NaN", "1e999", "0x10"]) {
			expect(() => normalizeGraphData(conditionGraph({ value }))).toThrow(
				/finite number/,
			);
		}
		for (const source_path of ["a..b", ".a", "a.", "a.b/c"]) {
			expect(() => normalizeGraphData(conditionGraph({ source_path }))).toThrow(
				/invalid segment/,
			);
		}
		expect(() =>
			normalizeGraphData(conditionGraph({ source_path: 3 })),
		).toThrow(/must be a string/);
	});
});
