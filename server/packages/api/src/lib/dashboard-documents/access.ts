import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import type { S3Client } from "bun";
import { eq, sql } from "drizzle-orm";
import type { Context as HonoContext } from "hono";
import { getDashboardSessionContext } from "@/lib/dashboard-auth";
import { latestDocumentDescription } from "@/lib/document-descriptions";
import type { HonoServerContext } from "@/types/serverContext";
import { toDocumentItem } from "./presenters";
import type {
	DashboardDocumentAccessResolution,
	DashboardDocumentItem,
	DashboardDocumentOrganization,
	DashboardDocumentRefusal,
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
			visibility: documents.visibility,
		})
		.from(documents)
		.where(eq(documents.id, documentId))
		.limit(1);

	return document ?? null;
}

const notFound = { status: 404, message: "Document not found" } as const;
const notAvailable = {
	status: 403,
	message: "documentId is not available for this session",
} as const;

export async function resolveAccessibleDashboardDocument(
	c: HonoContext<HonoServerContext>,
	documentId: string,
): Promise<DashboardDocumentAccessResolution> {
	const document = await findDashboardDocumentOrganization(c, documentId);
	if (!document) return notFound;
	if (!(await hasDashboardOrganizationAccess(c, document.organizationId))) {
		return notAvailable;
	}
	return { document };
}

async function findDocumentRow(db: PGDB, documentId: string) {
	const latestDescription = latestDocumentDescription(db);
	const [row] = await db
		.select({
			id: documents.id,
			objectKey: documents.objectKey,
			fileName: documents.fileName,
			contentType: documents.contentType,
			sizeBytes: documents.sizeBytes,
			createdAt: documents.createdAt,
			description: latestDescription.text,
			projectId: documents.projectId,
			apiKeyId: documents.apiKeyId,
			organizationId: documents.organizationId,
			isTopLevel: sql<boolean>`${topLevelDocumentCondition}`,
		})
		.from(documents)
		.leftJoinLateral(latestDescription, sql`true`)
		.where(eq(documents.id, documentId))
		.limit(1);
	return row;
}

/** The document for its own page, in one read, when the session may see it. */
export async function resolveDashboardDocumentItem(
	c: HonoContext<HonoServerContext>,
	documentId: string,
): Promise<
	| { item: DashboardDocumentItem; organizationId: string }
	| DashboardDocumentRefusal
> {
	const row = await findDocumentRow(c.get("dbClient"), documentId);
	if (!row) return notFound;
	if (!(await hasDashboardOrganizationAccess(c, row.organizationId))) {
		return notAvailable;
	}
	if (!row.isTopLevel) return notFound;
	return {
		item: toDocumentItem(row, c.get("s3Client")),
		organizationId: row.organizationId,
	};
}

/** For a caller that has checked the access to the organization. */
export async function findOrganizationDocumentItem(
	db: PGDB,
	s3Client: S3Client,
	input: { documentId: string; organizationId: string },
): Promise<DashboardDocumentItem | null> {
	const row = await findDocumentRow(db, input.documentId);
	return row?.isTopLevel && row.organizationId === input.organizationId
		? toDocumentItem(row, s3Client)
		: null;
}
