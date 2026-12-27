import {
	afterAll,
	beforeAll,
	describe,
	expect,
	mock,
	spyOn,
	test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	generatePlainAPIKey,
	hashAPIKey,
	type ServiceDocumentItem,
} from "@arcnem-vision/shared";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import type { RedisClient } from "bun";
import { inArray, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import { MCP_SCOPES } from "@/lib/mcp-auth-plugin";
import { createVisionMcpServer } from "@/lib/mcp-server";
import type { HonoServerContext } from "@/types/serverContext";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The routes read these settings when they are imported.
let routers: Hono<HonoServerContext>[];
let restoreRedis: () => void;
beforeAll(async () => {
	// A used API key is announced to the dashboard, which these tests ignore.
	const redis = spyOn(
		await import("@/clients/redis"),
		"getRedisClient",
	).mockReturnValue({ publish: async () => 0 } as unknown as RedisClient);
	restoreRedis = () => redis.mockRestore();
	process.env.S3_BUCKET ??= "test-bucket";
	process.env.AUTH_ENABLE_SIGN_UP ??= "true";
	process.env.AUTH_ENABLE_ORGANIZATION_CREATION ??= "true";
	routers = [
		(await import("./documents")).documentsRouter,
		(await import("./service")).serviceRouter,
		(await import("./serviceWebhooks")).serviceWebhooksRouter,
		(await import("./dashboardDocuments")).dashboardDocumentsRouter,
		(await import("./dashboardRuns")).dashboardRunsRouter,
		(await import("./dashboardProjects")).dashboardProjectsRouter,
		(await import("./dashboardOrganizations")).dashboardOrganizationsRouter,
		(await import("./dashboardWebhooks")).dashboardWebhooksRouter,
		(await import("./dashboardWorkflows")).dashboardWorkflowsRouter,
		(await import("./dashboardChat")).dashboardChatRouter,
	];
});
afterAll(() => restoreRedis?.());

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

async function seed(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Pages Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Pages Org", slug: randomUUID() })
		.returning();
	await db.insert(schema.members).values({
		organizationId: organization.id,
		userId: user.id,
		role: "owner",
	});
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Pages Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [workflow] = await db
		.insert(schema.agentGraphs)
		.values({
			name: "Pages Workflow",
			entryNode: "start",
			organizationId: organization.id,
		})
		.returning();
	const newKey = async (kind: "workflow" | "service") => {
		const raw = generatePlainAPIKey();
		const [row] = await db
			.insert(schema.apikeys)
			.values({
				key: await hashAPIKey(raw),
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				agentGraphId: kind === "workflow" ? workflow.id : null,
				kind,
			})
			.returning();
		return { id: row.id, raw };
	};
	const keys = {
		workflow: await newKey("workflow"),
		service: await newKey("service"),
	};
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: organization.id,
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
		c.set("inngestClient", {
			send: async () => ({ ids: [] }),
		} as unknown as HonoServerContext["Variables"]["inngestClient"]);
		await next();
	});
	for (const router of routers) app.route("/api", router);
	const request = (
		path: string,
		options: { key?: "workflow" | "service"; body?: object } = {},
	) =>
		app.request(`/api${path}`, {
			...(options.body
				? { method: "POST", body: JSON.stringify(options.body) }
				: {}),
			headers: {
				"content-type": "application/json",
				...(options.key ? { "x-api-key": keys[options.key].raw } : {}),
			},
		});
	return { userId: user.id, organization, project, workflow, keys, request };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

async function addDocument(
	db: PGDB,
	seeded: Seeded,
	descriptions: { model: string; text: string; createdAt: Date }[],
) {
	const [document] = await db
		.insert(schema.documents)
		.values({
			bucket: "test",
			objectKey: `pages/${randomUUID()}.png`,
			contentType: "image/png",
			eTag: randomUUID(),
			sizeBytes: 1,
			lastModifiedAt: new Date(),
			visibility: "org",
			organizationId: seeded.organization.id,
			projectId: seeded.project.id,
			apiKeyId: seeded.keys.workflow.id,
		})
		.returning();
	for (const { model, text, createdAt } of descriptions) {
		await db
			.insert(schema.documentDescriptions)
			.values({ documentId: document.id, modelId: model, text, createdAt });
	}
	return document.id;
}

