import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { schema } from "@arcnem-vision/db";
import { ensureCatalog } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	insertWorkflowGraphFromSnapshot,
	insertWorkflowTemplate,
} from "@arcnem-vision/db/workflow-graph";
import type { JSONValue, WorkflowNodeConfig } from "@arcnem-vision/shared";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { validateTemplateSnapshot } from "./workflow-operations";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// The test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

const query = await Bun.file(
	resolve(import.meta.dir, "../../../db/queries/workflows-refused-by-save.sql"),
).text();

const strictObject = {
	type: "object",
	additionalProperties: false,
	required: ["value"],
};
const property = (value: JSONValue) => ({
	output_schema: { type: "object", properties: { value } },
});
const strict = (value: JSONValue, root: WorkflowNodeConfig = {}) => ({
	provider_strict_output: true,
	output_schema: { ...strictObject, properties: { value }, ...root },
});

// Whether each config is refused comes from the validation of a save.
const WORKER_CONFIGS: WorkflowNodeConfig[] = [
	{},
	{ max_iterations: 25 },
	{ max_iterations: 26 },
	{ output_schema: {} },
	{ output_schema: { type: "" } },
	{ output_schema: { type: "array" } },
	{ output_schema: { type: ["object"] } },
	{ output_schema: { type: "object", description: "x" } },
	{ output_schema: { type: "object", items: { type: "string" } } },
	{ output_schema: { type: "object", required: "value" } },
	{ output_schema: { type: "object", properties: [] } },
	{ output_schema: "object" },
	property({ type: "string", minLength: 1, pattern: "^v2$" }),
	property({ type: "string", minLength: 1.5 }),
	property({ type: "string", maxLength: 10 }),
	property({ type: "string", pattern: null }),
	property({ type: "string", pattern: "" }),
	property({ type: "string", pattern: "^(?=.*\\d).+$" }),
	property({ type: "string", pattern: "a(?!b)" }),
	property({ type: "string", pattern: "(?<=a)b" }),
	property({ type: "string", pattern: "(?<!a)b" }),
	property({ type: "string", pattern: "(a)\\1" }),
	property({ type: "string", pattern: "(?P<a>a)(?P=a)" }),
	property({ type: "string", pattern: "(?<a>a)\\k<a>" }),
	property({ type: "string", pattern: "\\u0041" }),
	property({ type: "string", pattern: "[\\d\\1]" }),
	// Go supports these.
	property({ type: "string", pattern: "\\(?=a" }),
	property({ type: "string", pattern: "[(?=a)]" }),
	property({ type: "string", pattern: "[]\\](?=a)]" }),
	property({ type: "string", pattern: "[[:alpha:](?=]" }),
	property({ type: "string", pattern: "\\Q(?=\\1\\E\\\\1" }),
	property({ type: "string", pattern: "(?i)(?P<a>a)(?<b>b)(?:c)(?s-i:.)" }),
	property({
		type: "string",
		pattern: "\\A\\x41\\x{1F600}\\012\\pL\\p{Greek}\\/\\z",
	}),
	property({
		type: "array",
		items: { type: "string", pattern: "a(?!b)" },
	}),
	property({ type: ["string", "null"], enum: ["low", null] }),
	property({ type: "integer", enum: [1] }),
	property({ type: "number", minimum: 0.5, maximum: 1 }),
	property({ type: "number", exclusiveMinimum: true }),
	property({ type: "object", additionalProperties: {} }),
	property({ type: "text" }),
	property({ type: ["string", 1] }),
	property({ type: ["string", "text"] }),
	property({ type: [] }),
	property({}),
	property(null),
	property({ type: "array", uniqueItems: true, maxItems: 2 }),
	property({ type: "array", items: { type: "string", format: "date" } }),
	property({ type: "array", items: { type: "string" } }),
	property({ type: "object", properties: { inner: { title: "x" } } }),
	{ provider_strict_output: true },
	{ provider_strict_output: false },
	strict({ type: "string" }),
	strict({ type: "string" }, { type: null }),
	strict({ type: "string" }, { additionalProperties: true }),
	strict({ type: "string" }, { required: [] }),
	strict({ type: "string" }, { required: ["value", "other"] }),
	strict({ type: "object" }),
	strict({ ...strictObject, properties: { value: { type: "null" } } }),
	strict({ type: "array" }),
	strict({ type: "array", items: { type: "object" } }),
	strict({ type: "string", properties: { inner: { type: "object" } } }),
];

