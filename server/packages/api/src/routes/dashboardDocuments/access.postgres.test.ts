import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { and, eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";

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
		.values({ name: "Access Org", slug: randomUUID() })
		.returning();
	await db
		.insert(schema.members)
		.values({ organizationId: organization.id, userId, role: "member" });
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Access Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [document] = await db
		.insert(schema.documents)
		.values({
			bucket: "test",
			objectKey: `access/${randomUUID()}.png`,
			contentType: "image/png",
			eTag: randomUUID(),
			sizeBytes: 1,
			lastModifiedAt: new Date(),
			visibility: "org",
			organizationId: organization.id,
			projectId: project.id,
		})
		.returning();
	const [upload] = await db
		.insert(schema.presignedUploads)
		.values({
			bucket: "test",
			objectKey: `access/${randomUUID()}.png`,
			visibility: "org",
			status: "issued",
			organizationId: organization.id,
			projectId: project.id,
		})
		.returning();
	return { organization, project, document, upload };
}

async function seedMemberOfTwoOrganizations(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Access Test", email: `${randomUUID()}@example.test` })
		.returning();
	const active = await seedOrganization(db, user.id);
	const other = await seedOrganization(db, user.id);
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: active.organization.id,
		})
		.returning();

	const app = new Hono<HonoServerContext>();
	app.use("*", async (c, next) => {
		c.set("session", session);
		c.set("user", user);
		c.set("dbClient", db);
		await next();
	});
	app.route("/api", dashboardDocumentsRouter);
	const get = async (path: string) =>
		(await app.request(`/api/dashboard/documents${path}`)).status;
	const post = async (path: string, body: object) =>
		(
			await app.request(`/api/dashboard/documents${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			})
		).status;

	return {
		user,
		active,
		other,
		get,
		requestEverything: async (target: typeof active) => ({
			read: await get(`/${target.document.id}`),
			ocr: await get(`/${target.document.id}/ocr`),
			segmentations: await get(`/${target.document.id}/segmentations`),
			findings: await get(`/${target.document.id}/findings`),
			run: await post(`/${target.document.id}/run`, {
				workflowId: randomUUID(),
			}),
			presign: await post("/uploads/presign", {
				projectId: target.project.id,
				contentType: "image/png",
				size: 1,
			}),
			acknowledge: await post("/uploads/ack", {
				objectKey: target.upload.objectKey,
			}),
		}),
	};
}

const refused = {
	read: 403,
	ocr: 403,
	segmentations: 403,
	findings: 403,
	run: 403,
	presign: 403,
	acknowledge: 403,
};

describePostgres("dashboard document access in PostgreSQL", () => {
	test("a removed member is refused while the old session still names the organization", async () => {
		await withRollback(async (db) => {
			const { user, active, get, requestEverything } =
				await seedMemberOfTwoOrganizations(db);
			expect(await get(`/${active.document.id}/ocr`)).toBe(200);

			await db
				.delete(schema.members)
				.where(
					and(
						eq(schema.members.userId, user.id),
						eq(schema.members.organizationId, active.organization.id),
					),
				);

			expect(await requestEverything(active)).toEqual(refused);
		});
	});

	test("a member reads only the organization the dashboard shows", async () => {
		await withRollback(async (db) => {
			const { active, other, get, requestEverything } =
				await seedMemberOfTwoOrganizations(db);

			expect(await get(`/${active.document.id}/ocr`)).toBe(200);
			expect(await requestEverything(other)).toEqual(refused);
		});
	});
});