const documentLists: { path: string; key?: "workflow" | "service" }[] = [
	{ path: "/documents", key: "workflow" },
	{ path: "/service/documents", key: "service" },
	{ path: "/dashboard/documents" },
];

describePostgres("pages in PostgreSQL", () => {
	test.each(documentLists)(
		"$path shows a document with two descriptions once, with the latest",
		async ({ path, key }) => {
			await withRollback(async (db) => {
				const seeded = await seed(db);
				const newModel = async () => {
					const [model] = await db
						.insert(schema.models)
						.values({ provider: "test", name: randomUUID() })
						.returning();
					return model.id;
				};
				const [first, second] = [await newModel(), await newModel()];
				const early = new Date("2026-01-01T00:00:00Z");
				const late = new Date("2026-01-02T00:00:00Z");
				const plain = await addDocument(db, seeded, []);
				const latestFirst = await addDocument(db, seeded, [
					{ model: first, text: "late", createdAt: late },
					{ model: second, text: "early", createdAt: early },
				]);
				const latestSecond = await addDocument(db, seeded, [
					{ model: first, text: "early", createdAt: early },
					{ model: second, text: "late", createdAt: late },
				]);

				const list = async (query: string) =>
					(await (
						await seeded.request(`${path}?${query}`, { key })
					).json()) as {
						documents: ServiceDocumentItem[];
						nextCursor: string | null;
					};
				const page = await list("limit=2");
				const rest = await list(`limit=2&cursor=${page.nextCursor}`);

				expect(
					[page, rest].map(({ documents }) =>
						documents.map(({ id, description }) => [id, description]),
					),
				).toEqual([
					[
						[latestSecond, "late"],
						[latestFirst, "late"],
					],
					[[plain, null]],
				]);
				expect(rest.nextCursor).toBeNull();

				for (const id of [latestFirst, latestSecond]) {
					const response = await seeded.request(`${path}/${id}`, { key });
					expect(await response.json()).toMatchObject({
						id,
						description: "late",
					});
				}
			});
		},
	);

	test("the dashboard's run pages show every run once, newest first", async () => {
		await withRollback(async (db) => {
			const seeded = await seed(db);
			// An id does not always follow the start time, and starts can be equal.
			const runs = [
				["10000000-0000-7000-8000-000000000001", "2026-01-05T00:00:00Z"],
				["f0000000-0000-4000-8000-000000000001", "2026-01-04T00:00:00Z"],
				["20000000-0000-7000-8000-000000000001", "2026-01-04T00:00:00Z"],
				["e0000000-0000-4000-8000-000000000001", "2026-01-03T00:00:00Z"],
				["30000000-0000-7000-8000-000000000001", "2026-01-02T00:00:00Z"],
			] as const;
			await db.insert(schema.agentGraphRuns).values(
				runs.map(([id, startedAt]) => ({
					id,
					agentGraphId: seeded.workflow.id,
					startedAt: new Date(startedAt),
				})),
			);

			const seen: string[] = [];
			let cursor: string | null = null;
			for (let page = 0; page < runs.length; page += 1) {
				const response = await seeded.request(
					`/dashboard/runs?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
				);
				const body = (await response.json()) as {
					runs: { id: string }[];
					nextCursor: string | null;
				};
				seen.push(...body.runs.map((run) => run.id));
				cursor = body.nextCursor;
				if (!cursor) break;
			}

			expect(seen).toEqual(runs.map(([id]) => id));
			expect(cursor).toBeNull();
		});
	});
});

const BAD = "not-an-id";
const ID = "019f0000-0000-7000-8000-000000000001";
const draft = {
	name: "Workflow",
	description: "",
	entryNode: "a",
	nodes: [],
	edges: [],
};

type WrongId = {
	path: string;
	name: string;
	key?: "workflow" | "service";
	body?: object | ((organizationId: string) => object);
};

const wrongIds: WrongId[] = [
	{ path: `/documents?cursor=${BAD}`, name: "cursor", key: "workflow" },
	{ path: `/documents/${BAD}`, name: "documentId", key: "workflow" },
	{ path: `/documents/${BAD}/similar`, name: "documentId", key: "workflow" },
	{ path: `/service/documents?cursor=${BAD}`, name: "cursor", key: "service" },
	{
		path: `/service/documents?documentIds=${ID},${BAD}`,
		name: "documentIds",
		key: "service",
	},
	{
		path: `/service/documents?apiKeyIds=${BAD}`,
		name: "apiKeyIds",
		key: "service",
	},
	{ path: `/service/documents/${BAD}`, name: "documentId", key: "service" },
	{
		path: `/service/workflow-executions/${BAD}`,
		name: "executionId",
		key: "service",
	},
	{
		path: "/service/documents/search",
		name: "documentIds",
		key: "service",
		body: { query: "invoice", documentIds: [BAD] },
	},
	{
		path: "/service/documents/visibility",
		name: "documentIds",
		key: "service",
		body: { visibility: "org", documentIds: [BAD] },
	},
	{
		path: "/service/workflow-executions",
		name: "workflowId",
		key: "service",
		body: { workflowId: BAD, documentIds: [ID] },
	},
	{
		path: "/service/workflow-executions",
		name: "documentIds",
		key: "service",
		body: { workflowId: ID, documentIds: [BAD] },
	},
	{
		path: "/service/workflow-executions",
		name: "apiKeyIds",
		key: "service",
		body: { workflowId: ID, scope: { apiKeyIds: [BAD] } },
	},
	{ path: `/dashboard/documents?cursor=${BAD}`, name: "cursor" },
	{ path: `/dashboard/documents?projectId=${BAD}`, name: "projectId" },
	{ path: `/dashboard/documents?apiKeyId=${BAD}`, name: "apiKeyId" },
	{
		path: `/dashboard/documents?query=invoice&projectId=${BAD}`,
		name: "projectId",
	},
	{ path: `/dashboard/documents/${BAD}`, name: "documentId" },
	{ path: `/dashboard/documents/${BAD}/ocr`, name: "documentId" },
	{ path: `/dashboard/documents/${BAD}/segmentations`, name: "documentId" },
	{
		path: `/dashboard/documents/${BAD}/run`,
		name: "documentId",
		body: { workflowId: ID },
	},
	{
		path: `/dashboard/documents/${ID}/run`,
		name: "workflowId",
		body: { workflowId: BAD },
	},
	{
		path: "/dashboard/documents/uploads/presign",
		name: "projectId",
		body: { projectId: BAD, contentType: "image/png", size: 1 },
	},
	{ path: `/dashboard/runs?cursor=${BAD}`, name: "cursor" },
	{ path: `/dashboard/runs?workflowId=${BAD}`, name: "workflowId" },
	{ path: `/dashboard/runs/${BAD}`, name: "runId" },
	{ path: `/dashboard/runs/${BAD}/steps`, name: "runId" },
	{
		path: "/dashboard/projects/archive",
		name: "projectId",
		body: { projectId: BAD, archived: true },
	},
	{
		path: "/dashboard/service-api-keys",
		name: "projectId",
		body: { projectId: BAD, name: "Key" },
	},
	{
		path: "/dashboard/service-api-keys/update",
		name: "apiKeyId",
		body: { apiKeyId: BAD, name: "Key", enabled: true },
	},
	{
		path: "/dashboard/workflow-api-keys",
		name: "agentGraphId",
		body: { projectId: ID, name: "Key", agentGraphId: BAD },
	},
	{
		path: "/dashboard/workflow-api-keys/update",
		name: "apiKeyId",
		body: { apiKeyId: BAD, name: "Key", enabled: true, agentGraphId: ID },
	},
	{
		path: "/dashboard/workflows/archive",
		name: "workflowId",
		body: { workflowId: BAD, archived: true },
	},
	{
		path: "/dashboard/workflows/update",
		name: "workflowId",
		body: { ...draft, workflowId: BAD },
	},
	{
		path: "/dashboard/workflows/from-template",
		name: "templateId",
		body: { templateId: BAD },
	},
	{
		path: "/dashboard/workflow-templates/archive",
		name: "templateId",
		body: { templateId: BAD, archived: true },
	},
	{
		path: "/dashboard/workflow-templates/from-workflow",
		name: "workflowId",
		body: { workflowId: BAD, name: "Template", visibility: "organization" },
	},
	{
		path: "/dashboard/workflow-templates/update",
		name: "templateId",
		body: { ...draft, templateId: BAD, visibility: "organization" },
	},
	{
		path: "/dashboard/documents/chat",
		name: "projectIds",
		body: (organizationId: string) => ({
			messages: [{ role: "user", content: "Hello" }],
			scope: { kind: "organization", organizationId, projectIds: [BAD] },
		}),
	},
	{
		path: "/dashboard/documents/chat",
		name: "apiKeyIds",
		body: (organizationId: string) => ({
			messages: [{ role: "user", content: "Hello" }],
			scope: { kind: "organization", organizationId, apiKeyIds: [BAD] },
		}),
	},
	{
		path: "/dashboard/documents/chat",
		name: "documentIds",
		body: (organizationId: string) => ({
			messages: [{ role: "user", content: "Hello" }],
			scope: { kind: "organization", organizationId, documentIds: [BAD] },
		}),
	},
];

describePostgres("a wrong id", () => {
	test.each(wrongIds)("$path names $name in a 400", async (wrongId) => {
		const { path, name, key, body } = wrongId;
		const logged = spyOn(console, "error").mockImplementation(() => {});
		try {
			await withRollback(async (db) => {
				const { request, organization } = await seed(db);
				const response = await request(path, {
					key,
					body: typeof body === "function" ? body(organization.id) : body,
				});
				expect([response.status, await response.text()]).toEqual([
					400,
					JSON.stringify({ message: `${name} must be a valid ID` }),
				]);
			});
		} finally {
			logged.mockRestore();
		}
	});
});

describePostgres("document IDs of the service API", () => {
	const callTool = mock(async (_org: string, tool: string, _input: object) =>
		tool === "search_documents_in_scope" ? { matches: [] } : { documents: [] },
	);
	let restoreMcp: () => void;
	beforeAll(async () => {
		const client = spyOn(
			await import("@/clients/apiMcpClient"),
			"getApiMcpClient",
		).mockReturnValue({ callTool } as never);
		restoreMcp = () => client.mockRestore();
	});
	afterAll(() => restoreMcp?.());

	test("an ID in capitals finds its document", async () => {
		await withRollback(async (db) => {
			const seeded = await seed(db);
			const id = await addDocument(db, seeded, []);
			const capitals = id.toUpperCase();
			expect(capitals).not.toBe(id);

			const executed = await seeded.request("/service/workflow-executions", {
				key: "service",
				body: {
					workflowId: seeded.workflow.id.toUpperCase(),
					documentIds: [capitals],
				},
			});
			expect([executed.status, await executed.json()]).toMatchObject([
				202,
				{ workflowId: seeded.workflow.id, documentIds: [id] },
			]);

			const searched = await seeded.request("/service/documents/search", {
				key: "service",
				body: { query: "invoice", documentIds: [capitals] },
			});
			expect(searched.status).toBe(200);
			expect(callTool.mock.lastCall?.[2]).toMatchObject({
				scope: { document_ids: [id] },
			});

			const server = createVisionMcpServer(
				{
					db,
					s3: { presign: () => "https://storage.test/a" } as never,
					inngest: {} as never,
					webhookDestinations: { allowPrivateHttp: false },
				},
				{
					userId: seeded.userId,
					clientId: "test",
					scopes: [...MCP_SCOPES],
				},
			);
			const client = new Client({ name: "ids-test", version: "1.0.0" });
			const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
			await server.connect(serverSide);
			await client.connect(clientSide);
			try {
				const read = await client.callTool({
					name: "get_document",
					arguments: {
						projectId: seeded.project.id.toUpperCase(),
						documentId: capitals,
					},
				});
				expect(read.isError ? read.content : undefined).toBeUndefined();
				expect(callTool.mock.lastCall?.[2]).toMatchObject({
					document_ids: [id],
				});
			} finally {
				await client.close();
				await server.close();
			}
		});
	});

	test("a visibility update takes the same document twice", async () => {
		await withRollback(async (db) => {
			const seeded = await seed(db);
			const first = await addDocument(db, seeded, []);
			const second = await addDocument(db, seeded, []);
			const update = (documentIds: string[]) =>
				seeded.request("/service/documents/visibility", {
					key: "service",
					body: { documentIds, visibility: "public" },
				});

			const response = await update([first, second, first]);
			expect([response.status, await response.json()]).toEqual([
				200,
				{ documentIds: [first, second], visibility: "public" },
			]);
			const rows = await db
				.select({ visibility: schema.documents.visibility })
				.from(schema.documents)
				.where(inArray(schema.documents.id, [first, second]));
			expect(rows).toEqual([
				{ visibility: "public" },
				{ visibility: "public" },
			]);

			expect((await update([first, first, ID])).status).toBe(404);
		});
	});
});

describePostgres("a name in the dashboard", () => {
	const paths: {
		path: string;
		field: string;
		body?: (seeded: Seeded) => object;
	}[] = [
		{ path: "/dashboard/projects", field: "Project name" },
		{ path: "/dashboard/organizations", field: "Organization name" },
		{
			path: "/dashboard/workflow-api-keys",
			field: "API key name",
			body: ({ project, workflow }) => ({
				projectId: project.id,
				agentGraphId: workflow.id,
			}),
		},
		{
			path: "/dashboard/workflow-api-keys/update",
			field: "API key name",
			body: ({ keys, workflow }) => ({
				apiKeyId: keys.workflow.id,
				enabled: true,
				agentGraphId: workflow.id,
			}),
		},
		{
			path: "/dashboard/service-api-keys",
			field: "API key name",
			body: ({ project }) => ({ projectId: project.id }),
		},
		{
			path: "/dashboard/service-api-keys/update",
			field: "API key name",
			body: ({ keys }) => ({ apiKeyId: keys.service.id, enabled: true }),
		},
	];

	test.each(paths)(
		"$path refuses 81 characters and a blank name with a 400",
		async ({ path, field, body }) => {
			await withRollback(async (db) => {
				const seeded = await seed(db);
				for (const [name, message] of [
					["n".repeat(81), `${field} must be 80 characters or fewer.`],
					["   ", `${field} is required.`],
				]) {
					const response = await seeded.request(path, {
						body: { ...body?.(seeded), name },
					});
					expect([response.status, await response.text()]).toEqual([
						400,
						JSON.stringify({ message }),
					]);
				}
			});
		},
	);

	test("80 characters are a name, without the spaces around them", async () => {
		await withRollback(async (db) => {
			const { request } = await seed(db);
			const name = "n".repeat(80);
			const response = await request("/dashboard/projects", {
				body: { name: ` ${name} ` },
			});
			expect([response.status, await response.json()]).toMatchObject([
				200,
				{ name },
			]);
		});
	});
});
