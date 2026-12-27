import { describe, expect, test } from "bun:test";
import type { WorkflowNodeConfig } from "../contracts/dashboard";
import { normalizeGraphData } from "./workflow-normalization";
import {
	createWorkflowTemplateSnapshot,
	parseWorkflowTemplateSnapshot,
} from "./workflow-template-snapshot";

const modelId = "019d666d-dfc2-7ec6-8796-c44cff2bbb0a";
const toolId = "019d666d-dfc7-7746-8536-1bc78967bc18";

describe("normalizeGraphData", () => {
	test("accepts a valid worker graph", () => {
		const result = normalizeGraphData({
			entryNode: "start",
			nodes: [
				{
					nodeKey: "start",
					nodeType: "worker",
					x: 120,
					y: 80,
					modelId,
					config: {
						system_message: "process the image",
						max_iterations: 3,
					},
				},
			],
			edges: [{ fromNode: "start", toNode: "END" }],
		});

		expect(result.nodes).toHaveLength(1);
		expect(result.edges).toEqual([{ fromNode: "start", toNode: "END" }]);
	});

	test("limits the model turns of a node", () => {
		const save = (nodeType: string, max_iterations: number) => () =>
			normalizeGraphData({
				entryNode: "start",
				nodes: [
					{
						nodeKey: "start",
						nodeType,
						x: 0,
						y: 0,
						modelId,
						config: {
							max_iterations,
							...(nodeType === "supervisor" ? { members: ["helper"] } : {}),
						},
					},
					...(nodeType === "supervisor"
						? [{ nodeKey: "helper", nodeType: "worker", x: 0, y: 0, modelId }]
						: []),
				],
				edges:
					nodeType === "worker" ? [{ fromNode: "start", toNode: "END" }] : [],
			});
		for (const nodeType of ["worker", "supervisor"]) {
			expect(save(nodeType, 25)).not.toThrow();
			expect(save(nodeType, 26)).toThrow(
				'Node "start" max_iterations must be 25 or less.',
			);
		}
	});

	test("accepts a supervisor graph without explicit END edges", () => {
		const result = normalizeGraphData({
			entryNode: "quality_review_supervisor",
			nodes: [
				{
					nodeKey: "quality_review_supervisor",
					nodeType: "supervisor",
					x: 0,
					y: 0,
					modelId,
					config: {
						members: ["image_quality_good_worker", "image_quality_bad_worker"],
					},
				},
				{
					nodeKey: "image_quality_good_worker",
					nodeType: "worker",
					x: 160,
					y: 0,
					modelId,
					config: {},
				},
				{
					nodeKey: "image_quality_bad_worker",
					nodeType: "worker",
					x: 160,
					y: 100,
					modelId,
					config: {},
				},
			],
			edges: [],
		});

		expect(result.edges).toEqual([]);
	});

	test("rejects duplicate supervisor members", () => {
		expect(() =>
			normalizeGraphData({
				entryNode: "supervisor",
				nodes: [
					{
						nodeKey: "supervisor",
						nodeType: "supervisor",
						x: 0,
						y: 0,
						modelId,
						config: {
							members: ["worker_a", "worker_a"],
						},
					},
					{
						nodeKey: "worker_a",
						nodeType: "worker",
						x: 120,
						y: 0,
						modelId,
						config: {},
					},
				],
				edges: [
					{ fromNode: "supervisor", toNode: "worker_a" },
					{ fromNode: "worker_a", toNode: "END" },
				],
			}),
		).toThrow(/duplicate member/i);
	});

	test("rejects graphs where entry cannot reach END", () => {
		expect(() =>
			normalizeGraphData({
				entryNode: "node_a",
				nodes: [
					{
						nodeKey: "node_a",
						nodeType: "worker",
						x: 0,
						y: 0,
						modelId,
						config: {},
					},
					{
						nodeKey: "node_b",
						nodeType: "worker",
						x: 100,
						y: 0,
						modelId,
						config: {},
					},
				],
				edges: [{ fromNode: "node_b", toNode: "END" }],
			}),
		).toThrow(/unreachable/i);
	});

	test("accepts a valid condition graph", () => {
		const result = normalizeGraphData({
			entryNode: "extract_ocr",
			nodes: [
				{
					nodeKey: "extract_ocr",
					nodeType: "tool",
					x: 0,
					y: 0,
					toolIds: [toolId],
					config: {},
				},
				{
					nodeKey: "route_keyword",
					nodeType: "condition",
					x: 150,
					y: 0,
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
					nodeKey: "urgent_worker",
					nodeType: "worker",
					x: 300,
					y: 0,
					modelId,
					config: {},
				},
				{
					nodeKey: "general_worker",
					nodeType: "worker",
					x: 300,
					y: 100,
					modelId,
					config: {},
				},
			],
			edges: [
				{ fromNode: "extract_ocr", toNode: "route_keyword" },
				{ fromNode: "route_keyword", toNode: "urgent_worker" },
				{ fromNode: "route_keyword", toNode: "general_worker" },
				{ fromNode: "urgent_worker", toNode: "END" },
				{ fromNode: "general_worker", toNode: "END" },
			],
		});

		expect(result.nodes[1]?.nodeType).toBe("condition");
	});

	test("accepts document pipeline-style graphs with uuidv7 model and tool ids", () => {
		const result = normalizeGraphData({
			entryNode: "describe",
			nodes: [
				{
					nodeKey: "describe",
					nodeType: "worker",
					x: 0,
					y: 0,
					inputKey: "temp_url",
					outputKey: "description",
					modelId,
					config: {
						system_message: "describe the document",
						max_iterations: 3,
					},
				},
				{
					nodeKey: "save_description",
					nodeType: "tool",
					x: 200,
					y: 0,
					toolIds: [toolId],
					config: {
						input_mapping: {
							text: "description",
						},
						output_mapping: {
							description_id: "document_description_id",
						},
					},
				},
			],
			edges: [
				{ fromNode: "describe", toNode: "save_description" },
				{ fromNode: "save_description", toNode: "END" },
			],
		});

		expect(result.nodes[0]?.modelId).toBe(modelId);
		expect(result.nodes[1]?.toolIds).toEqual([toolId]);
	});
});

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

