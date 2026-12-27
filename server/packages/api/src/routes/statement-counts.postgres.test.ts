import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import { MCP_SCOPES } from "@/lib/mcp-auth-plugin";
import { createVisionMcpServer } from "@/lib/mcp-server";
import { listFailingWorkflows } from "@/lib/run-results/failing-workflows";
import { listResults } from "@/lib/run-results/list-results";
import type { HonoServerContext } from "@/types/serverContext";

// Every statement is a trip to the database, so these tests count them.
// TEST_DATABASE_URL enables them against a migrated PostgreSQL database. Every
// test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The routes read these settings when they are imported.
let findOrganizationDocumentItem: typeof import("@/lib/dashboard-documents").findOrganizationDocumentItem;
let routers: Hono<HonoServerContext>[];
beforeAll(async () => {
	process.env.S3_BUCKET ??= "test-bucket";
	process.env.AUTH_ENABLE_SIGN_UP ??= "true";
	process.env.AUTH_ENABLE_ORGANIZATION_CREATION ??= "true";
	({ findOrganizationDocumentItem } = await import(
		"@/lib/dashboard-documents"
	));
	routers = [
		(await import("./dashboardState")).dashboardStateRouter,
		(await import("./dashboardDocuments")).dashboardDocumentsRouter,
		(await import("./dashboardProjects")).dashboardProjectsRouter,
		(await import("./dashboardWorkflows")).dashboardWorkflowsRouter,
	];
});

const s3Client = {
	presign: (key: string) => `https://storage.test/${key}`,
} as unknown as HonoServerContext["Variables"]["s3Client"];

type Count = <Result>(
	run: () => Promise<Result>,
) => Promise<{ result: Result; statements: number }>;

