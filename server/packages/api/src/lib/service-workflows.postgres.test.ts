import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Inngest } from "inngest";
import { MAX_WORKFLOW_EVENT_BYTES } from "@/constants/requests";
import * as dashboardRealtime from "@/lib/dashboard-realtime";
import { executeServiceWorkflow } from "./service-workflows";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

async function withRollback(fn: (db: PGDB) => Promise<void>) {
	const db = drizzle({
		connection: { connectionString: databaseURL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	try {
		await db.transaction(async (tx) => {
			await fn(tx as unknown as PGDB);
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await db.$client.end();
	}
}

async function seedWorkflow(db: PGDB) {
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Execute Org", slug: randomUUID() })
		.returning();
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Execute Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [workflow] = await db
		.insert(schema.agentGraphs)
		.values({
			name: "Execute Workflow",
			entryNode: "start",
			organizationId: organization.id,
		})
		.returning();
	const [document] = await db
		.insert(schema.documents)
		.values({
			bucket: "test",
			objectKey: `execute/${randomUUID()}.png`,
			contentType: "image/png",
			eTag: randomUUID(),
			sizeBytes: 1,
			lastModifiedAt: new Date(),
			visibility: "org",
			organizationId: organization.id,
			projectId: project.id,
		})
		.returning();
	return { organization, project, workflow, document };
}

describePostgres("executeServiceWorkflow", () => {
	test("rejects input too large for an Inngest event before creating a run", async () => {
		await withRollback(async (db) => {
			const seeded = await seedWorkflow(db);
			const sent: unknown[] = [];
			const inngest = {
				send: async (event: unknown) => {
					sent.push(event);
				},
			} as unknown as Inngest;
			const scope = {
				organizationId: seeded.organization.id,
				projectId: seeded.project.id,
				idempotencyActor: "test",
			};
			const request = (note: string) => ({
				workflowId: seeded.workflow.id,
				documentIds: [seeded.document.id],
				initialState: { note },
			});

			const object = "https://storage.example.com/bucket/a.png";
			const tooLarge = await executeServiceWorkflow(
				db,
				inngest,
				scope,
				request("x".repeat(MAX_WORKFLOW_EVENT_BYTES)),
			);

			expect(tooLarge.status).toBe(413);
			expect(tooLarge.body).toMatchObject({
				maxBytes: MAX_WORKFLOW_EVENT_BYTES,
			});
			expect(sent).toHaveLength(0);
			expect(
				await db
					.select()
					.from(schema.agentGraphRuns)
					.where(eq(schema.agentGraphRuns.projectId, seeded.project.id)),
			).toHaveLength(0);

			const accepted = await executeServiceWorkflow(
				db,
				inngest,
				scope,
				request(`${object}?X-Amz-Signature=secret`),
			);
			expect(accepted.status).toBe(202);
			// The run needs the caller's link, but its stored copy must not open.
			expect(JSON.stringify(sent)).toContain("X-Amz-Signature=secret");
			const [stored] = await db
				.select({ initialState: schema.agentGraphRuns.initialState })
				.from(schema.agentGraphRuns)
				.where(eq(schema.agentGraphRuns.projectId, seeded.project.id));
			expect(stored?.initialState).toMatchObject({ note: object });
			expect(sent).toHaveLength(1);
		});
	});

	test("stores a new execution as queued, accepts it as running, and replays a queued run", async () => {
		await withRollback(async (db) => {
			const seeded = await seedWorkflow(db);
			const sent: Array<{ id?: string; data?: Record<string, unknown> }> = [];
			const inngest = {
				send: async (event: {
					id?: string;
					data?: Record<string, unknown>;
				}) => {
					sent.push(event);
				},
			} as unknown as Inngest;
			const scope = {
				organizationId: seeded.organization.id,
				projectId: seeded.project.id,
				idempotencyActor: "test",
			};
			const request = {
				workflowId: seeded.workflow.id,
				documentIds: [seeded.document.id],
				idempotencyKey: randomUUID(),
			};

			const publish = spyOn(
				dashboardRealtime,
				"publishDashboardRealtimeEvent",
			).mockResolvedValue(undefined);
			const accepted = await executeServiceWorkflow(
				db,
				inngest,
				scope,
				request,
			);
			const events = publish.mock.calls.map(([event]) => event);
			publish.mockRestore();
			expect(events).toMatchObject([
				{
					reason: "run-created",
					workflowId: seeded.workflow.id,
					documentId: seeded.document.id,
				},
			]);
			expect(accepted.status).toBe(202);
			expect(accepted.body).toMatchObject({ status: "running" });
			const executionId = (accepted.body as { executionId: string })
				.executionId;
			const [stored] = await db
				.select({
					status: schema.agentGraphRuns.status,
					response: schema.agentGraphRuns.idempotencyResponse,
				})
				.from(schema.agentGraphRuns)
				.where(eq(schema.agentGraphRuns.id, executionId));
			expect(stored?.status).toBe("queued");
			expect(stored?.response).toMatchObject({ status: "running" });
			expect(sent).toHaveLength(1);
			expect(sent[0]?.data).toMatchObject({
				organization_id: seeded.organization.id,
			});

			// The run is still queued, so an idempotent replay sends the event again
			// under its stable event ID.
			const replay = await executeServiceWorkflow(db, inngest, scope, request);
			expect(replay).toEqual(accepted);
			expect(sent).toHaveLength(2);
			expect(sent[1]?.id).toBe(sent[0]?.id);

			await db
				.update(schema.agentGraphRuns)
				.set({ status: "completed" })
				.where(eq(schema.agentGraphRuns.id, executionId));
			const finished = await executeServiceWorkflow(
				db,
				inngest,
				scope,
				request,
			);
			expect(finished).toEqual(accepted);
			expect(sent).toHaveLength(2);
		});
	});
});
