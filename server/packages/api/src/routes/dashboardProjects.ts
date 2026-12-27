import { schema } from "@arcnem-vision/db";
import {
	createProjectInputSchema,
	createServiceApiKeyInputSchema,
	createWorkflowApiKeyInputSchema,
	DEFAULT_SERVICE_API_KEY_PERMISSIONS,
	DEFAULT_WORKFLOW_API_KEY_PERMISSIONS,
	type GeneratedServiceAPIKey,
	type GeneratedWorkflowAPIKey,
	setProjectArchivedInputSchema,
	updateServiceApiKeyInputSchema,
	updateWorkflowApiKeyInputSchema,
} from "@arcnem-vision/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { requireDashboardOrganizationContext } from "@/lib/dashboard-auth";
import {
	createUniqueSlug,
	generatePlainAPIKey,
	getAPIKeyPrefix,
	getAPIKeyStart,
	hashAPIKey,
} from "@/lib/management-utils";
import { readDisplayName, readValidatedBody } from "@/lib/request-validation";
import type { HonoServerContext } from "@/types/serverContext";

export const dashboardProjectsRouter = new Hono<HonoServerContext>({
	strict: false,
});

async function workflowExists(
	db: HonoServerContext["Variables"]["dbClient"],
	organizationId: string,
	agentGraphId: string,
	options?: {
		includeArchived?: boolean;
	},
) {
	const workflow = await db.query.agentGraphs.findFirst({
		where: (row, { and, eq, isNull }) => {
			const baseCondition = and(
				eq(row.id, agentGraphId),
				eq(row.organizationId, organizationId),
			);

			return options?.includeArchived === true
				? baseCondition
				: and(baseCondition, isNull(row.archivedAt));
		},
		columns: { id: true },
	});

	return Boolean(workflow);
}

dashboardProjectsRouter.post("/dashboard/projects", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const parsed = await readValidatedBody(c, createProjectInputSchema);
	if (!parsed.ok) {
		return parsed.response;
	}

	const named = readDisplayName(c, "Project name", parsed.data.name);
	if (!named.ok) {
		return named.response;
	}
	const { name } = named;

	const db = c.get("dbClient");
	const existingProjects = await db.query.projects.findMany({
		where: (row, { eq }) =>
			eq(row.organizationId, access.context.organizationId),
		columns: {
			slug: true,
		},
	});
	const slug = createUniqueSlug(
		name,
		existingProjects.map((project) => project.slug),
	);

	const [project] = await db
		.insert(schema.projects)
		.values({
			name,
			slug,
			organizationId: access.context.organizationId,
		})
		.returning({
			id: schema.projects.id,
			name: schema.projects.name,
			slug: schema.projects.slug,
		});

	if (!project) {
		return c.json({ message: "Failed to create project." }, 500);
	}

	return c.json(project);
});

dashboardProjectsRouter.post("/dashboard/projects/archive", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const parsed = await readValidatedBody(c, setProjectArchivedInputSchema);
	if (!parsed.ok) {
		return parsed.response;
	}

	const db = c.get("dbClient");
	const project = await db.query.projects.findFirst({
		where: (row, { and, eq }) =>
			and(
				eq(row.id, parsed.data.projectId),
				eq(row.organizationId, access.context.organizationId),
			),
		columns: {
			id: true,
			name: true,
			archivedAt: true,
		},
	});
	if (!project) {
		return c.json({ message: "Project not found in your organization." }, 404);
	}

	const timestamp = parsed.data.archived
		? (project.archivedAt ?? new Date())
		: null;

	const [updatedProject] = await db
		.update(schema.projects)
		.set({
			archivedAt: timestamp,
			updatedAt: new Date(),
		})
		.where(eq(schema.projects.id, parsed.data.projectId))
		.returning({
			id: schema.projects.id,
			name: schema.projects.name,
			archivedAt: schema.projects.archivedAt,
		});

	if (!updatedProject) {
		return c.json({ message: "Failed to update project archive state." }, 500);
	}

	return c.json({
		id: updatedProject.id,
		name: updatedProject.name,
		archivedAt: updatedProject.archivedAt?.toISOString() ?? null,
	});
});