async function withRollback(fn: (db: PGDB, count: Count) => Promise<void>) {
	let sent = 0;
	const db = drizzle({
		connection: { connectionString: databaseURL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	// Below Drizzle, so that BEGIN, SET and COMMIT count too.
	db.$client.on("connect", (client) => {
		const query = client.query.bind(client) as (...args: unknown[]) => unknown;
		client.query = ((...args: unknown[]) => {
			sent += 1;
			return query(...args);
		}) as typeof client.query;
	});
	const count: Count = async (run) => {
		const before = sent;
		const result = await run();
		return { result, statements: sent - before };
	};
	try {
		await db.transaction(async (tx) => {
			await fn(tx as unknown as PGDB, count);
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await db.$client.end();
	}
}

async function seedOrganization(db: PGDB) {
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Counted Org", slug: randomUUID() })
		.returning();
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Counted Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [workflow] = await db
		.insert(schema.agentGraphs)
		.values({
			name: "Counted Workflow",
			entryNode: "start",
			organizationId: organization.id,
		})
		.returning();
	const addDocument = async () => {
		const [document] = await db
			.insert(schema.documents)
			.values({
				bucket: "test",
				objectKey: `counted/${randomUUID()}.png`,
				contentType: "image/png",
				eTag: randomUUID(),
				sizeBytes: 1,
				lastModifiedAt: new Date(),
				visibility: "org",
				organizationId: organization.id,
				projectId: project.id,
			})
			.returning();
		return document;
	};
	return { organization, project, workflow, addDocument };
}

async function seed(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Counted", email: `${randomUUID()}@example.test` })
		.returning();
	const own = await seedOrganization(db);
	await db.insert(schema.members).values({
		organizationId: own.organization.id,
		userId: user.id,
		role: "owner",
	});
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: own.organization.id,
		})
		.returning();

	const newApp = (signedIn: boolean) => {
		const app = new Hono<HonoServerContext>();
		app.use("*", async (c, next) => {
			c.set("session", signedIn ? session : null);
			c.set("user", signedIn ? user : null);
			c.set("dbClient", db);
			c.set("s3Client", s3Client);
			await next();
		});
		for (const router of routers) app.route("/api", router);
		return app;
	};
	const app = newApp(true);
	return {
		...own,
		user,
		signedOut: newApp(false),
		get: async (path: string) => app.request(`/api/dashboard${path}`),
		post: async (path: string, body: object) =>
			app.request(`/api/dashboard${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
	};
}

describePostgres("statements in PostgreSQL", () => {
	test("a read of run results is one", () =>
		withRollback(async (db, count) => {
			const { organization } = await seed(db);
			for (const list of ["needs_person", "read"] as const) {
				const { statements } = await count(() =>
					listResults(db, s3Client, {
						organizationId: organization.id,
						list,
						limit: 10,
					}),
				);
				expect(statements).toBe(1);
			}
			const failing = await count(() =>
				listFailingWorkflows(db, organization.id),
			);
			expect(failing.statements).toBe(2);
		}));

	test("the dashboard state is at most 7, and none without a session", () =>
		withRollback(async (db, count) => {
			const { organization, project, workflow, user, get, signedOut } =
				await seed(db);
			const newKey = async (kind: string) => {
				const [key] = await db
					.insert(schema.apikeys)
					.values({
						key: randomUUID(),
						userId: user.id,
						organizationId: organization.id,
						projectId: project.id,
						agentGraphId: kind === "workflow" ? workflow.id : null,
						kind,
					})
					.returning();
				return key.id;
			};
			const workflowKey = await newKey("workflow");
			const serviceKey = await newKey("service");

			const { result, statements } = await count(() => get("/state"));
			expect(statements).toBeLessThanOrEqual(7);
			expect(await result.json()).toMatchObject({
				organization: {
					id: organization.id,
					name: organization.name,
					slug: organization.slug,
				},
				projects: [
					{ id: project.id, workflowApiKeyCount: 1, serviceApiKeyCount: 1 },
				],
				workflowApiKeys: [
					{
						id: workflowKey,
						kind: "workflow",
						agentGraphId: workflow.id,
						workflowName: workflow.name,
					},
				],
				serviceApiKeys: [{ id: serviceKey, kind: "service" }],
				workflows: [{ id: workflow.id, attachedWorkflowKeyCount: 1 }],
			});

			// The keys of an archived project go with it, unless they are asked for.
			await db
				.update(schema.projects)
				.set({ archivedAt: new Date() })
				.where(eq(schema.projects.id, project.id));
			expect(await (await get("/state")).json()).toMatchObject({
				projects: [],
				workflowApiKeys: [],
				serviceApiKeys: [],
			});
			expect(
				await (await get("/state?includeArchived=true")).json(),
			).toMatchObject({
				workflowApiKeys: [{ id: workflowKey }],
				serviceApiKeys: [{ id: serviceKey }],
			});

			const refused = await count(async () =>
				signedOut.request("/api/dashboard/state"),
			);
			expect(refused.statements).toBe(0);
			expect(await refused.result.json()).toMatchObject({
				auth: { state: "missing" },
				organization: null,
				modelCatalog: [],
				toolCatalog: [],
			});
		}));

	test("a picture and its publication are read once, after 1 for the member", () =>
		withRollback(async (db, count) => {
			const { get, addDocument } = await seed(db);
			const document = await addDocument();
			// The third one reads the latest result of the picture.
			const page = await count(() => get(`/documents/${document.id}`));
			expect(page.statements).toBe(3);
			expect(await page.result.json()).toMatchObject({
				id: document.id,
				latestResult: null,
			});
			const publication = await count(() =>
				get(`/documents/${document.id}/publication`),
			);
			expect(publication.statements).toBe(2);
			expect(await publication.result.json()).toEqual({
				isPublished: false,
				publicUrl: null,
			});
		}));

	test("an uploaded picture is read in one, in its organization only", () =>
		withRollback(async (db, count) => {
			const { organization, addDocument } = await seed(db);
			const other = await seedOrganization(db);
			const { id: documentId } = await addDocument();
			const read = (organizationId: string) =>
				count(() =>
					findOrganizationDocumentItem(db, s3Client, {
						documentId,
						organizationId,
					}),
				);
			expect(await read(organization.id)).toMatchObject({
				result: { id: documentId },
				statements: 1,
			});
			expect((await read(other.organization.id)).result).toBeNull();
		}));

	test("a picture that cannot be shown is refused as before", () =>
		withRollback(async (db) => {
			const { get, addDocument } = await seed(db);
			const theirs = await (await seedOrganization(db)).addDocument();
			const [source, part] = [await addDocument(), await addDocument()];
			const [model] = await db
				.insert(schema.models)
				.values({ provider: "test", name: randomUUID() })
				.returning();
			await db.insert(schema.documentSegmentations).values({
				sourceDocumentId: source.id,
				segmentedDocumentId: part.id,
				modelId: model.id,
				input: {},
				result: {},
			});
			const statusOf = async (path: string) => (await get(path)).status;

			expect(await statusOf(`/documents/${source.id}`)).toBe(200);
			for (const path of ["", "/publication"]) {
				expect(await statusOf(`/documents/${theirs.id}${path}`)).toBe(403);
				expect(await statusOf(`/documents/${randomUUID()}${path}`)).toBe(404);
			}
			// A part of a picture has no page of its own.
			expect(await statusOf(`/documents/${part.id}`)).toBe(404);
			expect(await statusOf(`/documents/${part.id}/publication`)).toBe(200);
		}));

	test("a project and a workflow are archived in one, after 1 for the member", () =>
		withRollback(async (db, count) => {
			const { project, workflow, post } = await seed(db);
			const other = await seedOrganization(db);
			const targets = [
				{
					path: "/projects/archive",
					field: "projectId",
					id: project.id,
					otherId: other.project.id,
				},
				{
					path: "/workflows/archive",
					field: "workflowId",
					id: workflow.id,
					otherId: other.workflow.id,
				},
			];
			for (const { path, field, id, otherId } of targets) {
				const archive = async (target: string, archived: boolean) =>
					post(path, { [field]: target, archived });
				const first = await count(() => archive(id, true));
				expect(first.statements).toBe(2);
				const { archivedAt } = (await first.result.json()) as {
					archivedAt: string;
				};
				expect(Math.abs(Date.now() - Date.parse(archivedAt))).toBeLessThan(
					60_000,
				);

				// The first time stays.
				await Bun.sleep(5);
				expect(await (await archive(id, true)).json()).toMatchObject({
					id,
					archivedAt,
				});
				expect(await (await archive(id, false)).json()).toMatchObject({
					id,
					archivedAt: null,
				});
				expect((await archive(otherId, true)).status).toBe(404);
			}
			const untouched = await db.query.projects.findFirst({
				where: eq(schema.projects.id, other.project.id),
			});
			expect(untouched?.archivedAt).toBeNull();
		}));

	test("an execution with its steps is 3, with the project", () =>
		withRollback(async (db, count) => {
			const { project, workflow, user } = await seed(db);
			const [run] = await db
				.insert(schema.agentGraphRuns)
				.values({
					agentGraphId: workflow.id,
					projectId: project.id,
					status: "completed",
					finalState: { answer: "yes" },
				})
				.returning();
			await db.insert(schema.agentGraphRunSteps).values({
				runId: run.id,
				nodeKey: "start",
				stepOrder: 1,
				stateDelta: {},
				startedAt: new Date(),
			});

			const server = createVisionMcpServer(
				{ db, s3: s3Client } as Parameters<typeof createVisionMcpServer>[0],
				{ userId: user.id, scopes: [...MCP_SCOPES] } as Parameters<
					typeof createVisionMcpServer
				>[1],
			);
			const client = new Client({ name: "test", version: "1.0.0" });
			const [clientTransport, serverTransport] =
				InMemoryTransport.createLinkedPair();
			await Promise.all([
				server.connect(serverTransport),
				client.connect(clientTransport),
			]);
			const read = (executionId: string) =>
				client.callTool({
					name: "get_execution",
					arguments: {
						projectId: project.id,
						executionId,
						includeSteps: true,
					},
				});
			try {
				const { result, statements } = await count(() => read(run.id));
				expect(statements).toBe(3);
				expect(result.structuredContent).toMatchObject({
					executionId: run.id,
					finalState: { answer: "yes" },
					steps: [{ nodeKey: "start" }],
					nextStepCursor: null,
				});
				expect((await read(randomUUID())).isError).toBe(true);
			} finally {
				await client.close();
				await server.close();
			}
		}));
});
