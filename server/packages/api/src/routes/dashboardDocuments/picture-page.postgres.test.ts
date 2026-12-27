import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	documentNeighborsSchema,
	documentPublicationSchema,
	documentResultsResponseSchema,
} from "@arcnem-vision/shared";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The upload code reads the bucket name when it is imported.
let router: Hono<HonoServerContext>;
beforeAll(async () => {
	process.env.S3_BUCKET ??= "test-bucket";
	process.env.BETTER_AUTH_BASE_URL ??= "https://api.test";
	({ dashboardDocumentsRouter: router } = await import(
		"../dashboardDocuments"
	));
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
		.values({ name: "Picture Org", slug: randomUUID() })
		.returning();
	await db
		.insert(schema.members)
		.values({ organizationId: organization.id, userId, role: "member" });
	const addProject = async () => {
		const [project] = await db
			.insert(schema.projects)
			.values({
				name: "Picture Project",
				slug: randomUUID(),
				organizationId: organization.id,
			})
			.returning();
		return project.id;
	};
	const projectId = await addProject();
	return {
		id: organization.id,
		projectId,
		addProject,
		addDocument: async (inProject = projectId) => {
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "test",
					objectKey: `pictures/${randomUUID()}.jpg`,
					contentType: "image/jpeg",
					eTag: randomUUID(),
					sizeBytes: 1,
					lastModifiedAt: new Date(),
					visibility: "org",
					organizationId: organization.id,
					projectId: inProject,
				})
				.returning();
			return document;
		},
	};
}

async function setUp(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Picture Test", email: `${randomUUID()}@example.test` })
		.returning();
	const active = await seedOrganization(db, user.id);
	const other = await seedOrganization(db, user.id);
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: active.id,
		})
		.returning();
	const app = new Hono<HonoServerContext>();
	app.use("*", async (c, next) => {
		c.set("session", session);
		c.set("user", user);
		c.set("dbClient", db);
		c.set("s3Client", {
			presign: (key: string) => `https://storage.test/${key}`,
		} as unknown as HonoServerContext["Variables"]["s3Client"]);
		await next();
	});
	app.route("/api", router);
	return {
		active,
		other,
		request: (path: string, init?: RequestInit) =>
			app.request(
				`/api/dashboard/documents${path && !path.startsWith("?") ? `/${path}` : path}`,
				init,
			),
	};
}

// OCR, then a decision on the text that it read.
async function addReceiptWorkflow(db: PGDB, organizationId: string) {
	const [graph] = await db
		.insert(schema.agentGraphs)
		.values({ name: "Receipts", entryNode: "read_text", organizationId })
		.returning();
	const [ocr] = await db
		.insert(schema.agentGraphNodes)
		.values({
			agentGraphId: graph.id,
			nodeKey: "read_text",
			nodeType: "tool",
			config: { output_mapping: { text: "ocr_text" } },
		})
		.returning();
	await db.insert(schema.agentGraphNodes).values({
		agentGraphId: graph.id,
		nodeKey: "decide",
		nodeType: "decision",
		inputKey: "ocr_text",
		outputKey: "decision",
		config: { questions: [{ name: "total_readable" }] },
	});
	const [tool] = await db
		.insert(schema.tools)
		.values({
			name: "create_document_ocr",
			description: "OCR",
			inputSchema: {},
			outputSchema: {},
		})
		.onConflictDoNothing()
		.returning();
	const toolId =
		tool?.id ??
		(
			await db
				.select()
				.from(schema.tools)
				.where(eq(schema.tools.name, "create_document_ocr"))
		)[0].id;
	await db
		.insert(schema.agentGraphNodeTools)
		.values({ agentGraphNodeId: ocr.id, toolId });
	return graph;
}

