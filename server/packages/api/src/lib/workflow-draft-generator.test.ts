import { describe, expect, test } from "bun:test";
import {
	getCompatibleWorkerModels,
	type WorkflowModelOption,
	type WorkflowToolOption,
} from "@arcnem-vision/shared";
import { ServiceError } from "./service-error";
import {
	draftFromModelResponse,
	materializeGeneratedWorkflowDraft,
} from "./workflow-draft-generator";
import { generatedWorkflowPlanSchema } from "./workflow-draft-generator/schema";

const modelCatalog: WorkflowModelOption[] = [
	{
		id: "model-chat",
		provider: "OPENAI",
		name: "gpt-4.1-mini",
		type: "chat",
		label: "OPENAI / gpt-4.1-mini",
		decisionAdapter: null,
	},
	{
		id: "model-ocr",
		provider: "REPLICATE",
		name: "mind-ware/dots-ocr-with-confidence",
		type: "ocr",
		label: "REPLICATE / mind-ware/dots-ocr-with-confidence",
		decisionAdapter: null,
	},
];

const executionModelCatalog = [
	{
		provider: "OPENAI",
		name: "gpt-4.1-mini",
		version: "",
		type: "chat",
	},
	{
		provider: "REPLICATE",
		name: "lucataco/deepseek-ocr",
		version: "cb3b474fbfc56b1664c8c7841550bccecbe7b74c30e45ce938ffca1180b4dff5",
		type: "ocr",
	},
	{
		provider: "REPLICATE",
		name: "mind-ware/dots-ocr-with-confidence",
		version: "91ce60f4885d7ca6e095755e25d0f9ff2bcfe963c816937ece4be50d811f26c4",
		type: "ocr",
	},
	{
		provider: "REPLICATE",
		name: "vufinder/sam3",
		version: "1bf97763d5dfd3a1584adca913a8ef4b43c684fca97e04e39e4c50a3a5e09650",
		type: "segmentation",
	},
] as const;

