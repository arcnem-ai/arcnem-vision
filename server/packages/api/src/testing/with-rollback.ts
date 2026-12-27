import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

/**
 * Runs a database test against TEST_DATABASE_URL in a transaction that is
 * always rolled back. `prepare` sees the database before the transaction starts.
 */
export async function withRollback(
	fn: (db: PGDB) => Promise<void>,
	prepare?: (db: PGDB) => void,
) {
	const db = drizzle({
		connection: { connectionString: process.env.TEST_DATABASE_URL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	prepare?.(db);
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
