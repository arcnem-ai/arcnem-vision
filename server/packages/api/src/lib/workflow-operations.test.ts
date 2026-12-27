import { describe, expect, test } from "bun:test";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { and, eq, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
	createWorkflow,
	getWorkflow,
	getWorkflowCatalog,
	updateWorkflow,
} from "./workflow-operations";

const organizationId = "019f0400-0000-7000-8000-000000000001";
const workflowId = "019f0400-0000-7000-8000-000000000002";
const modelId = "019f0400-0000-7000-8000-000000000003";
const decisionModelId = "019f0400-0000-7000-8000-000000000004";
const claudeModelId = "019f0400-0000-7000-8000-000000000005";
const geminiModelId = "019f0400-0000-7000-8000-000000000006";
const access = { userId: "user-1", organizationId };
const definition = {
	name: "Experiment",
	description: "",
	entryNode: "review",
	stateSchema: { result: "overwrite" as const },
	nodes: [
		{
			nodeKey: "review",
			nodeType: "worker",
			modelId,
			x: 80,
			y: 80,
			config: { system_message: "Review the document." },
		},
	],
	edges: [{ fromNode: "review", toNode: "END" }],
};
const oldRevision = "2026-09-09 12:00:00.123456";

function database({ member = true, revision = oldRevision } = {}) {
	let writes = 0;
	let lock: string | undefined;
	let updatedValues: Record<string, unknown> = {};
	const dialect = new PgDialect();
	const scoped = (where: SQL) => {
		const params = dialect.sqlToQuery(where).params;
		return params.includes(organizationId) && params.includes(workflowId);
	};
	const record = {
		id: workflowId,
		organizationId,
		revision,
		...definition,
		archivedAt: null,
		agentGraphNodes: [
			{
				...definition.nodes[0],
				id: "node-1",
				inputKey: null,
				outputKey: null,
				config: {
					...definition.nodes[0].config,
					uiPosition: { x: 123, y: 456 },
				},
				agentGraphNodeTools: [],
			},
		],
		agentGraphEdges: definition.edges,
	};
	const db = {
		query: {
			members: {
				findFirst: async () => (member ? { id: "member-1" } : undefined),
			},
			models: {
				findMany: async () => [
					{
						id: modelId,
						provider: "OPENAI",
						name: "test-model",
						version: null,
						type: "chat",
						config: {},
					},
					{
						id: decisionModelId,
						provider: "OPENAI",
						name: "gpt-6-luna",
						version: null,
						type: "decision",
						config: { decision_adapter: "openai_decisions" },
					},
					{
						id: claudeModelId,
						provider: "ANTHROPIC",
						name: "claude-opus-5-6",
						version: null,
						type: "chat",
						config: {},
					},
					{
						id: geminiModelId,
						provider: "GOOGLE",
						name: "gemini-4-carbon",
						version: null,
						type: "chat",
						config: { reasoning_efforts: ["low", "medium", "high"] },
					},
				],
			},
			tools: { findMany: async () => [] },
			agentGraphs: {
				findFirst: async (input: {
					where: (
						row: typeof schema.agentGraphs,
						operators: { and: typeof and; eq: typeof eq },
					) => SQL;
				}) =>
					scoped(input.where(schema.agentGraphs, { and, eq }))
						? record
						: undefined,
			},
			agentGraphNodes: { findMany: async () => [] },
		},
		select: () => ({
			from: () => ({
				where: (where: SQL) => ({
					for: async (mode: string) => {
						lock = mode;
						return scoped(where) ? [record] : [];
					},
				}),
			}),
		}),
		insert: () => ({
			values: () => {
				writes++;
				return {
					returning: async () => [
						{ id: workflowId, nodeKey: "review", revision },
					],
				};
			},
		}),
		delete: () => ({
			where: async () => {
				writes++;
			},
		}),
		update: () => ({
			set: (values: Record<string, unknown>) => {
				updatedValues = values;
				writes++;
				return {
					where: () => ({
						returning: async () => [
							{ id: workflowId, revision: "2026-09-09 12:00:00.123457" },
						],
					}),
				};
			},
		}),
		transaction: async <T>(callback: (tx: unknown) => Promise<T>) =>
			callback(db),
	};
	return {
		db: db as unknown as PGDB,
		writes: () => writes,
		lock: () => lock,
		updatedValues: () => updatedValues,
	};
}

