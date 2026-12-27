import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { asc, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { CATALOG_TOOLS, ensureCatalog } from "./catalog";
import type { PGDB } from "./client/getDB";
import * as schema from "./schema";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// It runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

const migration = readFileSync(
	new URL("./migrations/0026_embedding-model-inputs.sql", import.meta.url),
	"utf8",
);

// The rows that installations stored before that migration.
const storedTools = {
	createDocEmb: {
		description:
			"Generate a CLIP embedding for a document image and save it to the database.",
		fields: ["document_id", "temp_url"],
	},
	createDescEmb: {
		description:
			"Generate a CLIP text embedding for a document description and save it to the database.",
		fields: ["document_description_id", "text"],
	},
	findSimilarDocs: {
		description:
			"Find documents with similar CLIP embeddings using cosine distance.",
		fields: ["document_id"],
	},
	findSimilarDescs: {
		description: "Our own words.",
		fields: ["document_description_id"],
	},
} as const;

// A worker offers its model the stored schema, so the schema must say it.
test("the embedding tools say that naming a model is optional", () => {
	for (const key of Object.keys(storedTools) as (keyof typeof storedTools)[]) {
		const { properties, required } = CATALOG_TOOLS[key].inputSchema;
		for (const field of [
			"model_provider",
			"model_name",
			"model_version",
		] as const) {
			expect(properties[field].description).toMatch(/leave out .*to use CLIP/i);
			expect(required as readonly string[]).not.toContain(field);
		}
	}
});

describePostgres("the embedding-model-inputs migration", () => {
	test("gives the stored embedding tools the catalog's inputs and changes no other row", async () => {
		const client = drizzle({
			connection: { connectionString: databaseURL as string },
			casing: "snake_case",
			schema,
		}) as PGDB;
		const run = async (db: PGDB) => {
			const { tools: ids } = await ensureCatalog(db);
			const { tools } = schema;
			const keys = Object.keys(storedTools) as (keyof typeof storedTools)[];
			// The database may hold rows of an older catalog.
			await db.delete(schema.agentGraphNodeTools).where(
				inArray(
					schema.agentGraphNodeTools.toolId,
					keys.map((key) => ids[key]),
				),
			);
			for (const key of keys) {
				const { description, fields } = storedTools[key];
				await db
					.update(tools)
					.set({
						description,
						inputSchema: {
							type: "object",
							properties: Object.fromEntries(
								fields.map((field) => [field, { type: "string" }]),
							),
							required: fields,
						},
					})
					.where(eq(tools.id, ids[key]));
			}
			const rows = () => db.select().from(tools).orderBy(asc(tools.id));

			const before = await rows();
			await db.execute(sql.raw(migration));
			const after = await rows();

			for (const key of keys) {
				const row = after.find(({ id }) => id === ids[key]);
				expect(row?.inputSchema).toEqual(CATALOG_TOOLS[key].inputSchema);
				expect(row?.description).toBe(
					key === "findSimilarDescs"
						? storedTools[key].description
						: CATALOG_TOOLS[key].description,
				);
			}
			const changed = new Set<string>(keys.map((key) => ids[key]));
			const others = (list: typeof before) =>
				list.filter(({ id }) => !changed.has(id));
			expect(others(after)).toEqual(others(before));

			await db.execute(sql.raw(migration));
			expect(await rows()).toEqual(after);
		};
		try {
			await client.transaction(async (tx) => {
				await run(tx as unknown as PGDB);
				tx.rollback();
			});
		} catch (error) {
			if (!(error instanceof TransactionRollbackError)) throw error;
		} finally {
			await client.$client.end();
		}
	});
});
