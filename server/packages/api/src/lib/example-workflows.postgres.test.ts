import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import { CATALOG_MODELS, ensureCatalog } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	buildWorkflowDraft,
	EXAMPLE_WORKFLOWS,
	WORKFLOW_DEFINITIONS,
	type WorkflowDefinitionKey,
} from "@arcnem-vision/db/workflow-definitions";
import { and, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { bootstrapInstallation } from "./installation-bootstrap";
import {
	createWorkflow,
	getWorkflow,
	updateWorkflow,
} from "./workflow-operations";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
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

// An installation from before the examples: two organizations with an owner. A
// seeded test database already holds examples and owners, which are removed
// inside the rolled-back transaction.
async function createInstallation(db: PGDB) {
	await db.delete(schema.agentGraphs).where(
		inArray(
			schema.agentGraphs.id,
			EXAMPLE_WORKFLOWS.map((example) => example.id),
		),
	);
	await db.delete(schema.members).where(eq(schema.members.role, "owner"));
	const [owner] = await db
		.insert(schema.users)
		.values({ name: "Owner", email: `${randomUUID()}@example.test` })
		.returning({ id: schema.users.id });
	if (!owner) throw new Error("expected an owner");
	const ids: string[] = [];
	for (const createdAt of ["2026-02-01", "2026-01-01"]) {
		const slug = `examples-${randomUUID()}`;
		const [organization] = await db
			.insert(schema.organizations)
			.values({ slug, name: slug, createdAt: new Date(createdAt) })
			.returning({ id: schema.organizations.id });
		if (!organization) throw new Error("expected an organization");
		ids.push(organization.id);
		await db.insert(schema.members).values({
			userId: owner.id,
			organizationId: organization.id,
			role: "owner",
		});
	}
	const [secondId, firstId] = ids as [string, string];
	return { ownerId: owner.id, firstId, secondId };
}

// Every row the bootstrap can write, with ids, timestamps and xmin, which
// changes when a row is rewritten with the same values.
async function allRows(db: PGDB) {
	const rows: Record<string, unknown> = {};
	for (const table of [
		"users",
		"organizations",
		"members",
		"projects",
		"models",
		"tools",
		"agent_graphs",
		"agent_graph_nodes",
		"agent_graph_node_tools",
		"agent_graph_edges",
		"agent_graph_templates",
		"agent_graph_template_versions",
	]) {
		const result = await db.execute(
			sql`select xmin::text as row_version, t.* from ${sql.identifier(table)} t order by id`,
		);
		rows[table] = result.rows;
	}
	return rows;
}

const exampleNames = EXAMPLE_WORKFLOWS.map(
	({ key }) => WORKFLOW_DEFINITIONS[key].name,
);

describePostgres("example workflows in the bootstrap", () => {
	test("adds the missing examples to the first organization once, with their fixed ids", async () => {
		await withRollback(async (db) => {
			const { firstId, secondId } = await createInstallation(db);

			const result = await bootstrapInstallation(db, {});
			expect(result.addedExamples).toEqual(exampleNames);
			for (const { id, key } of EXAMPLE_WORKFLOWS) {
				const workflow = await getWorkflow(db, firstId, id);
				const definition = WORKFLOW_DEFINITIONS[key];
				expect(workflow.definition.name).toBe(definition.name);
				expect(
					workflow.definition.nodes.map((node) => node.nodeKey).sort(),
				).toEqual(definition.nodes.map((node) => node.nodeKey).sort());
			}
			expect(
				await db.$count(
					schema.agentGraphs,
					eq(schema.agentGraphs.organizationId, secondId),
				),
			).toBe(0);

			const before = await allRows(db);
			const second = await bootstrapInstallation(db, {});
			expect(second.addedExamples).toEqual([]);
			expect(await allRows(db)).toEqual(before);
		});
	});

	test("adds a decision model that the database has only as a chat model", async () => {
		await withRollback(async (db) => {
			const { firstId } = await createInstallation(db);
			const { provider, name, version } = CATALOG_MODELS.gpt6LunaDecisions;
			const sameName = and(
				eq(schema.models.provider, provider),
				eq(schema.models.name, name),
			);
			await db.delete(schema.models).where(sameName);
			const [chat] = await db
				.insert(schema.models)
				.values({ provider, name, version, type: "chat" })
				.returning();

			await bootstrapInstallation(db, {});

			const rows = await db.select().from(schema.models).where(sameName);
			expect(rows.map((row) => row.type).sort()).toEqual(["chat", "decision"]);
			expect(rows.find((row) => row.type === "chat")).toEqual(chat);
			const gate = EXAMPLE_WORKFLOWS.find(
				(example) => example.key === "imageQualityGate",
			);
			const workflow = await getWorkflow(db, firstId, gate?.id as string);
			expect(
				workflow.definition.nodes.find((node) => node.nodeType === "decision")
					?.modelId,
			).toBe(rows.find((row) => row.type === "decision")?.id as string);
		});
	});

	test("keeps what was edited, renamed or archived in the dashboard", async () => {
		await withRollback(async (db) => {
			const { ownerId, firstId } = await createInstallation(db);
			await bootstrapInstallation(db, {});

			const [edited, archived] = EXAMPLE_WORKFLOWS;
			if (!edited || !archived) throw new Error("expected two workflows");
			const { definition } = await getWorkflow(db, firstId, edited.id);
			await updateWorkflow(
				db,
				{ userId: ownerId, organizationId: firstId },
				{
					...definition,
					workflowId: edited.id,
					name: "Renamed",
					nodes: definition.nodes.map((node) =>
						node.nodeType === "worker"
							? { ...node, config: { ...node.config, input_prompt: "Edited" } }
							: node,
					),
				},
			);
			await db
				.update(schema.agentGraphs)
				.set({ archivedAt: new Date() })
				.where(eq(schema.agentGraphs.id, archived.id));

			const before = await allRows(db);
			await bootstrapInstallation(db, {});
			expect(await allRows(db)).toEqual(before);
		});
	});

	test("leaves a workflow with the name of an example alone", async () => {
		await withRollback(async (db) => {
			const { ownerId, firstId } = await createInstallation(db);
			const catalog = await ensureCatalog(db);
			const own = await createWorkflow(
				db,
				{ userId: ownerId, organizationId: firstId },
				buildWorkflowDraft("imageQualityGate", catalog),
			);

			const result = await bootstrapInstallation(db, {});
			const { name } = WORKFLOW_DEFINITIONS.imageQualityGate;
			expect(result.addedExamples).toEqual(
				exampleNames.filter((example) => example !== name),
			);
			const named = await db
				.select({ id: schema.agentGraphs.id })
				.from(schema.agentGraphs)
				.where(
					sql`${schema.agentGraphs.organizationId} = ${firstId} and ${schema.agentGraphs.name} = ${name}`,
				);
			expect(named).toEqual([{ id: own.id }]);
		});
	});

	// The local seed inserts the definitions without the catalog check.
	test("every definition passes the validation of the workflow editor", async () => {
		await withRollback(async (db) => {
			const { ownerId, firstId } = await createInstallation(db);
			const catalog = await ensureCatalog(db);
			for (const key of Object.keys(
				WORKFLOW_DEFINITIONS,
			) as WorkflowDefinitionKey[]) {
				const workflow = await createWorkflow(
					db,
					{ userId: ownerId, organizationId: firstId },
					buildWorkflowDraft(key, catalog),
				);
				expect(workflow.id).toBeString();
			}
		});
	});
});