describe("workflow operations", () => {
	test("locks the scoped graph before rejecting a stale microsecond revision without writes", async () => {
		const fake = database();
		await expect(
			updateWorkflow(fake.db, access, {
				...definition,
				workflowId,
				expectedRevision: "2026-09-09 12:00:00.123000",
			}),
		).rejects.toMatchObject({ status: 409 });
		expect(fake.lock()).toBe("update");
		expect(fake.writes()).toBe(0);
	});

	test("rejects cross-organization reads and updates even for another valid member", async () => {
		const fake = database();
		await expect(
			getWorkflow(fake.db, "other-organization", workflowId),
		).rejects.toMatchObject({ status: 404 });
		await expect(
			updateWorkflow(
				fake.db,
				{ ...access, organizationId: "other-organization" },
				{ ...definition, workflowId, expectedRevision: oldRevision },
			),
		).rejects.toMatchObject({ status: 404 });
		expect(fake.writes()).toBe(0);
	});

	test("requires current membership before creating or changing a workflow", async () => {
		const fake = database({ member: false });
		await expect(
			createWorkflow(fake.db, access, definition),
		).rejects.toMatchObject({ status: 403 });
		await expect(
			updateWorkflow(fake.db, access, { ...definition, workflowId }),
		).rejects.toMatchObject({ status: 403 });
		expect(fake.writes()).toBe(0);
	});

	test("validates runtime configuration and catalog references before writes", async () => {
		const fake = database();
		await expect(
			createWorkflow(fake.db, access, {
				...definition,
				nodes: [
					{ ...definition.nodes[0], config: { reasoning_effort: "invalid" } },
				],
			}),
		).rejects.toThrow();
		await expect(
			createWorkflow(fake.db, access, {
				...definition,
				nodes: [{ ...definition.nodes[0], modelId: "unknown-model" }],
			}),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			createWorkflow(fake.db, access, {
				...definition,
				stateSchema: { result: "sum" },
			} as never),
		).rejects.toThrow();
		await expect(
			createWorkflow(fake.db, access, { ...definition, entryNode: "missing" }),
		).rejects.toMatchObject({
			status: 400,
			message: 'Entry node "missing" does not exist.',
		});
		await expect(
			updateWorkflow(fake.db, access, {
				...definition,
				workflowId,
				entryNode: "missing",
			}),
		).rejects.toMatchObject({ status: 400 });
		expect(fake.writes()).toBe(0);
	});

	test("accepts Claude and Gemini worker models except with an effort they do not have", async () => {
		const withModel = (modelId: string, reasoning_effort?: string) => ({
			...definition,
			nodes: [
				{
					...definition.nodes[0],
					modelId,
					config: reasoning_effort ? { reasoning_effort } : {},
				},
			],
		});
		for (const [modelId, reasoning_effort] of [
			[claudeModelId, "none"],
			[claudeModelId, "minimal"],
			[geminiModelId, "none"],
			[geminiModelId, "xhigh"],
		] as const) {
			const fake = database();
			await expect(
				createWorkflow(fake.db, access, withModel(modelId, reasoning_effort)),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(
					/^Node "review": .* cannot use reasoning_effort/,
				),
			});
			expect(fake.writes()).toBe(0);
		}
		for (const input of [
			withModel(claudeModelId),
			withModel(claudeModelId, "max"),
			withModel(geminiModelId, "high"),
		]) {
			await expect(
				createWorkflow(database().db, access, input),
			).resolves.toMatchObject({ id: workflowId });
		}
		// Unchanged for OpenAI models.
		await expect(
			createWorkflow(database().db, access, {
				...definition,
				nodes: [
					{ ...definition.nodes[0], config: { reasoning_effort: "none" } },
				],
			}),
		).resolves.toMatchObject({ id: workflowId });
	});

	test("round-trips the complete definition and keeps the stored canvas position", async () => {
		const fake = database();
		const workflow = await getWorkflow(fake.db, organizationId, workflowId);
		expect(workflow.revision).toBe(oldRevision);
		expect(workflow.definition.stateSchema).toEqual(definition.stateSchema);
		expect(workflow.definition.nodes[0]).toMatchObject({
			x: 123,
			y: 456,
			config: definition.nodes[0].config,
		});
		expect(workflow.definition.nodes[0]?.config).not.toHaveProperty(
			"uiPosition",
		);
		await expect(
			createWorkflow(fake.db, access, workflow.definition),
		).resolves.toMatchObject({ id: workflowId });
	});

	test("updates the revision and state schema while preserving omitted dashboard state schema", async () => {
		const fake = database();
		const result = await updateWorkflow(fake.db, access, {
			...definition,
			workflowId,
			expectedRevision: oldRevision,
		});
		expect(result.revision).not.toBe(oldRevision);
		expect(fake.updatedValues().stateSchema).toEqual(definition.stateSchema);
		const sql = new PgDialect().sqlToQuery(
			fake.updatedValues().updatedAt as SQL,
		).sql;
		expect(sql).toContain("greatest(clock_timestamp()");
		expect(sql).toContain("1 microsecond");
		await updateWorkflow(fake.db, access, {
			...definition,
			stateSchema: undefined,
			workflowId,
		});
		expect(fake.updatedValues()).not.toHaveProperty("stateSchema");
	});

	test("catalog exposes model IDs and node configuration schemas", async () => {
		const catalog = await getWorkflowCatalog(database().db);
		expect(catalog.models[0]?.id).toBe(modelId);
		expect(catalog.nodeTypes.map((node) => node.nodeType)).toEqual([
			"worker",
			"supervisor",
			"condition",
			"tool",
			"decision",
		]);
		expect(catalog.models.map((model) => model.id)).toEqual([
			modelId,
			claudeModelId,
			geminiModelId,
		]);
		expect(catalog.decisionModels.map((model) => model.id)).toEqual([
			decisionModelId,
		]);
		expect(
			catalog.nodeTypes.find((node) => node.nodeType === "decision"),
		).toMatchObject({
			requiresModel: true,
			requiresTools: false,
			acceptsTools: false,
		});
		expect(catalog.nodeTypes[0]).toMatchObject({
			requiresTools: false,
			acceptsTools: true,
			toolCount: null,
		});
		expect(catalog.nodeTypes[0]?.configSchema).toHaveProperty(
			"properties.reasoning_effort",
		);
		expect(catalog.nodeTypes[0]?.configSchema).toHaveProperty(
			"properties.provider_strict_output.type",
			"boolean",
		);
		expect(catalog.nodeTypes[0]?.configSchema).toHaveProperty(
			"properties.provider_strict_output.description",
			"Ask the selected provider to enforce output_schema as strict structured output.",
		);
		expect(catalog.nodeTypes[0]?.configSchema).toHaveProperty(
			"properties.output_schema.description",
			expect.stringContaining("Validate the worker's final JSON output"),
		);
	});

	test("accepts decision nodes and rejects each broken question rule", async () => {
		const fake = database();
		await expect(
			createWorkflow(fake.db, access, decisionDefinition()),
		).resolves.toMatchObject({ id: workflowId });
		const writesAfterCreate = fake.writes();

		const broken: Array<[string, unknown[], RegExp]> = [
			["no questions", [], /1 to 400 entries/],
			[
				"too many questions",
				Array.from({ length: 401 }, (_, index) => ({
					...predicate,
					name: `q${index}`,
				})),
				/1 to 400 entries/,
			],
			[
				"bad name",
				[{ ...predicate, name: "1sharp" }],
				/must start with a letter/,
			],
			[
				"long name",
				[{ ...predicate, name: `a${"b".repeat(64)}` }],
				/must start with a letter/,
			],
			["duplicate name", [predicate, predicate], /more than once/],
			[
				"bad type",
				[{ ...predicate, type: "rank" }],
				/predicate, choice or score/,
			],
			[
				"blank instructions",
				[{ ...predicate, instructions: "  " }],
				/needs instructions/,
			],
			[
				"predicate with choices",
				[{ ...predicate, choices: choice.choices }],
				/cannot have choices or levels/,
			],
			[
				"choice with levels",
				[{ ...choice, levels: score.levels }],
				/cannot have levels/,
			],
			[
				"one choice",
				[{ ...choice, choices: [{ value: "receipt" }] }],
				/2 to 255 choices/,
			],
			[
				"too many choices",
				[
					{
						...choice,
						choices: Array.from({ length: 256 }, (_, index) => ({
							value: `v${index}`,
						})),
					},
				],
				/2 to 255 choices/,
			],
			[
				"duplicate choice",
				[{ ...choice, choices: [{ value: "a" }, { value: " a " }] }],
				/more than once/,
			],
			[
				"empty choice",
				[{ ...choice, choices: [{ value: "a" }, { value: " " }] }],
				/empty value/,
			],
			[
				"score with choices",
				[{ ...score, choices: choice.choices }],
				/cannot have choices/,
			],
			[
				"one level",
				[{ ...score, levels: [{ value: "low" }] }],
				/2 to 10 levels/,
			],
			[
				"too many levels",
				[
					{
						...score,
						levels: Array.from({ length: 11 }, (_, index) => ({
							value: `l${index}`,
						})),
					},
				],
				/2 to 10 levels/,
			],
			[
				"duplicate level",
				[{ ...score, levels: [{ value: "low" }, { value: "low" }] }],
				/more than once/,
			],
		];
		for (const [label, questions, message] of broken) {
			await expect(
				createWorkflow(fake.db, access, decisionDefinition({ questions })),
				label,
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringMatching(message),
			});
		}
		await expect(
			createWorkflow(
				fake.db,
				access,
				decisionDefinition({ input_mode: "audio" }),
			),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			createWorkflow(fake.db, access, {
				...decisionDefinition(),
				nodes: [{ ...decisionDefinition().nodes[0], outputKey: null }],
			}),
		).rejects.toMatchObject({ status: 400 });
		await expect(
			createWorkflow(fake.db, access, {
				...decisionDefinition(),
				nodes: [{ ...decisionDefinition().nodes[0], toolIds: ["tool-1"] }],
			}),
		).rejects.toMatchObject({ status: 400 });
		expect(fake.writes()).toBe(writesAfterCreate);
	});

	test("matches decision nodes to decision models and other nodes to worker models", async () => {
		const fake = database();
		await expect(
			createWorkflow(fake.db, access, {
				...decisionDefinition(),
				nodes: [{ ...decisionDefinition().nodes[0], modelId }],
			}),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining("compatible decision model"),
		});
		await expect(
			createWorkflow(fake.db, access, {
				...definition,
				nodes: [{ ...definition.nodes[0], modelId: decisionModelId }],
			}),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining("compatible worker model"),
		});
		expect(fake.writes()).toBe(0);
	});

	test("accepts condition source paths and numeric operators", async () => {
		const fake = database();
		const condition = (config: Record<string, unknown>) => ({
			...definition,
			entryNode: "route",
			nodes: [
				{
					nodeKey: "route",
					nodeType: "condition",
					x: 0,
					y: 0,
					config: {
						source_key: "answers",
						source_path: "sharp.probability",
						operator: "gte",
						value: "0.8",
						true_target: "review",
						false_target: "END",
						...config,
					},
				},
				definition.nodes[0],
			],
			edges: [
				{ fromNode: "route", toNode: "review" },
				{ fromNode: "route", toNode: "END" },
				...definition.edges,
			],
		});
		await expect(
			createWorkflow(fake.db, access, condition({})),
		).resolves.toMatchObject({ id: workflowId });
		await expect(
			createWorkflow(fake.db, access, condition({ value: "high" })),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining("finite number"),
		});
		await expect(
			createWorkflow(fake.db, access, condition({ source_path: "a..b" })),
		).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining("invalid segment"),
		});
		await expect(
			createWorkflow(fake.db, access, condition({ operator: "between" })),
		).rejects.toMatchObject({ status: 400 });
	});
});

const predicate = {
	name: "sharp",
	type: "predicate",
	instructions: "Is the image in focus?",
};
const choice = {
	name: "doc_type",
	type: "choice",
	instructions: "What kind of document is this?",
	choices: [
		{ value: "receipt" },
		{ value: "other", description: "Anything else" },
	],
};
const score = {
	name: "legibility",
	type: "score",
	instructions: "How legible is the text?",
	levels: [{ value: "unreadable" }, { value: "clear" }],
};

function decisionDefinition(config: Record<string, unknown> = {}) {
	return {
		...definition,
		entryNode: "inspect",
		nodes: [
			{
				nodeKey: "inspect",
				nodeType: "decision",
				modelId: decisionModelId,
				inputKey: "temp_url",
				outputKey: "answers",
				x: 0,
				y: 0,
				toolIds: [] as string[],
				config: {
					input_mode: "image_url",
					questions: [predicate, choice, score],
					...config,
				},
			},
		],
		edges: [{ fromNode: "inspect", toNode: "END" }],
	};
}