describePostgres("the query for stored workflows that a save refuses", () => {
	test("agrees with the validation of a save and writes nothing", async () => {
		const client = drizzle({
			connection: { connectionString: databaseURL },
			casing: "snake_case",
			schema,
		}) as PGDB;
		try {
			await client.transaction(async (tx) => {
				const db = tx as unknown as PGDB;
				const { models, tools } = await ensureCatalog(db);
				const [organization] = await db
					.insert(schema.organizations)
					.values({ name: "Test", slug: randomUUID() })
					.returning();
				if (!organization) throw new Error("expected an organization");

				const node = (nodeKey: string, values: object = {}) => ({
					nodeKey,
					nodeType: "worker",
					x: 0,
					y: 0,
					inputKey: null,
					outputKey: null,
					modelId: models.gpt41Mini as string | null,
					toolIds: [] as string[],
					config: {} as WorkflowNodeConfig,
					...values,
				});
				const graph = (
					nodes: ReturnType<typeof node>[],
					edges = [{ fromNode: "first", toNode: "END" }],
				) => ({
					name: "Stored",
					description: null,
					entryNode: "first",
					stateSchema: null as Record<string, unknown> | null,
					nodes,
					edges,
				});
				const supervisors = (second: string) =>
					graph(
						[
							node("first", {
								nodeType: "supervisor",
								config: { members: ["shared"], finish_target: "second" },
							}),
							node("second", {
								nodeType: "supervisor",
								config: { members: [second] },
							}),
							node("shared"),
							...(second === "shared" ? [] : [node(second)]),
						],
						[{ fromNode: "first", toNode: "second" }],
					);
				const fork = (second: object, edges: string[][] = []) =>
					graph(
						[node("first"), node("second", second)],
						[["first", "END"], ["first", "second"], ...edges].map(
							([fromNode = "", toNode = ""]) => ({ fromNode, toNode }),
						),
					);
				const toolNode = {
					nodeType: "tool",
					modelId: null,
					toolIds: [tools.createDocOCR],
				};
				const both = [
					fork({}),
					fork({}, [["second", "END"]]),
					fork(toolNode),
					fork(toolNode, [["second", "END"]]),
					...WORKER_CONFIGS.map((config) => graph([node("first", { config })])),
					supervisors("shared"),
					supervisors("other"),
				];
				const tool = (toolId: string) =>
					graph([
						node("first", {
							nodeType: "tool",
							modelId: null,
							toolIds: [toolId],
						}),
					]);
				const templatesOnly = [
					graph([node("first", { modelId: randomUUID() })]),
					graph([node("first", { modelId: models.gpt6LunaDecisions })]),
					tool(tools.createDocOCR),
					tool(randomUUID()),
					graph([node("first", { toolIds: [tools.createDocOCR] })]),
					graph([node("first", { toolIds: [randomUUID()] })]),
					{ ...graph([node("first")]), stateSchema: { a: "append" } },
					{ ...graph([node("first")]), stateSchema: { a: "sum" } },
				];

				const stored = new Map<string, object>();
				const expected = new Set<string>();
				const store = async (id: string, snapshot: (typeof both)[number]) => {
					stored.set(id, snapshot);
					await validateTemplateSnapshot(db, snapshot).catch(() =>
						expected.add(id),
					);
				};
				for (const snapshot of both) {
					const [workflow] = await db
						.insert(schema.agentGraphs)
						.values({
							name: snapshot.name,
							entryNode: snapshot.entryNode,
							organizationId: organization.id,
						})
						.returning();
					if (!workflow) throw new Error("expected a workflow");
					await insertWorkflowGraphFromSnapshot(tx, {
						workflowId: workflow.id,
						snapshot,
					});
					await store(workflow.id, snapshot);
				}
				for (const snapshot of [...both, ...templatesOnly]) {
					const template = await insertWorkflowTemplate(tx, {
						organizationId: organization.id,
						visibility: "organization",
						snapshot,
					});
					await store(template.id, snapshot);
				}

				await tx.execute(sql`set transaction read only`);
				const { rows } = await tx.execute<{ id: string }>(sql.raw(query));
				const found = new Set(rows.map((row) => row.id));
				const ids = [...stored.keys()];
				const describeAll = (refused: Set<string>) =>
					ids.map((id) => [refused.has(id), JSON.stringify(stored.get(id))]);
				expect(describeAll(found)).toEqual(describeAll(expected));
				expect(expected.size).toBeGreaterThan(50);
				expect(expected.size).toBeLessThan(ids.length);
				tx.rollback();
			});
		} catch (error) {
			if (!(error instanceof TransactionRollbackError)) throw error;
		} finally {
			await client.$client.end();
		}
		// It stores many workflows one by one, which can take over 5 seconds on CI.
	}, 30_000);
});
