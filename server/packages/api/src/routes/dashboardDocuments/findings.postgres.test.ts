import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type DocumentFindings,
	documentFindingsResponseSchema,
} from "@arcnem-vision/shared";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";
import recorded from "../../../../../../models/mcp/inference/testdata/findings.json";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The upload code reads the bucket name when it is imported.
let dashboardDocumentsRouter: Hono<HonoServerContext>;
beforeAll(async () => {
	process.env.S3_BUCKET ??= "test-bucket";
	({ dashboardDocumentsRouter } = await import("../dashboardDocuments"));
});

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

async function seedOrganization(db: PGDB, userId: string) {
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Findings Org", slug: randomUUID() })
		.returning();
	await db
		.insert(schema.members)
		.values({ organizationId: organization.id, userId, role: "member" });
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Findings Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [document] = await db
		.insert(schema.documents)
		.values({
			bucket: "test",
			objectKey: `findings/${randomUUID()}.jpg`,
			contentType: "image/jpeg",
			eTag: randomUUID(),
			sizeBytes: 1,
			lastModifiedAt: new Date(),
			visibility: "org",
			organizationId: organization.id,
			projectId: project.id,
		})
		.returning();
	const [graph] = await db
		.insert(schema.agentGraphs)
		.values({
			name: "Findings Workflow",
			entryNode: "node",
			organizationId: organization.id,
		})
		.returning();
	const run = async (initialState: object) => {
		const [created] = await db
			.insert(schema.agentGraphRuns)
			.values({
				agentGraphId: graph.id,
				projectId: project.id,
				status: "completed",
				initialState,
			})
			.returning();
		return created.id;
	};
	return { document, run };
}

async function setUp(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Findings Test", email: `${randomUUID()}@example.test` })
		.returning();
	const active = await seedOrganization(db, user.id);
	const other = await seedOrganization(db, user.id);
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: active.document.organizationId,
		})
		.returning();
	const [model] = await db
		.insert(schema.models)
		.values({ provider: "TEST", name: randomUUID(), type: "ocr" })
		.returning();

	const app = new Hono<HonoServerContext>();
	app.use("*", async (c, next) => {
		c.set("session", session);
		c.set("user", user);
		c.set("dbClient", db);
		await next();
	});
	app.route("/api", dashboardDocumentsRouter);
	const request = (documentId: string, query = "") =>
		app.request(`/api/dashboard/documents/${documentId}/findings${query}`);
	return {
		active,
		other,
		model,
		request,
		list: async (documentId: string, query = "") => {
			const response = await request(documentId, query);
			expect(response.status).toBe(200);
			return documentFindingsResponseSchema.parse(await response.json())
				.results;
		},
	};
}

const bySource = (results: DocumentFindings[]) =>
	Object.fromEntries(results.map((result) => [result.source, result]));

describePostgres("findings of a document in PostgreSQL", () => {
	test("a segmentation and an OCR run give one shape", async () => {
		await withRollback(async (db) => {
			const { active, model, list } = await setUp(db);
			const documentId = active.document.id;
			const segmentationRun = await active.run({ document_id: documentId });
			const ocrRun = await active.run({ document_id: documentId });
			await db.insert(schema.documentSegmentations).values({
				sourceDocumentId: documentId,
				modelId: model.id,
				result: {},
				findings: recorded.sam3,
				agentGraphRunId: segmentationRun,
			});
			await db.insert(schema.documentOCRResults).values({
				documentId,
				modelId: model.id,
				text: "raw",
				result: {},
				findings: recorded.dots,
				agentGraphRunId: ocrRun,
			});

			const results = await list(documentId);
			expect(results).toHaveLength(2);
			const { segmentation, ocr } = bySource(results);
			expect(segmentation).toMatchObject({
				runId: segmentationRun,
				modelLabel: `TEST/${model.name}`,
				findings: recorded.sam3,
			});
			expect(ocr).toMatchObject({ runId: ocrRun, findings: recorded.dots });

			for (const [source, runId] of [
				["segmentation", segmentationRun],
				["ocr", ocrRun],
			]) {
				const ofRun = await list(documentId, `?runId=${runId}`);
				expect(ofRun.map((result) => result.source as string)).toEqual([
					source,
				]);
			}
		});
	});

	test("an ID in capitals gives the same findings", async () => {
		await withRollback(async (db) => {
			const { active, model, list } = await setUp(db);
			const documentId = active.document.id;
			const runId = await active.run({ document_id: documentId });
			await db.insert(schema.documentOCRResults).values({
				documentId,
				modelId: model.id,
				text: "raw",
				result: {},
				findings: recorded.dots,
				agentGraphRunId: runId,
			});
			const results = await list(
				documentId.toUpperCase(),
				`?runId=${runId.toUpperCase()}`,
			);
			expect(results.map((result) => result.runId)).toEqual([runId]);
		});
	});

	test("an old result opens without places", async () => {
		await withRollback(async (db) => {
			const { active, model, list } = await setUp(db);
			await db.insert(schema.documentSegmentations).values({
				sourceDocumentId: active.document.id,
				modelId: model.id,
				result: "https://files.example.com/out.png",
			});
			expect(await list(active.document.id)).toMatchObject([
				{ source: "segmentation", runId: null, findings: null },
			]);
		});
	});

	test("only the organization's own documents", async () => {
		await withRollback(async (db) => {
			const { active, other, request } = await setUp(db);
			expect((await request(other.document.id)).status).toBe(403);
			expect((await request(randomUUID())).status).toBe(404);
			expect((await request("x")).status).toBe(400);
			expect((await request(active.document.id, "?runId=x")).status).toBe(400);
		});
	});

	test("the runs of a document come from their index", async () => {
		await withRollback(async (db) => {
			await db.execute(sql`SET LOCAL enable_seqscan = off`);
			const plan = await db.execute(sql`
				EXPLAIN SELECT id FROM agent_graph_runs run
				WHERE coalesce(
					run.initial_state #>> '{scope,documentIds,0}',
					run.initial_state ->> 'document_id'
				) = ${randomUUID()}
			`);
			expect(JSON.stringify(plan.rows)).toContain(
				"agent_graph_runs_document_id_idx",
			);
		});
	});
});