const toolCatalog: WorkflowToolOption[] = [
	{
		id: "tool-emb",
		name: "create_document_embedding",
		description: "Generate an embedding.",
		inputSchema: { required: ["document_id", "temp_url"] },
		outputSchema: {},
		inputFields: [
			"document_id",
			"temp_url",
			"model_provider",
			"model_name",
			"model_version",
		],
		outputFields: ["embedding_id"],
	},
	{
		id: "tool-ocr",
		name: "create_document_ocr",
		description: "Extract OCR text.",
		inputSchema: {
			required: [
				"document_id",
				"temp_url",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {},
		inputFields: [
			"document_id",
			"temp_url",
			"model_provider",
			"model_name",
			"model_version",
			"input_params",
		],
		outputFields: ["ocr_result_id", "text", "avg_confidence", "result"],
	},
	{
		id: "tool-desc",
		name: "create_document_description",
		description: "Save a generated description.",
		inputSchema: {
			required: [
				"document_id",
				"text",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {},
		inputFields: [
			"document_id",
			"text",
			"model_provider",
			"model_name",
			"model_version",
		],
		outputFields: ["description_id", "text"],
	},
	{
		id: "tool-seg",
		name: "create_document_segmentation",
		description: "Run document segmentation.",
		inputSchema: {
			required: [
				"document_id",
				"temp_url",
				"model_provider",
				"model_name",
				"model_version",
			],
		},
		outputSchema: {},
		inputFields: [
			"document_id",
			"temp_url",
			"model_provider",
			"model_name",
			"model_version",
			"input_params",
		],
		outputFields: [
			"segmentation_id",
			"segmented_document_id",
			"segmented_temp_url",
			"result",
		],
	},
];

describe("workflow draft generator helpers", () => {
	function parseGeneratedPlan(value: unknown) {
		return generatedWorkflowPlanSchema.parse(value);
	}

	test("keeps only supported chat models for worker selection", () => {
		expect(getCompatibleWorkerModels(modelCatalog)).toEqual([modelCatalog[0]]);
	});

	test("resolves model labels and tool names to live catalog ids", () => {
		const draft = materializeGeneratedWorkflowDraft({
			generated: parseGeneratedPlan({
				name: "Document Description Pipeline",
				description: "Describe a document and save the summary.",
				entryNode: "describe_document",
				nodes: [
					{
						nodeKey: "describe_document",
						nodeType: "worker",
						inputKey: "temp_url",
						outputKey: "description",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Describe the image.",
						maxIterations: 3,
						inputMode: "image_url",
						inputPrompt: "Describe this document image.",
					},
					{
						nodeKey: "save_description",
						nodeType: "tool",
						inputKey: "",
						outputKey: "",
						tools: ["create_document_description"],
						inputMappingEntries: [
							{ field: "text", value: "description" },
							{ field: "model_provider", value: "_const:OPENAI" },
							{ field: "model_name", value: "_const:gpt-4.1-mini" },
							{ field: "model_version", value: "_const:" },
						],
						inputParamEntries: [],
						outputMappingEntries: [],
					},
				],
				edges: [
					{ fromNode: "describe_document", toNode: "save_description" },
					{ fromNode: "save_description", toNode: "END" },
				],
			}),
			modelCatalog,
			toolCatalog,
			executionModelCatalog: [...executionModelCatalog],
		});

		expect(draft.nodes[0]?.modelId).toBe("model-chat");
		expect(draft.nodes[1]?.toolIds).toEqual(["tool-desc"]);
		expect(draft.nodes[0]?.x).toBeLessThan(draft.nodes[1]?.x ?? 0);
	});

	test("drafts a worker with tools and refuses an unknown one", () => {
		const draftWith = (tool: string) =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Reader",
					entryNode: "read",
					nodes: [
						{
							nodeKey: "read",
							nodeType: "worker",
							inputKey: "document_id",
							outputKey: "answer",
							model: "OPENAI / gpt-4.1-mini",
							tools: [tool],
						},
					],
					edges: [{ fromNode: "read", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			});
		expect(draftWith("create_document_description").nodes[0]?.toolIds).toEqual([
			"tool-desc",
		]);
		expect(() => draftWith("send_email")).toThrow(/unknown tool/i);
	});

	test("fails clearly when a requested tool is unavailable", () => {
		expect(() =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Email Workflow",
					description: "Try to email a summary.",
					entryNode: "send_email",
					nodes: [
						{
							nodeKey: "send_email",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: ["send_email"],
							inputMappingEntries: [],
							inputParamEntries: [],
							outputMappingEntries: [],
						},
					],
					edges: [{ fromNode: "send_email", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			}),
		).toThrow(/unknown tool/i);
	});

	test("accepts a generated condition router", () => {
		const draft = materializeGeneratedWorkflowDraft({
			generated: parseGeneratedPlan({
				name: "OCR Keyword Router",
				description: "Extract OCR text and branch on URGENT.",
				entryNode: "extract_ocr",
				nodes: [
					{
						nodeKey: "extract_ocr",
						nodeType: "tool",
						inputKey: "",
						outputKey: "",
						tools: ["create_document_ocr"],
						inputMappingEntries: [
							{ field: "model_provider", value: "_const:REPLICATE" },
							{
								field: "model_name",
								value: "_const:lucataco/deepseek-ocr",
							},
							{
								field: "model_version",
								value:
									"_const:cb3b474fbfc56b1664c8c7841550bccecbe7b74c30e45ce938ffca1180b4dff5",
							},
						],
						inputParamEntries: [
							{
								field: "task_type",
								valueKind: "string",
								value: "Convert to Markdown",
							},
						],
						outputMappingEntries: [
							{ field: "ocr_result_id", value: "ocr_result_id" },
							{ field: "text", value: "ocr_text" },
							{ field: "result", value: "ocr_raw_result" },
						],
					},
					{
						nodeKey: "route_keyword",
						nodeType: "condition",
						inputKey: "",
						outputKey: "contains_urgent",
						tools: [],
						sourceKey: "ocr_text",
						operator: "contains",
						value: "URGENT",
						caseSensitive: false,
						trueTarget: "urgent_worker",
						falseTarget: "general_worker",
					},
					{
						nodeKey: "urgent_worker",
						nodeType: "worker",
						inputKey: "ocr_text",
						outputKey: "summary",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle urgent notices.",
						maxIterations: 3,
					},
					{
						nodeKey: "general_worker",
						nodeType: "worker",
						inputKey: "ocr_text",
						outputKey: "summary",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle routine notices.",
						maxIterations: 3,
					},
				],
				edges: [
					{ fromNode: "extract_ocr", toNode: "route_keyword" },
					{ fromNode: "route_keyword", toNode: "urgent_worker" },
					{ fromNode: "route_keyword", toNode: "general_worker" },
					{ fromNode: "urgent_worker", toNode: "END" },
					{ fromNode: "general_worker", toNode: "END" },
				],
			}),
			modelCatalog,
			toolCatalog,
			executionModelCatalog: [...executionModelCatalog],
		});

		expect(draft.entryNode).toBe("extract_ocr");
		expect(draft.nodes).toHaveLength(4);
	});

	test("accepts a generated supervisor graph with finish_target", () => {
		const draft = materializeGeneratedWorkflowDraft({
			generated: parseGeneratedPlan({
				name: "OCR Review Supervisor",
				description: "Route OCR text to one specialist, then save it.",
				entryNode: "ocr_review_supervisor",
				nodes: [
					{
						nodeKey: "ocr_review_supervisor",
						nodeType: "supervisor",
						inputKey: "ocr_text",
						outputKey: "ocr_review_summary",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						members: ["billing_worker", "operations_worker"],
						inputPrompt: "Route this OCR text to exactly one specialist.",
						maxIterations: 6,
						finishTarget: "save_review_summary",
					},
					{
						nodeKey: "billing_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle billing OCR text.",
						maxIterations: 3,
					},
					{
						nodeKey: "operations_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle operations OCR text.",
						maxIterations: 3,
					},
					{
						nodeKey: "save_review_summary",
						nodeType: "tool",
						inputKey: "",
						outputKey: "",
						tools: ["create_document_description"],
						inputMappingEntries: [
							{ field: "text", value: "ocr_review_summary" },
							{ field: "model_provider", value: "_const:OPENAI" },
							{ field: "model_name", value: "_const:gpt-4.1-mini" },
							{ field: "model_version", value: "_const:" },
						],
						inputParamEntries: [],
						outputMappingEntries: [],
					},
				],
				edges: [
					{
						fromNode: "ocr_review_supervisor",
						toNode: "save_review_summary",
					},
					{ fromNode: "save_review_summary", toNode: "END" },
				],
			}),
			modelCatalog,
			toolCatalog,
			executionModelCatalog: [...executionModelCatalog],
		});

		expect(
			draft.nodes.find((node) => node.nodeKey === "ocr_review_supervisor"),
		).toBeDefined();
	});

	test("adds the missing explicit edge for a supervisor finish_target", () => {
		const draft = materializeGeneratedWorkflowDraft({
			generated: parseGeneratedPlan({
				name: "OCR Review Supervisor",
				description: "Route OCR text to one specialist, then save it.",
				entryNode: "ocr_review_supervisor",
				nodes: [
					{
						nodeKey: "ocr_review_supervisor",
						nodeType: "supervisor",
						inputKey: "ocr_text",
						outputKey: "ocr_review_summary",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						members: ["billing_worker", "operations_worker"],
						inputPrompt: "Route this OCR text to exactly one specialist.",
						maxIterations: 6,
						finishTarget: "save_review_summary",
					},
					{
						nodeKey: "billing_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle billing OCR text.",
						maxIterations: 3,
					},
					{
						nodeKey: "operations_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Handle operations OCR text.",
						maxIterations: 3,
					},
					{
						nodeKey: "save_review_summary",
						nodeType: "tool",
						inputKey: "",
						outputKey: "",
						tools: ["create_document_description"],
						inputMappingEntries: [
							{ field: "text", value: "ocr_review_summary" },
							{ field: "model_provider", value: "_const:OPENAI" },
							{ field: "model_name", value: "_const:gpt-4.1-mini" },
							{ field: "model_version", value: "_const:" },
						],
						inputParamEntries: [],
						outputMappingEntries: [],
					},
				],
				edges: [{ fromNode: "save_review_summary", toNode: "END" }],
			}),
			modelCatalog,
			toolCatalog,
			executionModelCatalog: [...executionModelCatalog],
		});

		expect(draft.edges).toContainEqual({
			fromNode: "ocr_review_supervisor",
			toNode: "save_review_summary",
		});
	});

	test("accepts a generated supervisor graph that finishes directly to END", () => {
		const draft = materializeGeneratedWorkflowDraft({
			generated: parseGeneratedPlan({
				name: "Image Quality Review",
				description: "Route an image to the correct specialist and finish.",
				entryNode: "quality_review_supervisor",
				nodes: [
					{
						nodeKey: "quality_review_supervisor",
						nodeType: "supervisor",
						inputKey: "temp_url",
						outputKey: "quality_review",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						members: ["good_worker", "bad_worker"],
						inputMode: "image_url",
						inputPrompt: "Route this image to exactly one quality specialist.",
						maxIterations: 6,
					},
					{
						nodeKey: "good_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Explain why the image is good.",
						maxIterations: 3,
					},
					{
						nodeKey: "bad_worker",
						nodeType: "worker",
						inputKey: "",
						outputKey: "",
						model: "OPENAI / gpt-4.1-mini",
						tools: [],
						systemMessage: "Explain why the image is bad.",
						maxIterations: 3,
					},
				],
				edges: [],
			}),
			modelCatalog,
			toolCatalog,
			executionModelCatalog: [...executionModelCatalog],
		});

		expect(draft.nodes).toHaveLength(3);
	});

	test("rejects generated condition routers that branch to the same target", () => {
		expect(() =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Broken Router",
					description: "This should fail before opening in the editor.",
					entryNode: "route_keyword",
					nodes: [
						{
							nodeKey: "route_keyword",
							nodeType: "condition",
							inputKey: "",
							outputKey: "",
							tools: [],
							sourceKey: "ocr_text",
							operator: "contains",
							value: "invoice",
							caseSensitive: false,
							trueTarget: "billing_worker",
							falseTarget: "billing_worker",
						},
						{
							nodeKey: "billing_worker",
							nodeType: "worker",
							inputKey: "ocr_text",
							outputKey: "summary",
							model: "OPENAI / gpt-4.1-mini",
							tools: [],
							systemMessage: "Handle billing OCR text.",
							maxIterations: 3,
						},
					],
					edges: [
						{ fromNode: "route_keyword", toNode: "billing_worker" },
						{ fromNode: "billing_worker", toNode: "END" },
					],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			}),
		).toThrow(/two different targets/i);
	});

	test("rejects top-level tool inputs nested inside input_params", () => {
		expect(() =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Broken OCR Tool",
					description: "This should fail before opening in the editor.",
					entryNode: "extract_ocr",
					nodes: [
						{
							nodeKey: "extract_ocr",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: ["create_document_ocr"],
							inputMappingEntries: [{ field: "temp_url", value: "temp_url" }],
							inputParamEntries: [
								{
									field: "model_provider",
									valueKind: "string",
									value: "REPLICATE",
								},
								{
									field: "model_name",
									valueKind: "string",
									value: "mind-ware/dots-ocr-with-confidence",
								},
								{
									field: "model_version",
									valueKind: "string",
									value: "",
								},
							],
							outputMappingEntries: [
								{ field: "text", value: "ocr_text" },
								{ field: "ocr_result_id", value: "ocr_result_id" },
							],
						},
					],
					edges: [{ fromNode: "extract_ocr", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			}),
		).toThrow(/inputMappingEntries, not inputParamEntries/i);
	});

	test("rejects unknown execution model triples before runtime", () => {
		expect(() =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Broken OCR Version",
					description: "This should fail before runtime.",
					entryNode: "extract_ocr",
					nodes: [
						{
							nodeKey: "extract_ocr",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: ["create_document_ocr"],
							inputMappingEntries: [
								{ field: "model_provider", value: "_const:REPLICATE" },
								{
									field: "model_name",
									value: "_const:lucataco/deepseek-ocr",
								},
								{ field: "model_version", value: "_const:" },
							],
							inputParamEntries: [],
							outputMappingEntries: [
								{ field: "text", value: "ocr_text" },
								{ field: "ocr_result_id", value: "ocr_result_id" },
							],
						},
					],
					edges: [{ fromNode: "extract_ocr", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			}),
		).toThrow(/unknown execution model/i);
	});

	test("checks the model of an embedding tool only when the draft names one", () => {
		const draft = (
			inputMappingEntries: Array<{ field: string; value: string }>,
		) =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Embed",
					description: "Embeds an image.",
					entryNode: "embed",
					nodes: [
						{
							nodeKey: "embed",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: ["create_document_embedding"],
							inputMappingEntries,
							inputParamEntries: [],
							outputMappingEntries: [],
						},
					],
					edges: [{ fromNode: "embed", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [
					...executionModelCatalog,
					{
						provider: "GOOGLE",
						name: "gemini-embedding-2",
						version: "",
						type: "embedding",
					},
				],
			});
		const gemini = [
			{ field: "model_provider", value: "_const:GOOGLE" },
			{ field: "model_name", value: "_const:gemini-embedding-2" },
			{ field: "model_version", value: "_const:" },
		];

		expect(() => draft([])).not.toThrow();
		expect(() => draft(gemini)).not.toThrow();
		expect(() => draft(gemini.slice(0, 1))).toThrow(/must set model_provider/);
		expect(() =>
			draft([
				gemini[0],
				{ field: "model_name", value: "_const:gemini-embedding-9" },
				gemini[2],
			]),
		).toThrow(/unknown execution model/i);
	});

	test("accepts only a model of the type that the tool needs", () => {
		const catalog = [
			...executionModelCatalog,
			{
				provider: "REPLICATE",
				name: "openai/clip",
				version: "",
				type: "embedding",
			},
			// One model with a record for each of two types.
			{ provider: "OPENAI", name: "gpt-6-luna", version: "", type: "decision" },
			{ provider: "OPENAI", name: "gpt-6-luna", version: "", type: "chat" },
		];
		const draft = (tool: string, modelName: string) => {
			const model = catalog.find(({ name }) => name === modelName);
			if (!model) throw new Error(`${modelName} is not in the catalog`);
			return materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "One tool",
					description: "Runs one tool.",
					entryNode: "run",
					nodes: [
						{
							nodeKey: "run",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: [tool],
							inputMappingEntries: [
								...(tool === "create_document_description"
									? [{ field: "text", value: "_const:A receipt" }]
									: []),
								{ field: "model_provider", value: `_const:${model.provider}` },
								{ field: "model_name", value: `_const:${model.name}` },
								{ field: "model_version", value: `_const:${model.version}` },
							],
							inputParamEntries: [],
							outputMappingEntries: [],
						},
					],
					edges: [{ fromNode: "run", toNode: "END" }],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: catalog,
			});
		};

		for (const [tool, fitting, unfit, type] of [
			["create_document_embedding", "openai/clip", "gpt-4.1-mini", "embedding"],
			["create_document_ocr", "lucataco/deepseek-ocr", "vufinder/sam3", "ocr"],
			[
				"create_document_segmentation",
				"vufinder/sam3",
				"lucataco/deepseek-ocr",
				"segmentation",
			],
			["create_document_description", "gpt-6-luna", "openai/clip", "chat"],
		] as const) {
			expect(() => draft(tool, fitting)).not.toThrow();
			expect(() => draft(tool, unfit)).toThrow(`needs a model of type ${type}`);
		}
	});

	test("rejects save tools that read from a supervisor member output key", () => {
		expect(() =>
			materializeGeneratedWorkflowDraft({
				generated: parseGeneratedPlan({
					name: "Broken Supervisor Save",
					description: "This should fail before runtime.",
					entryNode: "ocr_review_supervisor",
					nodes: [
						{
							nodeKey: "ocr_review_supervisor",
							nodeType: "supervisor",
							inputKey: "ocr_text",
							outputKey: "ocr_review_summary",
							model: "OPENAI / gpt-4.1-mini",
							tools: [],
							members: ["billing_worker", "operations_worker"],
							maxIterations: 2,
							finishTarget: "save_summary",
						},
						{
							nodeKey: "billing_worker",
							nodeType: "worker",
							inputKey: "",
							outputKey: "summary",
							model: "OPENAI / gpt-4.1-mini",
							tools: [],
							systemMessage: "Handle billing OCR text.",
							maxIterations: 2,
						},
						{
							nodeKey: "operations_worker",
							nodeType: "worker",
							inputKey: "",
							outputKey: "summary",
							model: "OPENAI / gpt-4.1-mini",
							tools: [],
							systemMessage: "Handle operations OCR text.",
							maxIterations: 2,
						},
						{
							nodeKey: "save_summary",
							nodeType: "tool",
							inputKey: "",
							outputKey: "",
							tools: ["create_document_description"],
							inputMappingEntries: [
								{ field: "text", value: "summary" },
								{ field: "model_provider", value: "_const:OPENAI" },
								{ field: "model_name", value: "_const:gpt-4.1-mini" },
								{ field: "model_version", value: "_const:" },
							],
							inputParamEntries: [],
							outputMappingEntries: [],
						},
					],
					edges: [
						{ fromNode: "ocr_review_supervisor", toNode: "save_summary" },
						{ fromNode: "save_summary", toNode: "END" },
					],
				}),
				modelCatalog,
				toolCatalog,
				executionModelCatalog: [...executionModelCatalog],
			}),
		).toThrow(/missing resolvable values for required inputs: text/i);
	});
});

