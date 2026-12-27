import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import { CATALOG_MODELS, CATALOG_TOOLS } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import { EXAMPLE_WORKFLOWS } from "@arcnem-vision/db/workflow-definitions";
import { and, eq, inArray, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import {
	bootstrapInstallation,
	requireFirstOwnerSettings,
} from "./installation-bootstrap";
import { getWorkflow } from "./workflow-operations";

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

// The shared test database may already hold owners. Removing their
// memberships inside the rolled-back transaction gives an install with no owner. A
// seeded database also holds the example workflows.
async function removeOwners(db: PGDB) {
	await db.delete(schema.members).where(eq(schema.members.role, "owner"));
	await db.delete(schema.agentGraphs).where(
		inArray(
			schema.agentGraphs.id,
			EXAMPLE_WORKFLOWS.map((example) => example.id),
		),
	);
}

// Row counts in creation order. Sequential, because a transaction has one
// connection.
async function counts(db: PGDB) {
	return {
		users: await db.$count(schema.users),
		organizations: await db.$count(schema.organizations),
		projects: await db.$count(schema.projects),
		workflows: await db.$count(schema.agentGraphs),
		members: await db.$count(schema.members),
	};
}

describe("requireFirstOwnerSettings", () => {
	test("names every missing setting and says why it is needed", () => {
		expect(() => requireFirstOwnerSettings({})).toThrow(
			"BOOTSTRAP_OWNER_EMAIL and BOOTSTRAP_ORGANIZATION_NAME are required: the database has no owner yet",
		);
		expect(() =>
			requireFirstOwnerSettings({
				ownerEmail: "owner@example.test",
				organizationName: "  ",
			}),
		).toThrow("BOOTSTRAP_ORGANIZATION_NAME is required");
	});

	test("rejects an invalid email and normalizes a valid one", () => {
		expect(() =>
			requireFirstOwnerSettings({
				ownerEmail: "not-an-email",
				organizationName: "Acme",
			}),
		).toThrow("BOOTSTRAP_OWNER_EMAIL must be an email address");
		expect(
			requireFirstOwnerSettings({
				ownerEmail: " Owner@Example.test ",
				organizationName: " Acme ",
			}),
		).toEqual({ ownerEmail: "owner@example.test", organizationName: "Acme" });
	});
});

describePostgres("bootstrapInstallation", () => {
	test("sets up an owner, organization, project and starter workflow once", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			const ownerEmail = `Owner-${randomUUID()}@Example.test`;
			const input = { ownerEmail, organizationName: "Acme Vision" };

			const first = await bootstrapInstallation(db, input);
			if (first.owner !== "created") throw new Error("expected an owner");
			expect(first.ownerCreated).toBe(true);
			expect(first.organizationCreated).toBe(true);
			expect(first.organizationId).toBeString();
			expect(first.starterWorkflowId).toBeString();

			const owner = await db.query.users.findFirst({
				where: (row, { eq }) => eq(row.email, ownerEmail.toLowerCase()),
			});
			expect(owner?.emailVerified).toBe(true);
			const membership = await db.query.members.findFirst({
				where: (row, { eq }) => eq(row.userId, owner?.id ?? ""),
			});
			expect(membership).toMatchObject({
				organizationId: first.organizationId,
				role: "owner",
			});
			const projects = await db
				.select()
				.from(schema.projects)
				.where(
					eq(schema.projects.organizationId, first.organizationId as string),
				);
			expect(projects.map((project) => project.name)).toEqual([
				"Default Project",
			]);

			const starter = await getWorkflow(
				db,
				first.organizationId as string,
				first.starterWorkflowId as string,
			);
			expect(starter.definition.nodes.map((node) => node.nodeKey)).toEqual([
				"describe",
				"save_description",
				"embed_document",
				"embed_description",
			]);

			const before = await counts(db);
			const second = await bootstrapInstallation(db, input);
			expect(second).toMatchObject({
				owner: "skipped",
				ignoredOwnerEmail: null,
			});
			expect(await counts(db)).toEqual(before);
			const organizationWorkflows = await db
				.select()
				.from(schema.agentGraphs)
				.where(
					eq(schema.agentGraphs.organizationId, first.organizationId as string),
				);
			expect(organizationWorkflows).toHaveLength(1 + EXAMPLE_WORKFLOWS.length);
		});
	});

	test("fails with a clear message when there is no owner and no settings", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			await expect(bootstrapInstallation(db, {})).rejects.toThrow(
				"BOOTSTRAP_OWNER_EMAIL and BOOTSTRAP_ORGANIZATION_NAME are required: the database has no owner yet",
			);
		});
	});

	test("skips the owner step when an owner exists and the settings are unset", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			await bootstrapInstallation(db, {
				ownerEmail: `owner-${randomUUID()}@example.test`,
				organizationName: "Acme Vision",
			});
			const before = await counts(db);

			const result = await bootstrapInstallation(db, {});
			expect(result).toMatchObject({
				owner: "skipped",
				ignoredOwnerEmail: null,
			});
			expect(await counts(db)).toEqual(before);
		});
	});

	test("never creates a second owner when the email changes", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			await bootstrapInstallation(db, {
				ownerEmail: `owner-${randomUUID()}@example.test`,
				organizationName: "Acme Vision",
			});
			const before = await counts(db);

			const otherEmail = `Other-${randomUUID()}@Example.test`;
			const result = await bootstrapInstallation(db, {
				ownerEmail: otherEmail,
				organizationName: "Other Org",
			});
			expect(result).toMatchObject({
				owner: "skipped",
				ignoredOwnerEmail: otherEmail.toLowerCase(),
			});
			expect(await counts(db)).toEqual(before);
			const other = await db.query.users.findFirst({
				where: (row, { eq }) => eq(row.email, otherEmail.toLowerCase()),
			});
			expect(other).toBeUndefined();
		});
	});

	test("gives an existing account without an organization one", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			const ownerEmail = `owner-${randomUUID()}@example.test`;
			const [user] = await db
				.insert(schema.users)
				.values({ name: "Owner", email: ownerEmail, emailVerified: true })
				.returning({ id: schema.users.id });

			const result = await bootstrapInstallation(db, {
				ownerEmail,
				organizationName: "Acme Vision",
			});
			if (result.owner !== "created") throw new Error("expected an owner");
			expect(result.ownerCreated).toBe(false);
			expect(result.organizationCreated).toBe(true);
			expect(result.starterWorkflowId).toBeString();
			const membership = await db.query.members.findFirst({
				where: (row, { eq }) => eq(row.userId, user?.id ?? ""),
			});
			expect(membership).toMatchObject({
				organizationId: result.organizationId,
				role: "owner",
			});
		});
	});

	test("does not bring back an archived starter workflow", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			const input = {
				ownerEmail: `owner-${randomUUID()}@example.test`,
				organizationName: "Acme Vision",
			};
			const first = await bootstrapInstallation(db, input);
			if (first.owner !== "created") throw new Error("expected an owner");
			await db
				.update(schema.agentGraphs)
				.set({ archivedAt: new Date() })
				.where(eq(schema.agentGraphs.id, first.starterWorkflowId as string));
			const workflows = await db.$count(schema.agentGraphs);

			const second = await bootstrapInstallation(db, input);
			expect(second.owner).toBe("skipped");
			expect(await db.$count(schema.agentGraphs)).toBe(workflows);
		});
	});

	test("installs every catalog model and tool without duplicating them", async () => {
		await withRollback(async (db) => {
			await removeOwners(db);
			const input = {
				ownerEmail: `${randomUUID()}@example.test`,
				organizationName: "Catalog Check",
			};
			await bootstrapInstallation(db, input);
			await bootstrapInstallation(db, input);
			for (const model of Object.values(CATALOG_MODELS)) {
				const rows = await db
					.select()
					.from(schema.models)
					.where(
						and(
							eq(schema.models.name, model.name),
							eq(schema.models.type, model.type),
						),
					);
				expect(rows).toHaveLength(1);
			}
			for (const tool of Object.values(CATALOG_TOOLS)) {
				const rows = await db
					.select()
					.from(schema.tools)
					.where(eq(schema.tools.name, tool.name));
				expect(rows).toHaveLength(1);
			}
		});
	});
});
