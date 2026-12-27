import { describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { createDB } from "./getDB";

// TEST_DATABASE_URL enables this check against a PostgreSQL database.
const databaseURL = process.env.TEST_DATABASE_URL as string;
const describePostgres = databaseURL ? describe : describe.skip;

describePostgres("the database client in PostgreSQL", () => {
	test("has JIT off on every connection", async () => {
		const db = createDB(databaseURL);
		try {
			const readJIT = () => db.execute<{ jit: string }>(sql`SHOW jit`);
			const answers = await Promise.all([readJIT(), readJIT(), readJIT()]);
			expect(answers.map(({ rows }) => rows[0]?.jit)).toEqual([
				"off",
				"off",
				"off",
			]);
			expect(db.$client.totalCount).toBe(3);
		} finally {
			await db.$client.end();
		}
	});
});
