import { describe, expect, test } from "bun:test";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { CATALOG_MODELS, CATALOG_TOOLS, ensureCatalog } from "./catalog";
import { createDB, type PGDB } from "./client/getDB";
import { models, tools } from "./schema";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// What it writes is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL as string;
const describePostgres = databaseURL ? describe : describe.skip;

describePostgres("the catalog in PostgreSQL", () => {
	test("takes 4 statements, and changes no row that is there", async () => {
		const db = createDB(databaseURL);
		let sent = 0;
		try {
			await db.transaction(async (tx) => {
				const counted = new Proxy(tx, {
					get(target, key) {
						if (key === "insert" || key === "select") sent += 1;
						const value = Reflect.get(target, key);
						return typeof value === "function" ? value.bind(target) : value;
					},
				}) as unknown as PGDB;

				const first = await ensureCatalog(counted);
				expect(sent).toBeLessThanOrEqual(4);
				for (const [key, model] of Object.entries(CATALOG_MODELS)) {
					const [row] = await tx
						.select()
						.from(models)
						.where(
							eq(models.id, first.models[key as keyof typeof first.models]),
						);
					expect(row).toMatchObject({
						provider: model.provider,
						name: model.name,
						version: model.version,
						type: model.type,
					});
				}
				for (const [key, tool] of Object.entries(CATALOG_TOOLS)) {
					const [row] = await tx
						.select()
						.from(tools)
						.where(eq(tools.id, first.tools[key as keyof typeof first.tools]));
					expect(row?.name).toBe(tool.name);
				}

				// One row goes and one was edited: only the missing one is added.
				await tx
					.delete(tools)
					.where(eq(tools.id, first.tools.findSimilarDescs));
				await tx
					.update(models)
					.set({ config: { edited: true } })
					.where(eq(models.id, first.models.clip));
				const second = await ensureCatalog(tx);
				expect(second.models).toEqual(first.models);
				expect({
					...second.tools,
					findSimilarDescs: first.tools.findSimilarDescs,
				}).toEqual(first.tools);
				expect(second.tools.findSimilarDescs).not.toBe(
					first.tools.findSimilarDescs,
				);
				const [edited] = await tx
					.select({ config: models.config })
					.from(models)
					.where(eq(models.id, first.models.clip));
				expect(edited?.config).toEqual({ edited: true });
				tx.rollback();
			});
		} catch (error) {
			if (!(error instanceof TransactionRollbackError)) throw error;
		} finally {
			await db.$client.end();
		}
	});
});
