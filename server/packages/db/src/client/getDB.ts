import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { DB_ENV_VAR } from "../env/dbEnvVar";
import { getDBEnvVar } from "../env/getDBEnvVar";
import * as schema from "../schema";

export type PGDB = NodePgDatabase<typeof schema> & {
	$client: Pool;
};

/**
 * A database with its own connections. JIT is off on each of them: compiling the
 * large queries of the run results takes longer than it saves. It is a statement
 * and not a start option of the connection, because poolers refuse that option.
 */
export const createDB = (connectionString: string): PGDB =>
	drizzle({
		connection: {
			connectionString,
			// The pool waits for this before it gives the connection out.
			onConnect: async (client) => {
				await client.query("SET jit = off");
			},
		},
		casing: "snake_case",
		schema,
	});

let db: PGDB | null = null;

export const getDB = (): PGDB => {
	if (!db) {
		db = createDB(getDBEnvVar(DB_ENV_VAR.DATABASE_URL));
	}

	return db;
};
