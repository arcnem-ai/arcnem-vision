import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import { ensureCatalog } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import { insertWorkflowTemplate } from "@arcnem-vision/db/workflow-graph";
import type { WorkflowNodeConfig } from "@arcnem-vision/shared";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";
import { dashboardWorkflowTemplatesRouter } from "./templates";
import { dashboardWorkflowRecordsRouter } from "./workflows";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

async function withOrganization(
	fn: (context: {
		db: PGDB;
		organizationId: string;
		modelId: string;
		decisionModelId: string;
		toolId: string;
		post: (path: string, body: object) => Promise<Response>;
	}) => Promise<void>,
) {
	const client = drizzle({
		connection: { connectionString: databaseURL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	try {
		await client.transaction(async (tx) => {
			const db = tx as unknown as PGDB;
			const catalog = await ensureCatalog(db);
			const [user] = await db
				.insert(schema.users)
				.values({ name: "Member", email: `${randomUUID()}@example.test` })
				.returning();
			const [organization] = await db
				.insert(schema.organizations)
				.values({ name: "Test", slug: randomUUID() })
				.returning();
			if (!user || !organization) throw new Error("expected a member");
			await db.insert(schema.members).values({
				userId: user.id,
				organizationId: organization.id,
				role: "owner",
			});
			const app = new Hono<HonoServerContext>();
			app.use("*", async (c, next) => {
				c.set("user", user as never);
				c.set("session", {
					id: "session",
					userId: user.id,
					activeOrganizationId: organization.id,
				} as never);
				c.set("dbClient", db);
				await next();
			});
			app.route("/api", dashboardWorkflowRecordsRouter);
			app.route("/api", dashboardWorkflowTemplatesRouter);
			await fn({
				db,
				organizationId: organization.id,
				modelId: catalog.models.gpt41Mini,
				decisionModelId: catalog.models.gpt6LunaDecisions,
				toolId: catalog.tools.createDocOCR,
				post: async (path, body) =>
					app.request(`/api/dashboard${path}`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					}),
			});
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await client.$client.end();
	}
}

const graph = (modelId: string, config: WorkflowNodeConfig = {}) => ({
	name: "Review",
	description: "",
	entryNode: "review",
	nodes: [
		{
			nodeKey: "review",
			nodeType: "worker",
			x: 0,
			y: 0,
			inputKey: null,
			outputKey: null,
			modelId,
			toolIds: [],
			config,
		},
	],
	edges: [{ fromNode: "review", toNode: "END" }],
});

const unsupportedSchema = {
	output_schema: {
		type: "object",
		properties: { label: { type: "string", maxLength: 10 } },
	},
};

describePostgres("template routes check what the agents check", () => {
	test("a workflow cannot start from a template the agents refuse", async () => {
		await withOrganization(async (context) => {
			const { db, organizationId, modelId, decisionModelId, post } = context;
			for (const [snapshot, message] of [
				[graph(decisionModelId), /must select a compatible worker model/],
				[graph(modelId, { reasoning_effort: "extreme" }), /Invalid option/],
				[graph(modelId, unsupportedSchema), /unsupported keyword "maxLength"/],
				[
					{ ...graph(modelId), stateSchema: { result: "sum" } },
					/Invalid option/,
				],
			] as const) {
				const template = await insertWorkflowTemplate(db as never, {
					organizationId,
					visibility: "organization",
					snapshot: { stateSchema: null, ...snapshot },
				});
				const response = await post("/workflows/from-template", {
					templateId: template.id,
				});
				expect(response.status).toBe(400);
				expect((await response.json()).message).toMatch(message);
			}
			expect(
				await db.$count(
					schema.agentGraphs,
					eq(schema.agentGraphs.organizationId, organizationId),
				),
			).toBe(0);
		});
	});

	test("a template is saved only when the agents accept it", async () => {
		await withOrganization(async (context) => {
			const { db, organizationId, modelId, decisionModelId, post } = context;
			const template = await insertWorkflowTemplate(db as never, {
				organizationId,
				visibility: "organization",
				snapshot: { ...graph(modelId), stateSchema: null },
			});
			const update = (definition: object) =>
				post("/workflow-templates/update", {
					...definition,
					templateId: template.id,
					visibility: "organization",
				});
			for (const [definition, message] of [
				[graph(decisionModelId), /must select a compatible worker model/],
				[graph(modelId, unsupportedSchema), /unsupported keyword "maxLength"/],
			] as const) {
				const response = await update(definition);
				expect(response.status).toBe(400);
				expect((await response.json()).message).toMatch(message);
			}
			expect((await update(graph(modelId))).status).toBe(200);
			const started = await post("/workflows/from-template", {
				templateId: template.id,
			});
			expect(started.status).toBe(200);

			// A workflow that was stored before the rule existed.
			const { id: workflowId } = await started.json();
			await db
				.update(schema.agentGraphNodes)
				.set({ config: unsupportedSchema })
				.where(eq(schema.agentGraphNodes.agentGraphId, workflowId));
			const response = await post("/workflow-templates/from-workflow", {
				workflowId,
				name: "Copy",
				description: "",
				visibility: "organization",
			});
			expect(response.status).toBe(400);
			expect((await response.json()).message).toMatch(/"maxLength"/);
		});
	});

	test("a worker keeps its tools through a template, and an unknown tool is refused", async () => {
		await withOrganization(async (context) => {
			const { db, organizationId, modelId, toolId, post } = context;
			const withTool = (id: string) => {
				const base = graph(modelId);
				return {
					...base,
					nodes: base.nodes.map((node) => ({ ...node, toolIds: [id] })),
				};
			};
			const template = await insertWorkflowTemplate(db as never, {
				organizationId,
				visibility: "organization",
				snapshot: { ...graph(modelId), stateSchema: null },
			});
			const update = (id: string) =>
				post("/workflow-templates/update", {
					...withTool(id),
					templateId: template.id,
					visibility: "organization",
				});
			const refused = await update(randomUUID());
			expect(refused.status).toBe(400);
			expect((await refused.json()).message).toMatch(/unknown tool/);
			expect((await update(toolId)).status).toBe(200);

			const started = await post("/workflows/from-template", {
				templateId: template.id,
			});
			expect(started.status).toBe(200);
			const { id: workflowId } = await started.json();
			const node = await db.query.agentGraphNodes.findFirst({
				where: (row, { eq }) => eq(row.agentGraphId, workflowId),
				with: { agentGraphNodeTools: { columns: { toolId: true } } },
			});
			expect(node?.agentGraphNodeTools).toEqual([{ toolId }]);
			const copied = await post("/workflow-templates/from-workflow", {
				workflowId,
				name: "Copy",
				description: "",
				visibility: "organization",
			});
			expect(copied.status).toBe(200);
		});
	});
});
