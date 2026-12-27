import { schema } from "@arcnem-vision/db";
import type { CatalogIds } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	buildWorkflowDraft,
	EXAMPLE_WORKFLOWS,
} from "@arcnem-vision/db/workflow-definitions";
import { and, asc, eq, or } from "drizzle-orm";
import { createProvisionedWorkflow } from "@/lib/workflow-operations";

// Adds the example workflows that are missing to the organization the bootstrap
// created, and returns their names. An existing one is never changed: it is
// found by its fixed ID, or by its name in that organization, so edited, renamed
// and archived ones stay as they are.
export async function addExampleWorkflows(
	db: PGDB,
	catalog: CatalogIds,
	organizationId: string,
): Promise<string[]> {
	const added: string[] = [];
	for (const { id, key } of EXAMPLE_WORKFLOWS) {
		const draft = buildWorkflowDraft(key, catalog);
		const [existing] = await db
			.select({ id: schema.agentGraphs.id })
			.from(schema.agentGraphs)
			.where(
				or(
					eq(schema.agentGraphs.id, id),
					and(
						eq(schema.agentGraphs.organizationId, organizationId),
						eq(schema.agentGraphs.name, draft.name),
					),
				),
			)
			.limit(1);
		if (existing) continue;
		await createProvisionedWorkflow(db, { id, organizationId }, draft);
		added.push(draft.name);
	}
	return added;
}

// The oldest organization with an owner: the one the first bootstrap created.
export async function findFirstOrganization(db: PGDB): Promise<string> {
	const [organization] = await db
		.select({ id: schema.organizations.id })
		.from(schema.organizations)
		.innerJoin(
			schema.members,
			eq(schema.members.organizationId, schema.organizations.id),
		)
		.where(eq(schema.members.role, "owner"))
		.orderBy(asc(schema.organizations.createdAt), asc(schema.organizations.id))
		.limit(1);
	if (!organization) throw new Error("The database has no owner.");
	return organization.id;
}
