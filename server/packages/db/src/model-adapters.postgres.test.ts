import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { asc, eq, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { CATALOG_MODELS, ensureCatalog } from "./catalog";
import type { PGDB } from "./client/getDB";
import * as schema from "./schema";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// It runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

const migration = readFileSync(
	new URL("./migrations/0020_model-inference-adapters.sql", import.meta.url),
	"utf8",
).split("--> statement-breakpoint");

// The configs that installations stored before that migration.
const storedConfigs = {
	clip: {},
	semanticSegmentation: {
		input_image_field: "image",
		input_defaults: { output_json: true },
		result_path: "json_out",
		result_source: "url_json",
		output_image_path: "img_out",
	},
	langSegmentation: {
		input_image_field: "image",
		input_defaults: {},
		result_path: "$",
		result_source: "raw",
		output_image_path: "$",
	},
	deepseekOCR: {
		input_image_field: "image",
		input_defaults: { task_type: "Convert to Markdown" },
		ocr_adapter: "deepseek_markdown",
	},
	dotsOCR: {
		input_image_field: "image",
		input_defaults: { return_confidence: true, confidence_threshold: 0.7 },
		ocr_adapter: "dots_confidence",
	},
} as const;

describePostgres("the model-inference-adapters migration", () => {
	test("gives the stored image models the catalog's adapter names and changes no other row", async () => {
		const client = drizzle({
			connection: { connectionString: databaseURL as string },
			casing: "snake_case",
			schema,
		}) as PGDB;
		const run = async (db: PGDB) => {
			const { models: ids } = await ensureCatalog(db);
			const { models } = schema;
			const keys = Object.keys(storedConfigs) as (keyof typeof storedConfigs)[];
			for (const key of keys) {
				await db
					.update(models)
					.set({ config: storedConfigs[key] })
					.where(eq(models.id, ids[key]));
			}
			// The MCP service creates this row itself when a search first needs it.
			await db
				.insert(models)
				.values({
					provider: "OPENAI",
					name: "text-embedding-3-large",
					type: "embedding",
					embeddingDim: 1536,
					config: {},
				})
				.onConflictDoNothing();
			const rows = () => db.select().from(models).orderBy(asc(models.id));
			const migrate = async () => {
				for (const statement of migration) await db.execute(sql.raw(statement));
			};

			const before = await rows();
			await migrate();
			const after = await rows();

			for (const key of keys) {
				const stored: Record<string, unknown> = storedConfigs[key];
				// The previous MCP service still reads the old key.
				const kept =
					"ocr_adapter" in stored ? { ocr_adapter: stored.ocr_adapter } : {};
				expect(after.find((row) => row.id === ids[key])?.config).toEqual({
					...CATALOG_MODELS[key].config,
					...kept,
				});
			}
			const imageModels = new Set<string>(keys.map((key) => ids[key]));
			const others = (list: typeof before) =>
				list.filter((row) => !imageModels.has(row.id));
			expect(others(after)).toEqual(others(before));

			await migrate();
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
