import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { loadDashboardCatalog } from "./dashboard-state/catalog";
import { addOpenRouterModel } from "./openrouter-models";
import { createWorkflow } from "./workflow-operations";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// It runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

const name = `vendor/${randomUUID()}`;
let modalities = ["text"];
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		if (new URL(request.url).pathname === "/endpoints/zdr") {
			return Response.json({
				data: [
					{
						model_id: name,
						provider_name: "Host",
						supported_parameters: ["tools"],
						safety_retention: false,
					},
				],
			});
		}
		return Response.json({
			data: {
				id: name,
				architecture: {
					input_modalities: modalities,
					output_modalities: ["text"],
				},
				endpoints: ["/api/v1/responses"],
			},
		});
	},
});
afterAll(() => server.stop(true));

describePostgres("OpenRouter models in the catalog", () => {
	test("adding again updates the model, and only fitting nodes accept it", async () => {
		const client = drizzle({
			connection: { connectionString: databaseURL },
			casing: "snake_case",
			schema,
		}) as PGDB;
		try {
			await client.transaction(async (tx) => {
				const db = tx as unknown as PGDB;
				const baseURL = `http://127.0.0.1:${server.port}`;
				const [organization] = await db
					.insert(schema.organizations)
					.values({ name: "Models", slug: randomUUID() })
					.returning();
				const [user] = await db
					.insert(schema.users)
					.values({ name: "Owner", email: `${randomUUID()}@example.com` })
					.returning();
				await db.insert(schema.members).values({
					organizationId: organization.id,
					userId: user.id,
					role: "owner",
				});
				const create = (modelId: string) =>
					createWorkflow(
						db,
						{ userId: user.id, organizationId: organization.id },
						{
							name: "Describe",
							description: "",
							entryNode: "describe",
							nodes: [
								{
									nodeKey: "describe",
									nodeType: "worker",
									modelId,
									x: 0,
									y: 0,
									inputKey: "temp_url",
									outputKey: "description",
									config: { input_mode: "image_url" },
								},
							],
							edges: [{ fromNode: "describe", toNode: "END" }],
						},
					);

				const textOnly = await addOpenRouterModel(db, name, baseURL);
				await expect(create(textOnly.id)).rejects.toMatchObject({
					status: 400,
					message: `Node "describe": OPENROUTER / ${name} cannot read images, which this node needs.`,
				});

				modalities = ["text", "image"];
				const updated = await addOpenRouterModel(db, name, baseURL);
				expect(updated.id).toBe(textOnly.id);
				expect(
					await db.$count(schema.models, eq(schema.models.name, name)),
				).toBe(1);
				const { modelCatalog } = await loadDashboardCatalog(db);
				expect(
					modelCatalog.find((model) => model.id === updated.id),
				).toMatchObject({
					provider: "OPENROUTER",
					type: "chat",
					openRouter: updated.openRouter,
				});
				expect(await create(updated.id)).toMatchObject({
					id: expect.any(String),
				});
				tx.rollback();
			});
		} catch (error) {
			if (!(error instanceof TransactionRollbackError)) throw error;
		} finally {
			await client.$client.end();
		}
	});
});