describe("draftFromModelResponse", () => {
	const catalog = {
		modelCatalog,
		toolCatalog,
		executionModelCatalog: [...executionModelCatalog],
	};
	const completed = { response_metadata: { status: "completed" } };
	const unknownToolPlan = {
		name: "Email Workflow",
		description: "Try to email a summary.",
		entryNode: "send_email",
		nodes: [
			{
				nodeKey: "send_email",
				nodeType: "tool",
				inputKey: "",
				outputKey: "",
				tools: ["send_email"],
				inputMappingEntries: [],
				inputParamEntries: [],
				outputMappingEntries: [],
			},
		],
		edges: [{ fromNode: "send_email", toNode: "END" }],
	};

	function failure(run: () => unknown) {
		try {
			run();
		} catch (error) {
			return error;
		}
		throw new Error("Expected a failure");
	}

	test("reports a draft that cannot be built as a 400 with its reason", () => {
		const error = failure(() =>
			draftFromModelResponse(
				{ raw: completed, parsed: unknownToolPlan },
				catalog,
				"OPENAI",
			),
		);
		expect(error).toBeInstanceOf(ServiceError);
		expect((error as ServiceError).status).toBe(400);
		expect((error as ServiceError).message).toMatch(/unknown tool/i);
	});

	test("reports the model's impossible reason as a 400", () => {
		const error = failure(() =>
			draftFromModelResponse(
				{
					raw: completed,
					parsed: {
						...unknownToolPlan,
						impossibleReason: "Email is not supported.",
					},
				},
				catalog,
				"OPENAI",
			),
		);
		expect(error).toBeInstanceOf(ServiceError);
		expect((error as ServiceError).status).toBe(400);
		expect((error as ServiceError).message).toBe("Email is not supported.");
	});

	test("reports a refusal as a 400", () => {
		const error = failure(() =>
			draftFromModelResponse(
				{
					raw: {
						response_metadata: {
							status: "completed",
							output: [{ content: [{ type: "refusal" }] }],
						},
					},
					parsed: unknownToolPlan,
				},
				catalog,
				"OPENAI",
			),
		);
		expect(error).toBeInstanceOf(ServiceError);
		expect((error as ServiceError).status).toBe(400);
	});

	test("leaves incomplete or malformed responses as generation failures", () => {
		const incomplete = failure(() =>
			draftFromModelResponse(
				{
					raw: { response_metadata: { status: "incomplete" } },
					parsed: unknownToolPlan,
				},
				catalog,
				"OPENAI",
			),
		);
		const malformed = failure(() =>
			draftFromModelResponse(
				{ raw: completed, parsed: { nodes: 3 } },
				catalog,
				"OPENAI",
			),
		);
		expect(incomplete).not.toBeInstanceOf(ServiceError);
		expect(malformed).not.toBeInstanceOf(ServiceError);
	});

	test("reports a catalog without worker models as a 409", () => {
		const error = failure(() =>
			draftFromModelResponse(
				{ raw: completed, parsed: unknownToolPlan },
				{ ...catalog, modelCatalog: [] },
				"OPENAI",
			),
		);
		expect(error).toBeInstanceOf(ServiceError);
		expect((error as ServiceError).status).toBe(409);
	});
});
