import type { WorkflowTemplateSnapshot } from "@arcnem-vision/shared";
import { eq } from "drizzle-orm";
import type { PGDB } from "./client/getDB";
import * as schema from "./schema";

type DatabaseTransaction = Parameters<Parameters<PGDB["transaction"]>[0]>[0];

export function buildNodeConfig(node: {
	x: number;
	y: number;
	config?: Record<string, unknown>;
}) {
	const baseConfig =
		node.config &&
		typeof node.config === "object" &&
		!Array.isArray(node.config)
			? node.config
			: {};

	return {
		...baseConfig,
		uiPosition: {
			x: node.x,
			y: node.y,
		},
	};
}

export async function insertWorkflowGraphFromSnapshot(
	tx: DatabaseTransaction,
	input: {
		workflowId: string;
		snapshot: WorkflowTemplateSnapshot;
	},
) {
	if (input.snapshot.nodes.length > 0) {
		const insertedNodes = await tx
			.insert(schema.agentGraphNodes)
			.values(
				input.snapshot.nodes.map((node) => ({
					nodeKey: node.nodeKey,
					nodeType: node.nodeType,
					inputKey: node.inputKey,
					outputKey: node.outputKey,
					modelId: node.modelId,
					config: buildNodeConfig(node),
					agentGraphId: input.workflowId,
				})),
			)
			.returning({
				id: schema.agentGraphNodes.id,
				nodeKey: schema.agentGraphNodes.nodeKey,
			});

		const nodeIdByKey = new Map(
			insertedNodes.map((node) => [node.nodeKey, node.id]),
		);
		const nodeToolRows = input.snapshot.nodes.flatMap((node) => {
			const nodeId = nodeIdByKey.get(node.nodeKey);
			if (!nodeId) return [];
			return node.toolIds.map((toolId) => ({
				agentGraphNodeId: nodeId,
				toolId,
			}));
		});
		if (nodeToolRows.length > 0) {
			await tx.insert(schema.agentGraphNodeTools).values(nodeToolRows);
		}
	}

	if (input.snapshot.edges.length > 0) {
		await tx.insert(schema.agentGraphEdges).values(
			input.snapshot.edges.map((edge) => ({
				fromNode: edge.fromNode,
				toNode: edge.toNode,
				agentGraphId: input.workflowId,
			})),
		);
	}
}

// Creates a template whose first version is the snapshot.
export async function insertWorkflowTemplate(
	tx: DatabaseTransaction,
	input: {
		organizationId: string;
		visibility: string;
		snapshot: WorkflowTemplateSnapshot;
	},
) {
	const [template] = await tx
		.insert(schema.agentGraphTemplates)
		.values({
			visibility: input.visibility,
			organizationId: input.organizationId,
		})
		.returning({ id: schema.agentGraphTemplates.id });
	if (!template) throw new Error("Failed to create workflow template.");
	const [version] = await tx
		.insert(schema.agentGraphTemplateVersions)
		.values({
			agentGraphTemplateId: template.id,
			version: 1,
			snapshot: input.snapshot,
		})
		.returning({ id: schema.agentGraphTemplateVersions.id });
	if (!version) throw new Error("Failed to create workflow template version.");
	await tx
		.update(schema.agentGraphTemplates)
		.set({ currentVersionId: version.id })
		.where(eq(schema.agentGraphTemplates.id, template.id));
	return { id: template.id, versionId: version.id };
}
