import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Inngest } from "inngest";
import { executeServiceWorkflow } from "./service-workflows";
import { createWorkflow, getWorkflow } from "./workflow-operations";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// The test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// What a run of the saved workflow stores for the agents. The agents load and
// run this same file in models/agents/jobs/worker_tools_postgres_test.go, so
// change it only together with what is saved here.
const SNAPSHOT_FILE = resolve(
	import.meta.dir,
	"worker-with-tool.snapshot.json",
);
// The IDs of the rows that the test in Go creates.
const GO_ORGANIZATION_ID = "019f1111-1111-7111-8111-111111111111";
const GO_WORKFLOW_ID = "019f3333-3333-7333-8333-333333333333";

async function withWorkerCatalog(
	fn: (context: {
		db: PGDB;
		access: { userId: string; organizationId: string };
		modelId: string;
		toollessModelId: string;
		toolId: string;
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
			const [model, toolless] = await db
				.insert(schema.models)
				.values([
					{ provider: "OPENAI", name: "worker-tools-test", type: "chat" },
					{
						provider: "OPENROUTER",
						name: "vendor/worker-tools-test",
						type: "chat",
						config: {
							openrouter: {
								input_modalities: ["text"],
								hosts: [
									{
										name: "Host",
										supports: ["reasoning"],
										safety_retention: false,
									},
								],
							},
						},
					},
				])
				.returning();
			await db
				.delete(schema.tools)
				.where(eq(schema.tools.name, "create_document_ocr"));
			const [tool] = await db
				.insert(schema.tools)
				.values({
					name: "create_document_ocr",
					description: "Read the text of a document.",
					inputSchema: {
						type: "object",
						properties: {
							document_id: { type: "string" },
							temp_url: { type: "string" },
						},
						required: ["document_id", "temp_url"],
					},
					outputSchema: {
						type: "object",
						properties: { text: { type: "string" } },
					},
				})
				.returning();
			if (!model || !toolless || !tool) throw new Error("expected a catalog");
			await fn({
				db,
				access: { userId: user.id, organizationId: organization.id },
				modelId: model.id,
				toollessModelId: toolless.id,
				toolId: tool.id,
			});
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await client.$client.end();
	}
}

const definition = (modelId: string, toolId: string) => ({
	name: "Reader",
	description: "",
	entryNode: "read",
	nodes: [
		{
			nodeKey: "read",
			nodeType: "worker",
			x: 0,
			y: 0,
			inputKey: "document_id",
			outputKey: "answer",
			modelId,
			toolIds: [toolId],
			config: { system_message: "Read the document.", max_iterations: 4 },
		},
	],
	edges: [{ fromNode: "read", toNode: "END" }],
});

describePostgres("a worker with tools", () => {
	test("is saved, and a run gives the agents its tool", async () => {
		await withWorkerCatalog(async ({ db, access, modelId, toolId }) => {
			const workflow = await createWorkflow(
				db,
				access,
				definition(modelId, toolId),
			);
			const saved = await getWorkflow(db, access.organizationId, workflow.id);
			expect(saved.definition.nodes[0]?.toolIds).toEqual([toolId]);

			const [project] = await db
				.insert(schema.projects)
				.values({
					name: "Project",
					slug: randomUUID(),
					organizationId: access.organizationId,
				})
				.returning();
			if (!project) throw new Error("expected a project");
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "bucket",
					objectKey: `${randomUUID()}.png`,
					contentType: "image/png",
					eTag: randomUUID(),
					sizeBytes: 1,
					lastModifiedAt: new Date(),
					visibility: "org",
					organizationId: access.organizationId,
					projectId: project.id,
				})
				.returning();
			if (!document) throw new Error("expected a document");
			const accepted = await executeServiceWorkflow(
				db,
				{ send: async () => {} } as unknown as Inngest,
				{
					organizationId: access.organizationId,
					projectId: project.id,
					idempotencyActor: "test",
				},
				{ workflowId: workflow.id, documentIds: [document.id] },
			);
			expect(accepted.status).toBe(202);
			const [run] = await db
				.select({ snapshot: schema.agentGraphRuns.graphSnapshot })
				.from(schema.agentGraphRuns)
				.where(eq(schema.agentGraphRuns.projectId, project.id));

			// Every other ID is numbered in the order in which it appears.
			const ids = new Map([
				[access.organizationId, GO_ORGANIZATION_ID],
				[workflow.id, GO_WORKFLOW_ID],
			]);
			const stored = await Bun.file(SNAPSHOT_FILE).json();
			const order = (snapshot: unknown) =>
				JSON.stringify(sortKeys(snapshot)).replace(
					/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
					(id) => {
						const known = ids.get(id);
						if (known) return known;
						const next = `019f0000-0000-7000-8000-${String(ids.size - 1).padStart(12, "0")}`;
						ids.set(id, next);
						return next;
					},
				);
			expect(JSON.parse(order(run?.snapshot))).toEqual(stored);
		});
	});

	test("is refused with an unknown tool or a model that cannot call tools", async () => {
		await withWorkerCatalog(async (context) => {
			const { db, access, modelId, toollessModelId, toolId } = context;
			await expect(
				createWorkflow(db, access, definition(modelId, randomUUID())),
			).rejects.toMatchObject({
				status: 400,
				message: 'Node "read" references an unknown tool.',
			});
			await expect(
				createWorkflow(db, access, definition(toollessModelId, toolId)),
			).rejects.toMatchObject({
				status: 400,
				message: expect.stringContaining("cannot call tools"),
			});
			// The same model is fine for a worker without tools.
			const plain = definition(toollessModelId, toolId);
			await expect(
				createWorkflow(db, access, {
					...plain,
					nodes: plain.nodes.map((node) => ({ ...node, toolIds: [] })),
				}),
			).resolves.toMatchObject({ id: expect.any(String) });
		});
	});
});

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, item]) => [key, sortKeys(item)]),
	);
}
