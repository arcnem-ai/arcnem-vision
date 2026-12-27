import { schema } from "@arcnem-vision/db";
import { type CatalogIds, ensureCatalog } from "@arcnem-vision/db/catalog";
import type { PGDB } from "@arcnem-vision/db/server";
import { createUniqueSlug, type WorkflowDraft } from "@arcnem-vision/shared";
import { eq, sql } from "drizzle-orm";
import {
	addExampleWorkflows,
	findFirstOrganization,
} from "@/lib/example-workflows";
import { createWorkflow } from "@/lib/workflow-operations";

// Prepares a deployment: the model and tool catalog and the missing example
// workflows on every run, and, while the database has no owner, the first owner
// with an organization, project and one starter workflow. Once any owner exists
// the owner step is skipped, so the settings are needed only for the first deploy
// and changing them never creates a second owner.

export type BootstrapSettings = {
	ownerEmail?: string | null;
	organizationName?: string | null;
};

type BootstrapInput = {
	ownerEmail: string;
	organizationName: string;
};

export type BootstrapResult = OwnerResult & {
	// Names of the example workflows that were missing.
	addedExamples: string[];
};

type OwnerResult =
	| {
			owner: "created";
			ownerCreated: boolean;
			organizationCreated: boolean;
			organizationId: string;
			starterWorkflowId: string | null;
	  }
	| {
			// An owner already existed, so its step changed nothing.
			owner: "skipped";
			// The configured email when it names none of the existing owners.
			ignoredOwnerEmail: string | null;
	  };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizedEmail(value: string | null | undefined) {
	const email = value?.trim().toLowerCase();
	return email ? email : null;
}

// The settings the first owner needs. Missing or invalid settings fail with a
// message that says they are needed only while the database has no owner.
export function requireFirstOwnerSettings(
	settings: BootstrapSettings,
): BootstrapInput {
	const ownerEmail = normalizedEmail(settings.ownerEmail);
	const organizationName = settings.organizationName?.trim();
	const missing = [
		ownerEmail ? null : "BOOTSTRAP_OWNER_EMAIL",
		organizationName ? null : "BOOTSTRAP_ORGANIZATION_NAME",
	].filter((name): name is string => name !== null);
	if (missing.length > 0) {
		throw new Error(
			`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} required: the database has no owner yet, and the first deploy creates one from these settings.`,
		);
	}
	if (!EMAIL_PATTERN.test(ownerEmail as string)) {
		throw new Error("BOOTSTRAP_OWNER_EMAIL must be an email address");
	}
	return {
		ownerEmail: ownerEmail as string,
		organizationName: organizationName as string,
	};
}

function starterWorkflow(catalog: CatalogIds): WorkflowDraft {
	const describeModel = catalog.models.gpt41Mini;
	return {
		name: "Describe and index images",
		description:
			"Describes each uploaded image, saves the description, and embeds the image and its description so similar documents can be found.",
		entryNode: "describe",
		nodes: [
			{
				nodeKey: "describe",
				nodeType: "worker",
				x: 80,
				y: 80,
				inputKey: "temp_url",
				outputKey: "description",
				modelId: describeModel,
				toolIds: [],
				config: {
					input_mode: "image_url",
					input_prompt:
						"Describe this image in one concise paragraph (max 50 words). Mention the main subject, any visible text, and the layout.",
					max_iterations: 3,
					system_message:
						"You describe images for search. Return one concise plain-text paragraph of at most 50 words.",
				},
			},
			{
				nodeKey: "save_description",
				nodeType: "tool",
				x: 300,
				y: 80,
				toolIds: [catalog.tools.createDocDesc],
				config: {
					input_mapping: {
						text: "description",
						model_name: "_const:gpt-4.1-mini",
						model_version: "_const:",
						model_provider: "_const:OPENAI",
					},
					output_mapping: { description_id: "document_description_id" },
				},
			},
			{
				nodeKey: "embed_document",
				nodeType: "tool",
				x: 520,
				y: 80,
				toolIds: [catalog.tools.createDocEmb],
				config: {},
			},
			{
				nodeKey: "embed_description",
				nodeType: "tool",
				x: 740,
				y: 80,
				toolIds: [catalog.tools.createDescEmb],
				config: {
					input_mapping: {
						text: "description",
						document_description_id: "document_description_id",
					},
				},
			},
		],
		edges: [
			{ fromNode: "describe", toNode: "save_description" },
			{ fromNode: "save_description", toNode: "embed_document" },
			{ fromNode: "embed_document", toNode: "embed_description" },
			{ fromNode: "embed_description", toNode: "END" },
		],
	};
}

