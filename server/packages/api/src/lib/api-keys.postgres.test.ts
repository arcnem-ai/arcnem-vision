import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { hashAPIKey } from "@arcnem-vision/shared";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { verifyAndConsumeAPIKey } from "./api-keys";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

const start = new Date("2026-04-16T00:00:00.000Z");
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);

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

async function seedKey(
	db: PGDB,
	usage: Partial<typeof schema.apikeys.$inferInsert> = {},
) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Test", slug: randomUUID() })
		.returning();
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Test",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const rawKey = randomUUID();
	await db.insert(schema.apikeys).values({
		key: await hashAPIKey(rawKey),
		userId: user.id,
		organizationId: organization.id,
		projectId: project.id,
		kind: "service",
		rateLimitTimeWindow: 60_000,
		rateLimitMax: 3,
		...usage,
	});
	return rawKey;
}

describePostgres("API key rate limit in PostgreSQL", () => {
	test("never refuses steady traffic below the limit per window", async () => {
		await withRollback(async (db) => {
			const rawKey = await seedKey(db);
			const refusedAt: number[] = [];
			for (let seconds = 0; seconds <= 300; seconds += 25) {
				const result = await verifyAndConsumeAPIKey(db, rawKey, after(seconds));
				if (!result.ok) refusedAt.push(seconds);
			}
			expect(refusedAt).toEqual([]);
		});
	});

	test("refuses a request over the limit until the window ends", async () => {
		await withRollback(async (db) => {
			const rawKey = await seedKey(db);
			for (const seconds of [0, 20, 40]) {
				const result = await verifyAndConsumeAPIKey(db, rawKey, after(seconds));
				expect(result.ok).toBe(true);
			}
			expect(await verifyAndConsumeAPIKey(db, rawKey, after(50))).toMatchObject(
				{ ok: false, status: 429, retryAfterSeconds: 10 },
			);
			expect((await verifyAndConsumeAPIKey(db, rawKey, after(60))).ok).toBe(
				true,
			);
		});
	});

	test("unlocks a key that was locked before the window start was stored", async () => {
		await withRollback(async (db) => {
			const rawKey = await seedKey(db, { requestCount: 3, lastRequest: start });
			expect((await verifyAndConsumeAPIKey(db, rawKey, after(1))).ok).toBe(
				true,
			);
		});
	});
});

describePostgres("API key of an archived project in PostgreSQL", () => {
	test("is refused without counting, and works again after a restore", async () => {
		await withRollback(async (db) => {
			const rawKey = await seedKey(db);
			const first = await verifyAndConsumeAPIKey(db, rawKey, start);
			if (!first.ok) throw new Error("the key of an active project must work");
			const setArchivedAt = (archivedAt: Date | null) =>
				db
					.update(schema.projects)
					.set({ archivedAt })
					.where(eq(schema.projects.id, first.apiKey.projectId));

			await setArchivedAt(start);
			expect(await verifyAndConsumeAPIKey(db, rawKey, after(1))).toEqual({
				ok: false,
				status: 401,
				message: "Unauthorized",
			});
			const [stored] = await db
				.select({ requestCount: schema.apikeys.requestCount })
				.from(schema.apikeys)
				.where(eq(schema.apikeys.id, first.apiKey.id));
			expect(stored.requestCount).toBe(1);

			await setArchivedAt(null);
			expect((await verifyAndConsumeAPIKey(db, rawKey, after(2))).ok).toBe(
				true,
			);
		});
	});
});
