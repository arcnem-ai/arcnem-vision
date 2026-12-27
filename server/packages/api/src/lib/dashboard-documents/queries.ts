import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import type { DocumentNeighbors } from "@arcnem-vision/shared";
import { and, asc, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { latestDocumentDescription } from "@/lib/document-descriptions";
import { topLevelDocumentCondition } from "./access";
import type {
	DashboardDocumentFilters,
	DashboardDocumentPage,
	DashboardDocumentPageFilters,
	DashboardIssuedUpload,
	DashboardProjectUploadTarget,
} from "./types";

const { documents, organizations, presignedUploads, projects } = schema;

export async function findDashboardProjectUploadTarget(
	dbClient: PGDB,
	projectId: string,
): Promise<DashboardProjectUploadTarget | null> {
	const [uploadTarget] = await dbClient
		.select({
			organizationId: projects.organizationId,
			organizationSlug: organizations.slug,
			projectId: projects.id,
			projectSlug: projects.slug,
		})
		.from(projects)
		.innerJoin(organizations, eq(projects.organizationId, organizations.id))
		.where(eq(projects.id, projectId))
		.limit(1);

	return uploadTarget ?? null;
}

export async function findIssuedDashboardUpload(
	dbClient: PGDB,
	objectKey: string,
): Promise<DashboardIssuedUpload | null> {
	const [upload] = await dbClient
		.select({
			id: presignedUploads.id,
			bucket: presignedUploads.bucket,
			objectKey: presignedUploads.objectKey,
			organizationId: presignedUploads.organizationId,
			projectId: presignedUploads.projectId,
			apiKeyId: presignedUploads.apiKeyId,
			fileName: presignedUploads.fileName,
			visibility: presignedUploads.visibility,
		})
		.from(presignedUploads)
		.where(
			and(
				eq(presignedUploads.objectKey, objectKey),
				eq(presignedUploads.status, "issued"),
			),
		)
		.limit(1);

	return upload ?? null;
}

function listConditions(filters: DashboardDocumentFilters) {
	const conditions = [
		eq(documents.organizationId, filters.organizationId),
		topLevelDocumentCondition,
	];
	if (filters.projectId) {
		conditions.push(eq(documents.projectId, filters.projectId));
	}
	if (filters.dashboardUploadsOnly) {
		conditions.push(isNull(documents.apiKeyId));
	} else if (filters.apiKeyId) {
		conditions.push(eq(documents.apiKeyId, filters.apiKeyId));
	}
	return conditions;
}

export async function listDashboardDocumentPage(
	dbClient: PGDB,
	filters: DashboardDocumentPageFilters,
): Promise<DashboardDocumentPage> {
	const conditions = listConditions(filters);
	if (filters.cursor) {
		conditions.push(lt(documents.id, filters.cursor));
	}

	const latestDescription = latestDocumentDescription(dbClient);
	const rows = await dbClient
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
		})
		.from(documents)
		.leftJoinLateral(latestDescription, sql`true`)
		.where(and(...conditions))
		.orderBy(desc(documents.id))
		.limit(filters.limit + 1);

	const hasMore = rows.length > filters.limit;
	const pageRows = hasMore ? rows.slice(0, filters.limit) : rows;

	return {
		rows: pageRows,
		nextCursor: hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null,
	};
}

/** The place of a document in the list that these filters give. */
export async function findDashboardDocumentNeighbors(
	dbClient: PGDB,
	documentId: string,
	filters: DashboardDocumentFilters,
): Promise<DocumentNeighbors> {
	const inList = and(...listConditions(filters));
	const [newer, older, counts] = await Promise.all([
		dbClient
			.select({ id: documents.id })
			.from(documents)
			.where(and(inList, gt(documents.id, documentId)))
			.orderBy(asc(documents.id))
			.limit(1),
		dbClient
			.select({ id: documents.id })
			.from(documents)
			.where(and(inList, lt(documents.id, documentId)))
			.orderBy(desc(documents.id))
			.limit(1),
		dbClient
			.select({
				total: sql<number>`count(*)::int`,
				place: sql<number>`count(*) FILTER (WHERE ${documents.id} >= ${documentId})::int`,
				isInList: sql<boolean>`coalesce(bool_or(${documents.id} = ${documentId}), false)`,
			})
			.from(documents)
			.where(inList),
	]);
	const { total = 0, place = 0, isInList = false } = counts[0] ?? {};
	return {
		previousId: newer[0]?.id ?? null,
		nextId: older[0]?.id ?? null,
		position: isInList ? place : null,
		total,
	};
}