describePostgres("the page of one picture in PostgreSQL", () => {
	test("a result says why, what it was decided from and how long each step took", async () => {
		await withRollback(async (db) => {
			const { active, request } = await setUp(db);
			const document = await active.addDocument();
			const neighbor = await active.addDocument();
			const graph = await addReceiptWorkflow(db, active.id);
			const startedAt = new Date("2026-12-24T09:00:00.000Z");
			const run = async (documentId: string, minutes: number) => {
				const [created] = await db
					.insert(schema.agentGraphRuns)
					.values({
						agentGraphId: graph.id,
						status: "completed",
						initialState: { document_id: documentId },
						finalState: {
							ocr_text: "Total 12",
							decision: {
								total_readable: {
									type: "predicate",
									probability: 0.97,
									reason: "The total is in the frame.",
								},
							},
						},
						startedAt: new Date(startedAt.getTime() + minutes * 60_000),
						finishedAt: new Date(startedAt.getTime() + minutes * 60_000 + 5000),
					})
					.returning();
				return created.id;
			};
			const older = await run(document.id, 0);
			const newer = await run(document.id, 1);
			await run(neighbor.id, 2);
			await db.insert(schema.agentGraphRunSteps).values({
				runId: newer,
				nodeKey: "read_text",
				stepOrder: 1,
				startedAt,
				finishedAt: new Date(startedAt.getTime() + 2100),
			});

			const response = await request(`${document.id}/results`);
			expect(response.status).toBe(200);
			const { results } = documentResultsResponseSchema.parse(
				await response.json(),
			);
			expect(results.map((result) => result.runId)).toEqual([newer, older]);
			const capitals = await request(`${document.id.toUpperCase()}/results`);
			expect((await capitals.json()).results).toHaveLength(2);
			expect(results[0]).toMatchObject({
				workflowName: "Receipts",
				state: "done",
				question: "Total readable",
				answer: "Yes",
				confidence: 0.97,
				explanation: "The total is in the frame.",
				decidedFrom: ["text"],
				startedAt: "2026-12-24T09:01:00.000Z",
				steps: [
					{
						label: "Read text",
						startedAt: "2026-12-24T09:00:00.000Z",
						finishedAt: "2026-12-24T09:00:02.100Z",
					},
				],
			});
		});
	});

	test("a picture in the list has a name and the result of its newest run", async () => {
		await withRollback(async (db) => {
			const { active, other, request } = await setUp(db);
			const unread = await active.addDocument();
			const read = await active.addDocument();
			await db
				.update(schema.documents)
				.set({ objectKey: `pictures/${randomUUID()}/receipt-12.jpg` })
				.where(eq(schema.documents.id, read.id));
			const mine = await addReceiptWorkflow(db, active.id);
			const theirs = await addReceiptWorkflow(db, other.id);
			const addRun = (graphId: string, documentId: string, minute: number) =>
				db.insert(schema.agentGraphRuns).values({
					agentGraphId: graphId,
					status: "completed",
					initialState: { document_id: documentId },
					finalState: {
						decision: {
							total_readable: {
								type: "predicate",
								probability: minute === 1 ? 0.03 : 0.97,
							},
						},
					},
					startedAt: new Date(Date.UTC(2026, 11, 24, 9, minute)),
				});
			await addRun(mine.id, read.id, 1);
			await addRun(mine.id, read.id, 0);
			// Another organization can write any document into the state of its run.
			await addRun(theirs.id, read.id, 2);
			await addRun(theirs.id, unread.id, 2);

			const latestResult = {
				state: "done",
				answer: "No",
				question: "Total readable",
			};
			const list = await (await request("")).json();
			expect(list.documents).toMatchObject([
				{ id: read.id, name: "receipt-12.jpg", latestResult },
				{ id: unread.id, name: null, latestResult: null },
			]);
			const one = await (await request(read.id)).json();
			expect(one).toMatchObject({
				name: "receipt-12.jpg",
				latestResult,
			});
		});
	});

	test("the list of an organization that is not the active one is refused", async () => {
		await withRollback(async (db) => {
			const { active, other, request } = await setUp(db);
			const document = await active.addDocument();
			const list = await request(`?organizationId=${active.id}`);
			expect(list.status).toBe(200);
			expect((await list.json()).documents).toMatchObject([
				{ id: document.id },
			]);
			expect((await request(`?organizationId=${other.id}`)).status).toBe(409);
		});
	});

	test("the neighbors follow the order and the filters of the list", async () => {
		await withRollback(async (db) => {
			const { active, request } = await setUp(db);
			const otherProject = await active.addProject();
			const oldest = await active.addDocument();
			const elsewhere = await active.addDocument(otherProject);
			const middle = await active.addDocument();
			const newest = await active.addDocument();
			const neighbors = async (id: string, query = "") => {
				const response = await request(`${id}/neighbors${query}`);
				expect(response.status).toBe(200);
				return documentNeighborsSchema.parse(await response.json());
			};

			expect(await neighbors(middle.id)).toEqual({
				previousId: newest.id,
				nextId: elsewhere.id,
				position: 2,
				total: 4,
			});
			const inProject = `?projectId=${active.projectId}`;
			expect(await neighbors(middle.id, inProject)).toEqual({
				previousId: newest.id,
				nextId: oldest.id,
				position: 2,
				total: 3,
			});
			expect(await neighbors(oldest.id)).toMatchObject({
				nextId: null,
				position: 4,
			});
			expect(await neighbors(elsewhere.id, inProject)).toMatchObject({
				position: null,
			});
			expect((await request(`${middle.id}/neighbors?projectId=x`)).status).toBe(
				400,
			);
		});
	});

	test("a picture is published and taken back", async () => {
		await withRollback(async (db) => {
			const { active, other, request } = await setUp(db);
			const document = await active.addDocument();
			const put = (id: string, body: unknown) =>
				request(`${id}/publication`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
			const read = async (response: Response) => {
				expect(response.status).toBe(200);
				return documentPublicationSchema.parse(await response.json());
			};
			const visibility = async (id: string) =>
				(
					await db
						.select({ visibility: schema.documents.visibility })
						.from(schema.documents)
						.where(eq(schema.documents.id, id))
				)[0].visibility;
			const isPrivate = { isPublished: false, publicUrl: null };

			expect(await read(await request(`${document.id}/publication`))).toEqual(
				isPrivate,
			);
			const published = await read(
				await put(document.id, { isPublished: true }),
			);
			expect(published.isPublished).toBe(true);
			expect(published.publicUrl).toEndWith(
				`/api/public/documents/${document.id}`,
			);
			expect(await visibility(document.id)).toBe("public");
			expect(
				await read(await put(document.id, { isPublished: false })),
			).toEqual(isPrivate);
			expect(await visibility(document.id)).toBe("org");

			// To take back what was never published must not open it to the organization.
			await db
				.update(schema.documents)
				.set({ visibility: "private" })
				.where(eq(schema.documents.id, document.id));
			await read(await put(document.id, { isPublished: false }));
			expect(await visibility(document.id)).toBe("private");

			expect((await put(document.id, { isPublished: "yes" })).status).toBe(400);
			const foreign = await other.addDocument();
			expect((await put(foreign.id, { isPublished: true })).status).toBe(403);
			expect(await visibility(foreign.id)).toBe("org");
			for (const path of ["results", "neighbors", "publication"]) {
				expect((await request(`${foreign.id}/${path}`)).status).toBe(403);
				expect((await request(`${randomUUID()}/${path}`)).status).toBe(404);
				expect((await request(`x/${path}`)).status).toBe(400);
			}
		});
	});
});