dashboardProjectsRouter.post("/dashboard/workflow-api-keys", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const parsed = await readValidatedBody(c, createWorkflowApiKeyInputSchema);
	if (!parsed.ok) {
		return parsed.response;
	}

	const named = readDisplayName(c, "API key name", parsed.data.name);
	if (!named.ok) {
		return named.response;
	}

	const db = c.get("dbClient");
	const project = await db.query.projects.findFirst({
		where: (row, { and, eq, isNull }) =>
			and(
				eq(row.id, parsed.data.projectId),
				eq(row.organizationId, access.context.organizationId),
				isNull(row.archivedAt),
			),
		columns: { id: true },
	});
	if (!project) {
		return c.json(
			{ message: "Active project not found in your organization." },
			404,
		);
	}
	if (
		!(await workflowExists(
			db,
			access.context.organizationId,
			parsed.data.agentGraphId,
		))
	) {
		return c.json({ message: "Workflow not found in your organization." }, 404);
	}

	const rawKey = generatePlainAPIKey();
	const hashedKey = await hashAPIKey(rawKey);
	const prefix = getAPIKeyPrefix(rawKey);
	const start = getAPIKeyStart(rawKey);
	const [apiKey] = await db
		.insert(schema.apikeys)
		.values({
			name: named.name,
			start,
			prefix,
			key: hashedKey,
			userId: access.context.session.userId,
			organizationId: access.context.organizationId,
			projectId: project.id,
			agentGraphId: parsed.data.agentGraphId,
			kind: "workflow",
			enabled: true,
			rateLimitEnabled: true,
			rateLimitTimeWindow: 86_400_000,
			rateLimitMax: 10_000,
			requestCount: 0,
			permissions: JSON.stringify(DEFAULT_WORKFLOW_API_KEY_PERMISSIONS),
			metadata: JSON.stringify({ source: "dashboard" }),
		})
		.returning({
			id: schema.apikeys.id,
			name: schema.apikeys.name,
			start: schema.apikeys.start,
			prefix: schema.apikeys.prefix,
		});
	if (!apiKey) {
		return c.json({ message: "Failed to create workflow API key." }, 500);
	}

	const response: GeneratedWorkflowAPIKey = {
		id: apiKey.id,
		name: apiKey.name,
		value: rawKey,
		start: apiKey.start,
		prefix: apiKey.prefix,
	};
	return c.json(response);
});

dashboardProjectsRouter.post(
	"/dashboard/workflow-api-keys/update",
	async (c) => {
		const access = await requireDashboardOrganizationContext(c);
		if (!access.ok) {
			return access.response;
		}

		const parsed = await readValidatedBody(c, updateWorkflowApiKeyInputSchema);
		if (!parsed.ok) {
			return parsed.response;
		}

		const named = readDisplayName(c, "API key name", parsed.data.name);
		if (!named.ok) {
			return named.response;
		}

		const db = c.get("dbClient");
		const apiKey = await db.query.apikeys.findFirst({
			where: (row, { and, eq }) =>
				and(
					eq(row.id, parsed.data.apiKeyId),
					eq(row.organizationId, access.context.organizationId),
					eq(row.kind, "workflow"),
				),
			columns: { id: true, projectId: true, agentGraphId: true },
		});
		if (!apiKey) {
			return c.json(
				{ message: "Workflow API key not found in your organization." },
				404,
			);
		}

		const project = await db.query.projects.findFirst({
			where: (row, { and, eq }) =>
				and(
					eq(row.id, apiKey.projectId),
					eq(row.organizationId, access.context.organizationId),
				),
			columns: { id: true, archivedAt: true },
		});
		if (!project) {
			return c.json(
				{ message: "Project not found in your organization." },
				404,
			);
		}
		if (project.archivedAt) {
			return c.json(
				{
					message: "Restore the project before editing its workflow API keys.",
				},
				409,
			);
		}
		if (
			!(await workflowExists(
				db,
				access.context.organizationId,
				parsed.data.agentGraphId,
				{
					includeArchived: apiKey.agentGraphId === parsed.data.agentGraphId,
				},
			))
		) {
			return c.json(
				{ message: "Workflow not found in your organization." },
				404,
			);
		}

		const [updatedKey] = await db
			.update(schema.apikeys)
			.set({
				name: named.name,
				enabled: parsed.data.enabled,
				agentGraphId: parsed.data.agentGraphId,
				updatedAt: new Date(),
			})
			.where(eq(schema.apikeys.id, parsed.data.apiKeyId))
			.returning({
				id: schema.apikeys.id,
				enabled: schema.apikeys.enabled,
				name: schema.apikeys.name,
			});
		if (!updatedKey) {
			return c.json({ message: "Failed to update workflow API key." }, 500);
		}

		return c.json(updatedKey);
	},
);

