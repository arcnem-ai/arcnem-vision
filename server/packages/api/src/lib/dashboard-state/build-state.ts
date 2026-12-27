import {
	type DashboardData,
	parseWorkflowTemplateSnapshot,
} from "@arcnem-vision/shared";
import type { Context } from "hono";
import type { HonoServerContext } from "@/types/serverContext";
import { getDashboardSessionContext } from "../dashboard-auth";
import { buildDashboardAuthPayload } from "./auth-payload";
import {
	loadCatalogModels,
	loadCatalogTools,
	loadDashboardCatalog,
	toDashboardCatalog,
} from "./catalog";
import {
	loadDashboardAPIKeys,
	loadDashboardProjects,
	loadDashboardWorkflows,
	loadDashboardWorkflowTemplates,
} from "./queries";
import {
	countNodeTypes,
	mapPersistedWorkflowNode,
	mapTemplateSummaryFromSnapshot,
} from "./serializers";

function countByProjectId(rows: Array<{ projectId: string }>) {
	const counts = new Map<string, number>();
	for (const { projectId } of rows) {
		counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
	}
	return counts;
}

// The fields that workflow keys and service keys share.
function mapAPIKey(
	apiKey: Awaited<ReturnType<typeof loadDashboardAPIKeys>>[number],
) {
	return {
		id: apiKey.id,
		projectId: apiKey.projectId,
		name: apiKey.name,
		start: apiKey.start,
		prefix: apiKey.prefix,
		enabled: apiKey.enabled,
		createdAt: apiKey.createdAt.toISOString(),
		updatedAt: apiKey.updatedAt.toISOString(),
		lastRequest: apiKey.lastRequest?.toISOString() ?? null,
		expiresAt: apiKey.expiresAt?.toISOString() ?? null,
		requestCount: apiKey.requestCount,
		rateLimitEnabled: apiKey.rateLimitEnabled,
		rateLimitMax: apiKey.rateLimitMax,
		rateLimitTimeWindow: apiKey.rateLimitTimeWindow,
	};
}

export async function buildDashboardState(
	c: Context<HonoServerContext>,
	includeArchived: boolean,
): Promise<DashboardData> {
	const db = c.get("dbClient");
	const context = await getDashboardSessionContext(c);
	const organizationOptions = context.organizations.map((organization) => ({
		id: organization.organizationId,
		name: organization.name,
		slug: organization.slug,
		role: organization.role,
	}));
	const auth = buildDashboardAuthPayload(context);
	const nothing = {
		auth,
		organizations: organizationOptions,
		organization: null,
		projects: [],
		workflowApiKeys: [],
		serviceApiKeys: [],
		workflows: [],
		workflowTemplates: [],
	};

	if (!context.session) {
		return { ...nothing, modelCatalog: [], toolCatalog: [] };
	}

	const organization = organizationOptions.find(
		({ id }) => id === context.organizationId,
	);
	if (!organization) {
		const { modelCatalog, toolCatalog } = await loadDashboardCatalog(db);
		return { ...nothing, modelCatalog, toolCatalog };
	}

	const organizationId = organization.id;
	const [
		modelRows,
		toolRows,
		projectRows,
		keyRows,
		workflowRows,
		templateRows,
	] = await Promise.all([
		loadCatalogModels(db),
		loadCatalogTools(db),
		loadDashboardProjects(db, organizationId, includeArchived),
		loadDashboardAPIKeys(db, organizationId, includeArchived),
		loadDashboardWorkflows(db, organizationId, includeArchived),
		loadDashboardWorkflowTemplates(db, organizationId, includeArchived),
	]);
	const { modelCatalog, modelLabelById, toolCatalog, toolOptionById } =
		toDashboardCatalog(modelRows, toolRows);
	const workflowKeyRows = keyRows.filter((key) => key.kind === "workflow");
	const serviceKeyRows = keyRows.filter((key) => key.kind === "service");

	const workflowApiKeyCountByProjectId = countByProjectId(workflowKeyRows);
	const serviceApiKeyCountByProjectId = countByProjectId(serviceKeyRows);

	const attachedWorkflowKeyCountByWorkflowId = new Map<string, number>();
	for (const apiKey of workflowKeyRows) {
		if (!apiKey.agentGraphId) {
			continue;
		}

		attachedWorkflowKeyCountByWorkflowId.set(
			apiKey.agentGraphId,
			(attachedWorkflowKeyCountByWorkflowId.get(apiKey.agentGraphId) ?? 0) + 1,
		);
	}

	return {
		auth,
		organizations: organizationOptions,
		organization: {
			id: organization.id,
			name: organization.name,
			slug: organization.slug,
		},
		projects: projectRows.map((project) => ({
			...project,
			archivedAt: project.archivedAt?.toISOString() ?? null,
			workflowApiKeyCount: workflowApiKeyCountByProjectId.get(project.id) ?? 0,
			serviceApiKeyCount: serviceApiKeyCountByProjectId.get(project.id) ?? 0,
		})),
		workflowApiKeys: workflowKeyRows.map((apiKey) => ({
			...mapAPIKey(apiKey),
			kind: "workflow" as const,
			agentGraphId: apiKey.agentGraphId ?? "",
			workflowName: apiKey.agentGraphs?.name ?? null,
			workflowArchivedAt: apiKey.agentGraphs?.archivedAt?.toISOString() ?? null,
		})),
		serviceApiKeys: serviceKeyRows.map((apiKey) => ({
			...mapAPIKey(apiKey),
			kind: "service" as const,
		})),
		workflows: workflowRows.map((workflow) => {
			const nodes = workflow.agentGraphNodes.map((node, index) =>
				mapPersistedWorkflowNode(node, index),
			);
			const templateSnapshot = workflow.agentGraphTemplateVersions
				? parseWorkflowTemplateSnapshot(
						workflow.agentGraphTemplateVersions.snapshot,
					)
				: null;

			return {
				id: workflow.id,
				name: workflow.name,
				description: workflow.description,
				archivedAt: workflow.archivedAt?.toISOString() ?? null,
				entryNode: workflow.entryNode,
				attachedWorkflowKeyCount:
					attachedWorkflowKeyCountByWorkflowId.get(workflow.id) ?? 0,
				template:
					workflow.agentGraphTemplateId &&
					workflow.agentGraphTemplateVersions &&
					templateSnapshot
						? {
								id: workflow.agentGraphTemplateId,
								name: templateSnapshot.name,
								version: workflow.agentGraphTemplateVersions.version,
							}
						: null,
				nodeTypeCounts: countNodeTypes(nodes),
				nodes,
				edges: workflow.agentGraphEdges.map((edge) => ({
					id: edge.id,
					fromNode: edge.fromNode,
					toNode: edge.toNode,
				})),
			};
		}),
		workflowTemplates: templateRows
			.flatMap((template) => {
				const snapshot = template.currentVersion
					? parseWorkflowTemplateSnapshot(template.currentVersion.snapshot)
					: null;
				if (!snapshot || !template.currentVersion) {
					return [];
				}

				return [
					mapTemplateSummaryFromSnapshot({
						templateId: template.id,
						versionId: template.currentVersion.id,
						version: template.currentVersion.version,
						archivedAt: template.archivedAt?.toISOString() ?? null,
						snapshot,
						visibility: template.visibility,
						canEdit: template.organizationId === organizationId,
						startedWorkflowCount: template.agentGraphs.length,
						modelLabelById,
						toolOptionById,
					}),
				];
			})
			.sort((left, right) => left.name.localeCompare(right.name)),
		modelCatalog,
		toolCatalog,
	};
}