describe("tools of a node", () => {
	const graph = (nodeType: string, config: Record<string, unknown> = {}) => ({
		entryNode: "first",
		nodes: [
			{
				nodeKey: "first",
				nodeType,
				x: 0,
				y: 0,
				modelId,
				toolIds: ["tool-1", " tool-2 ", "tool-1"],
				config,
			},
		],
		edges: [{ fromNode: "first", toNode: "END" }],
	});

	test("a worker can have several", () => {
		expect(normalizeGraphData(graph("worker")).nodes[0]?.toolIds).toEqual([
			"tool-1",
			"tool-2",
		]);
	});

	test("supervisor, decision and condition nodes have none", () => {
		for (const nodeType of ["supervisor", "decision", "condition"]) {
			expect(() => normalizeGraphData(graph(nodeType))).toThrow(
				/Only tool and worker nodes/,
			);
		}
	});
});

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
		).toThrow(/Only tool and worker nodes/);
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

// The Go runtime refuses these in worker_output.go and build_graph_assemble.go.
describe("rules of the agents", () => {
	const worker = (nodeKey: string, config: WorkflowNodeConfig = {}) => ({
		nodeKey,
		nodeType: "worker",
		modelId,
		x: 0,
		y: 0,
		config,
	});
	const workerGraph = (config: WorkflowNodeConfig) => ({
		entryNode: "extract",
		nodes: [worker("extract", config)],
		edges: [{ fromNode: "extract", toNode: "END" }],
	});
	const save = (output_schema: unknown, strict?: boolean) => () =>
		normalizeGraphData(
			workerGraph({
				output_schema: output_schema as WorkflowNodeConfig[string],
				...(strict ? { provider_strict_output: true } : {}),
			}),
		);
	const withProperty = (property: unknown) => ({
		type: "object",
		properties: { value: property },
	});

	test("accepts every output_schema keyword that a worker supports", () => {
		const schema = {
			type: "object",
			required: ["version", "items"],
			additionalProperties: false,
			properties: {
				version: { type: "string", minLength: 1, pattern: "^v2$" },
				items: {
					type: "array",
					maxItems: 2,
					uniqueItems: true,
					items: {
						type: "object",
						required: ["label", "score"],
						additionalProperties: false,
						properties: {
							label: { type: ["string", "null"], enum: ["match", null] },
							score: {
								type: "number",
								minimum: 0,
								maximum: 1,
								exclusiveMinimum: 0,
							},
						},
					},
				},
			},
		};
		expect(save(schema)).not.toThrow();
		expect(save(schema, true)).not.toThrow();
		expect(save({})).not.toThrow();
		expect(save(undefined)).not.toThrow();
	});

	test("rejects an output_schema that a worker cannot read", () => {
		for (const [schema, message] of [
			[
				{
					type: "object",
					properties: {
						items: {
							type: "array",
							items: withProperty({ type: "string", maxLength: 10 }),
						},
					},
				},
				/"items\[\]\.value".*unsupported keyword "maxLength"/,
			],
			[{ type: "object", $schema: "x" }, /unsupported keyword "\$schema"/],
			[{ type: "object", description: "x" }, /keyword "description"/],
			[{ type: "array" }, /must declare type object/],
			[withProperty({ type: "integer", enum: [1, 2] }), /"enum"/],
			[withProperty({ type: "string", minLength: 1.5 }), /"minLength"/],
			[withProperty({ type: "number", minimum: "0" }), /"minimum"/],
			[
				withProperty({ type: "object", additionalProperties: {} }),
				/"additionalProperties"/,
			],
			[withProperty({}), /"value" needs a type/],
			[withProperty({ type: "text" }), /"value" needs a type/],
			[withProperty({ type: ["string", 1] }), /"value" needs a type/],
			[withProperty("string"), /"value" must be an object/],
			["object", /must be an object/],
		] as const) {
			expect(save(schema)).toThrow(message);
		}
	});

	test("rejects an output_schema that a provider cannot enforce strictly", () => {
		const object = {
			type: "object",
			additionalProperties: false,
			required: [] as string[],
			properties: {},
		};
		for (const [schema, message] of [
			[undefined, /provider_strict_output requires output_schema/],
			[{ ...object, type: undefined }, /must declare type object/],
			[{ type: "object" }, /additionalProperties to false/],
			[
				{ ...object, properties: { answer: { type: "string" } } },
				/must require field "answer"/,
			],
			[{ ...object, required: ["missing"] }, /unknown field "missing"/],
			[
				{
					...object,
					required: ["item"],
					properties: { item: { type: ["object", "null"] } },
				},
				/"item" must set additionalProperties to false/,
			],
			[
				{
					...object,
					required: ["items"],
					properties: { items: { type: "array", items: { type: "array" } } },
				},
				/"items\[\]" must define items/,
			],
		] as const) {
			expect(save(schema, true)).toThrow(message);
			if (schema) expect(save({ ...schema, type: "object" })).not.toThrow();
		}
	});

	test("rejects a pattern that the agents cannot compile", () => {
		for (const pattern of [
			"^(?=.*\\d).+$",
			"(?<!a)b",
			"(a)\\1",
			"\\u0041",
			"(open",
			"a{1001}",
		]) {
			const property = { type: "string", pattern };
			expect(save(withProperty(property))).toThrow(
				/"value" "pattern" must be a regular expression that Go supports/,
			);
			expect(save(withProperty({ type: "array", items: property }))).toThrow(
				/"value\[\]" "pattern"/,
			);
		}
		// Go supports these; the regular expressions of JavaScript do not.
		for (const pattern of ["", "(?i)^yes$", "(?P<year>\\d{4})", "\\Aa\\z"]) {
			expect(save(withProperty({ type: "string", pattern }))).not.toThrow();
		}
	});

	test("rejects a node that leads nowhere", () => {
		const graph = (nodeType: string, edges: [string, string][]) => ({
			name: "Dead end",
			entryNode: "start",
			nodes: [
				worker("start"),
				{
					...worker("stop"),
					nodeType,
					...(nodeType === "tool" ? { modelId: null, toolIds: [toolId] } : {}),
				},
			],
			edges: edges.map(([fromNode, toNode]) => ({ fromNode, toNode })),
		});
		for (const nodeType of ["worker", "tool"]) {
			const deadEnd = graph(nodeType, [
				["start", "END"],
				["start", "stop"],
			]);
			expect(() => normalizeGraphData(deadEnd)).toThrow(
				'Node "stop" leads nowhere. Connect it to another node or to END.',
			);
			expect(parseWorkflowTemplateSnapshot(deadEnd)?.name).toBe("Dead end");
			expect(() =>
				normalizeGraphData(
					graph(nodeType, [
						["start", "stop"],
						["stop", "END"],
					]),
				),
			).not.toThrow();
		}
	});

	const twoSupervisors = {
		name: "Shared worker",
		entryNode: "first",
		nodes: ["first", "second"]
			.map((nodeKey) => ({
				...worker(nodeKey),
				nodeType: "supervisor",
				config: {
					members: ["shared"],
					...(nodeKey === "first" ? { finish_target: "second" } : {}),
				} as WorkflowNodeConfig,
			}))
			.concat(worker("shared")),
		edges: [{ fromNode: "first", toNode: "second" }],
	};

	test("rejects a worker in two supervisors", () => {
		expect(() => normalizeGraphData(twoSupervisors)).toThrow(
			'Worker "shared" is a member of two supervisors: "first" and "second".',
		);
	});

	test("a stored template that breaks these rules can still be read", () => {
		expect(parseWorkflowTemplateSnapshot(twoSupervisors)?.name).toBe(
			"Shared worker",
		);
		expect(() => createWorkflowTemplateSnapshot(twoSupervisors)).toThrow(
			/two supervisors/,
		);
	});
});