// Finds or creates the owner, then gives them an organization with a default
// project unless they already belong to one.
async function ensureOwner(db: PGDB, input: BootstrapInput) {
	const email = input.ownerEmail;
	return db.transaction(async (tx) => {
		let ownerCreated = false;
		let user = await tx.query.users.findFirst({
			where: (row, { eq }) => eq(row.email, email),
			columns: { id: true },
		});
		if (!user) {
			[user] = await tx
				.insert(schema.users)
				.values({
					name: email.split("@")[0] ?? email,
					email,
					emailVerified: true,
				})
				.returning({ id: schema.users.id });
			if (!user) throw new Error("Failed to create the owner");
			ownerCreated = true;
		}

		const userId = user.id;
		const membership = await tx.query.members.findFirst({
			where: (row, { eq }) => eq(row.userId, userId),
			columns: { organizationId: true },
		});
		if (membership) {
			return {
				userId,
				organizationId: membership.organizationId,
				ownerCreated,
				organizationCreated: false,
			};
		}

		const organizationSlugs = await tx
			.select({ slug: schema.organizations.slug })
			.from(schema.organizations);
		const [organization] = await tx
			.insert(schema.organizations)
			.values({
				name: input.organizationName,
				slug: createUniqueSlug(
					input.organizationName,
					organizationSlugs.map((row) => row.slug),
				),
			})
			.returning({ id: schema.organizations.id });
		if (!organization) throw new Error("Failed to create the organization");

		await tx.insert(schema.members).values({
			userId,
			organizationId: organization.id,
			role: "owner",
		});
		await tx.insert(schema.projects).values({
			name: "Default Project",
			slug: "default-project",
			organizationId: organization.id,
		});
		return {
			userId,
			organizationId: organization.id,
			ownerCreated,
			organizationCreated: true,
		};
	});
}

export async function bootstrapInstallation(
	db: PGDB,
	settings: BootstrapSettings,
): Promise<BootstrapResult> {
	// Overlapping deploys may run this at the same time. The lock makes the
	// second run wait and then find everything the first one created. The
	// transaction supports every query the steps run, including their own
	// transactions, which become savepoints.
	return db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtextextended('arcnem-vision:bootstrap', 0))`,
		);
		return bootstrapSerialized(tx as unknown as PGDB, settings);
	});
}

// The emails of every organization owner, empty while the database has none.
async function existingOwnerEmails(db: PGDB) {
	const rows = await db
		.select({ email: schema.users.email })
		.from(schema.members)
		.innerJoin(schema.users, eq(schema.users.id, schema.members.userId))
		.where(eq(schema.members.role, "owner"));
	return rows.map((row) => row.email.toLowerCase());
}

async function bootstrapSerialized(
	db: PGDB,
	settings: BootstrapSettings,
): Promise<BootstrapResult> {
	const catalog = await ensureCatalog(db);

	const ownerEmails = await existingOwnerEmails(db);
	if (ownerEmails.length > 0) {
		const configured = normalizedEmail(settings.ownerEmail);
		return {
			owner: "skipped",
			ignoredOwnerEmail:
				configured && !ownerEmails.includes(configured) ? configured : null,
			addedExamples: await addExampleWorkflows(
				db,
				catalog,
				await findFirstOrganization(db),
			),
		};
	}

	const input = requireFirstOwnerSettings(settings);
	const owner = await ensureOwner(db, input);
	const result = {
		owner: "created" as const,
		ownerCreated: owner.ownerCreated,
		organizationCreated: owner.organizationCreated,
		organizationId: owner.organizationId,
	};

	// Only an organization that has never had a workflow gets the starter, so
	// archiving or renaming it is never undone by a later deploy.
	const [anyWorkflow] = await db
		.select({ id: schema.agentGraphs.id })
		.from(schema.agentGraphs)
		.where(eq(schema.agentGraphs.organizationId, owner.organizationId))
		.limit(1);
	const starter = anyWorkflow
		? null
		: await createWorkflow(
				db,
				{ userId: owner.userId, organizationId: owner.organizationId },
				starterWorkflow(catalog),
			);
	return {
		...result,
		starterWorkflowId: starter?.id ?? null,
		addedExamples: await addExampleWorkflows(db, catalog, owner.organizationId),
	};
}
