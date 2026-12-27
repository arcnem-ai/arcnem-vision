import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";
import { publicDocumentsRouter } from "./publicDocuments";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// The test runs in a transaction that is rolled back.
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

describePostgres("the public address of a picture", () => {
	test("opens only while the picture is published", async () => {
		await withRollback(async (db) => {
			const [organization] = await db
				.insert(schema.organizations)
				.values({ name: "Public Org", slug: randomUUID() })
				.returning();
			const [project] = await db
				.insert(schema.projects)
				.values({
					name: "Public Project",
					slug: randomUUID(),
					organizationId: organization.id,
				})
				.returning();
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "test-bucket",
					objectKey: `uploads/${randomUUID()}.png`,
					contentType: "image/png",
					eTag: "etag",
					sizeBytes: 1,
					lastModifiedAt: new Date(),
					visibility: "private",
					organizationId: organization.id,
					projectId: project.id,
				})
				.returning();

			const signed: { key: string; expiresIn: number }[] = [];
			const app = new Hono<HonoServerContext>();
			app.use("*", async (c, next) => {
				c.set("dbClient", db);
				c.set("s3Client", {
					presign: (key: string, { expiresIn }: { expiresIn: number }) => {
						signed.push({ key, expiresIn });
						return `https://storage.test/${key}?signature`;
					},
				} as unknown as HonoServerContext["Variables"]["s3Client"]);
				await next();
			});
			app.route("/api", publicDocumentsRouter);
			const open = async (id: string) => {
				const response = await app.request(`/api/public/documents/${id}`);
				// A stored answer would outlive the publication.
				expect(response.headers.get("cache-control")).toBe("no-store");
				return response;
			};
			const setVisibility = (visibility: string) =>
				db
					.update(schema.documents)
					.set({ visibility })
					.where(eq(schema.documents.id, document.id));

			expect((await open(document.id)).status).toBe(404);
			await setVisibility("org");
			expect((await open(document.id)).status).toBe(404);
			expect(signed).toEqual([]);

			await setVisibility("public");
			const published = await open(document.id);
			expect(published.status).toBe(302);
			expect(published.headers.get("location")).toBe(
				`https://storage.test/${document.objectKey}?signature`,
			);
			expect(signed).toEqual([{ key: document.objectKey, expiresIn: 300 }]);

			await setVisibility("org");
			expect((await open(document.id)).status).toBe(404);
			expect((await open(randomUUID())).status).toBe(404);
			expect((await open("x")).status).toBe(400);
			expect(signed).toHaveLength(1);
		});
	});
});
