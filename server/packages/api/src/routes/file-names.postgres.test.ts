import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { generatePlainAPIKey, hashAPIKey } from "@arcnem-vision/shared";
import type { RedisClient } from "bun";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

let routers: Hono<HonoServerContext>[];
let restore: () => void;
beforeAll(async () => {
	process.env.S3_BUCKET ??= "test-bucket";
	const redis = spyOn(
		await import("@/clients/redis"),
		"getRedisClient",
	).mockReturnValue({ publish: async () => 0 } as unknown as RedisClient);
	const storage = await import("@/clients/s3");
	const presign = spyOn(storage, "presignUpload").mockImplementation(
		async (key) => `https://storage.test/${key}`,
	);
	const copy = spyOn(storage, "copyObject").mockResolvedValue(undefined);
	restore = () => {
		for (const mocked of [redis, presign, copy]) mocked.mockRestore();
	};
	routers = [
		(await import("./upload")).uploadRouter,
		(await import("./ackUpload")).ackUploadRouter,
		(await import("./documents")).documentsRouter,
		(await import("./service")).serviceRouter,
		(await import("./dashboardDocuments")).dashboardDocumentsRouter,
	];
});
afterAll(() => restore?.());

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

type Way = "dashboard" | "workflow" | "service";

async function seedOrganization(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Names Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Names Org", slug: randomUUID() })
		.returning();
	const organizationId = organization.id;
	await db
		.insert(schema.members)
		.values({ organizationId, userId: user.id, role: "member" });
	const [project] = await db
		.insert(schema.projects)
		.values({ name: "Names Project", slug: randomUUID(), organizationId })
		.returning();
	const [workflow] = await db
		.insert(schema.agentGraphs)
		.values({ name: "Names Workflow", entryNode: "start", organizationId })
		.returning();
	const newKey = async (kind: "workflow" | "service") => {
		const raw = generatePlainAPIKey();
		await db.insert(schema.apikeys).values({
			key: await hashAPIKey(raw),
			userId: user.id,
			organizationId,
			projectId: project.id,
			agentGraphId: kind === "workflow" ? workflow.id : null,
			kind,
		});
		return raw;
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
			activeOrganizationId: organizationId,
		})
		.returning();

	const app = new Hono<HonoServerContext>();
	app.use("*", async (c, next) => {
		c.set("session", session);
		c.set("user", user);
		c.set("dbClient", db);
		c.set("s3Client", {
			presign: (key: string) => `https://storage.test/${key}`,
			stat: async () => ({
				size: 1,
				type: "image/png",
				etag: "etag",
				lastModified: new Date(),
			}),
			delete: async () => {},
		} as unknown as HonoServerContext["Variables"]["s3Client"]);
		c.set("inngestClient", {
			send: async () => {},
		} as unknown as HonoServerContext["Variables"]["inngestClient"]);
		await next();
	});
	for (const router of routers) app.route("/api", router);

	const paths = {
		dashboard: "/dashboard/documents",
		workflow: "/documents",
		service: "/service/documents",
	};
	const request = (way: Way, path: string, body?: object) =>
		app.request(`/api${path}`, {
			...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
			headers: {
				"content-type": "application/json",
				...(way === "dashboard" ? {} : { "x-api-key": keys[way] }),
			},
		});
	return {
		read: (way: Way, id = "") =>
			request(way, `${paths[way]}${id ? `/${id}` : ""}`),
		async add(way: Way, more: object = {}) {
			const uploads = {
				dashboard: "/dashboard/documents/uploads",
				workflow: "/uploads",
				service: "/service/uploads",
			}[way];
			const presigned = await request(way, `${uploads}/presign`, {
				contentType: "image/png",
				size: 1,
				...(way === "dashboard" ? { projectId: project.id } : {}),
				...more,
			});
			expect(presigned.status).toBe(200);
			const { objectKey } = (await presigned.json()) as { objectKey: string };
			const acknowledged = await request(way, `${uploads}/ack`, { objectKey });
			expect(acknowledged.status).toBe(200);
			const { documentId } = (await acknowledged.json()) as {
				documentId: string;
			};
			const [document] = await db
				.select()
				.from(schema.documents)
				.where(eq(schema.documents.id, documentId));
			return document;
		},
	};
}

describePostgres("the file name of an upload in PostgreSQL", () => {
	test.each(["dashboard", "workflow", "service"] as const)(
		"%s: is kept, shown and never part of the key",
		(way) =>
			withRollback(async (db) => {
				const org = await seedOrganization(db);
				const document = await org.add(way, {
					fileName: "C:\\photos\\shelf 12.png",
				});
				expect(document.fileName).toBe("shelf 12.png");
				expect(document.objectKey).not.toContain("shelf");

				const shown =
					way === "dashboard"
						? { name: "shelf 12.png" }
						: { fileName: "shelf 12.png" };
				expect(await (await org.read(way, document.id)).json()).toMatchObject(
					shown,
				);
				expect(await (await org.read(way)).json()).toMatchObject({
					documents: [shown],
				});

				const second = await seedOrganization(db);
				expect((await second.read(way, document.id)).ok).toBe(false);
				expect(await (await second.read(way)).json()).toMatchObject({
					documents: [],
				});
			}),
	);

	test.each(["dashboard", "workflow", "service"] as const)(
		"%s: a client that sends none still works",
		(way) =>
			withRollback(async (db) => {
				const org = await seedOrganization(db);
				expect((await org.add(way)).fileName).toBeNull();
				expect((await org.add(way, { fileName: null })).fileName).toBeNull();
			}),
	);
});
