import { schema } from "@arcnem-vision/db";
import { and, eq, sql } from "drizzle-orm";
import type { Context as HonoContext } from "hono";
import { getDashboardSessionContext } from "@/lib/dashboard-auth";
import { latestDocumentDescription } from "@/lib/document-descriptions";
import type { HonoServerContext } from "@/types/serverContext";
import { toDocumentItem } from "./presenters";
import type {
	DashboardDocumentAccessResolution,
	DashboardDocumentItem,
	DashboardDocumentOrganization,
	DashboardOrganizationResolution,
} from "./types";

const { documents } = schema;

export const topLevelDocumentCondition = sql`NOT EXISTS (
	SELECT 1
	FROM document_segmentations ds_hidden
	WHERE ds_hidden.segmented_document_id = ${documents.id}
)`;

// The session keeps its active organization after the member is removed, so
// access follows the organization that the membership lookup resolves.
export async function hasDashboardOrganizationAccess(
	c: HonoContext<HonoServerContext>,
	organizationId: string,
) {
	const sessionContext = await getDashboardSessionContext(c);
	return sessionContext.organizationId === organizationId;
}

export async function resolveDashboardOrganizationId(
	c: HonoContext<HonoServerContext>,
): Promise<DashboardOrganizationResolution> {
	const sessionContext = await getDashboardSessionContext(c);

	if (!sessionContext.session) {
		return { status: 401, message: "Unauthorized" };
	}

	if (sessionContext.organizationId) {
		return { organizationId: sessionContext.organizationId };
	}

	return {
		status: 400,
		message: "organizationId is required when no organization is available",
	};
}

export async function findDashboardDocumentOrganization(
	c: HonoContext<HonoServerContext>,
	documentId: string,
): Promise<DashboardDocumentOrganization | null> {
	const dbClient = c.get("dbClient");
	const [document] = await dbClient
		.select({
			id: documents.id,
			organizationId: documents.organizationId,
		})
		.from(documents)
		.where(eq(documents.id, documentId))
		.limit(1);

	return document ?? null;
}

export async function resolveAccessibleDashboardDocument(
	c: HonoContext<HonoServerContext>,
	documentId: string,
): Promise<DashboardDocumentAccessResolution> {
	const document = await findDashboardDocumentOrganization(c, documentId);
	if (!document) {
		return {
			status: 404,
			message: "Document not found",
		};
	}

	if (!(await hasDashboardOrganizationAccess(c, document.organizationId))) {
		return {
			status: 403,
			message: "documentId is not available for this session",
		};
	}

	return { document };
}

export async function findDashboardDocumentById(
	c: HonoContext<HonoServerContext>,
	documentId: string,
): Promise<DashboardDocumentItem | null> {
	const dbClient = c.get("dbClient");
	const latestDescription = latestDocumentDescription(dbClient);
	const [targetDocument] = await dbClient
		.select({
			id: documents.id,
			objectKey: documents.objectKey,
			contentType: documents.contentType,
			sizeBytes: documents.sizeBytes,
			createdAt: documents.createdAt,
			description: latestDescription.text,
			projectId: documents.projectId,
			apiKeyId: documents.apiKeyId,
			organizationId: documents.organizationId,
		})
		.from(documents)
		.leftJoinLateral(latestDescription, sql`true`)
		.where(and(eq(documents.id, documentId), topLevelDocumentCondition))
		.limit(1);

	if (!targetDocument) {
		return null;
	}

	if (
		!(await hasDashboardOrganizationAccess(c, targetDocument.organizationId))
	) {
		return null;
	}

	return toDocumentItem(
		{
			...targetDocument,
			distance: null,
		},
		c.get("s3Client"),
	);
}