dashboardProjectsRouter.post("/dashboard/service-api-keys", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const parsed = await readValidatedBody(c, createServiceApiKeyInputSchema);
	if (!parsed.ok) {
		return parsed.response;
	}

	const named = readDisplayName(c, "API key name", parsed.data.name);
	if (!named.ok) {
		return named.response;
	}

	const db = c.get("dbClient");
	const project = await db.query.projects.findFirst({
		where: (row, { and, eq, isNull }) =>
			and(
				eq(row.id, parsed.data.projectId),
				eq(row.organizationId, access.context.organizationId),
				isNull(row.archivedAt),
			),
		columns: {
			id: true,
		},
	});
	if (!project) {
		return c.json(
			{ message: "Active project not found in your organization." },
			404,
		);
	}

	const rawKey = generatePlainAPIKey();
	const hashedKey = await hashAPIKey(rawKey);
	const prefix = getAPIKeyPrefix(rawKey);
	const start = getAPIKeyStart(rawKey);
	const [apiKey] = await db
		.insert(schema.apikeys)
		.values({
			name: named.name,
			start,
			prefix,
			key: hashedKey,
			userId: access.context.session.userId,
			organizationId: access.context.organizationId,
			projectId: project.id,
			agentGraphId: null,
			kind: "service",
			enabled: true,
			rateLimitEnabled: true,
			rateLimitTimeWindow: 86_400_000,
			rateLimitMax: 10_000,
			requestCount: 0,
			permissions: JSON.stringify(DEFAULT_SERVICE_API_KEY_PERMISSIONS),
			metadata: JSON.stringify({ source: "dashboard" }),
		})
		.returning({
			id: schema.apikeys.id,
			name: schema.apikeys.name,
			start: schema.apikeys.start,
			prefix: schema.apikeys.prefix,
		});
	if (!apiKey) {
		return c.json({ message: "Failed to create service API key." }, 500);
	}

	const response: GeneratedServiceAPIKey = {
		id: apiKey.id,
		name: apiKey.name,
		value: rawKey,
		start: apiKey.start,
		prefix: apiKey.prefix,
	};
	return c.json(response);
});

dashboardProjectsRouter.post(
	"/dashboard/service-api-keys/update",
	async (c) => {
		const access = await requireDashboardOrganizationContext(c);
		if (!access.ok) {
			return access.response;
		}

		const parsed = await readValidatedBody(c, updateServiceApiKeyInputSchema);
		if (!parsed.ok) {
			return parsed.response;
		}

		const named = readDisplayName(c, "API key name", parsed.data.name);
		if (!named.ok) {
			return named.response;
		}

		const db = c.get("dbClient");
		const apiKey = await db.query.apikeys.findFirst({
			where: (row, { and, eq }) =>
				and(
					eq(row.id, parsed.data.apiKeyId),
					eq(row.organizationId, access.context.organizationId),
					eq(row.kind, "service"),
				),
			columns: { id: true, projectId: true },
		});
		if (!apiKey) {
			return c.json(
				{ message: "Service API key not found in your organization." },
				404,
			);
		}

		const project = await db.query.projects.findFirst({
			where: (row, { and, eq }) =>
				and(
					eq(row.id, apiKey.projectId),
					eq(row.organizationId, access.context.organizationId),
				),
			columns: { id: true, archivedAt: true },
		});
		if (!project) {
			return c.json(
				{ message: "Project not found in your organization." },
				404,
			);
		}
		if (project.archivedAt) {
			return c.json(
				{ message: "Restore the project before editing its service API keys." },
				409,
			);
		}

		const [updatedKey] = await db
			.update(schema.apikeys)
			.set({
				name: named.name,
				enabled: parsed.data.enabled,
				updatedAt: new Date(),
			})
			.where(eq(schema.apikeys.id, parsed.data.apiKeyId))
			.returning({
				id: schema.apikeys.id,
				enabled: schema.apikeys.enabled,
				name: schema.apikeys.name,
			});
		if (!updatedKey) {
			return c.json({ message: "Failed to update service API key." }, 500);
		}

		return c.json(updatedKey);
	},
);
