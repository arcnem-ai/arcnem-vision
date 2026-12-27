import type { S3Client } from "bun";
import { documentName } from "@/lib/run-results/labels";
import type {
	DashboardDocumentItem,
	DashboardOCRResultItem,
	DashboardSegmentedResultItem,
	DocumentOCRRow,
	DocumentRow,
	DocumentSegmentationRow,
} from "./types";

const PRESIGN_GET_EXPIRES_IN_SECONDS = 60 * 5;
// A link is given out again until its last minute, so a browser that shows the
// image already does not load it again, and a new page has time to load it.
const LINK_REUSE_MS = (PRESIGN_GET_EXPIRES_IN_SECONDS - 60) * 1000;

// Oldest link first, because every link is reused for the same time.
const recentLinks = new Map<string, { url: string; reuseUntil: number }>();

export function getImageLink(objectKey: string, s3Client: S3Client): string {
	const now = Date.now();
	for (const [key, link] of recentLinks) {
		if (link.reuseUntil > now) break;
		recentLinks.delete(key);
	}

	const recent = recentLinks.get(objectKey);
	if (recent) return recent.url;

	const url = s3Client.presign(objectKey, {
		method: "GET",
		expiresIn: PRESIGN_GET_EXPIRES_IN_SECONDS,
	});
	recentLinks.set(objectKey, { url, reuseUntil: now + LINK_REUSE_MS });
	return url;
}

export function toDocumentItem(
	row: DocumentRow,
	s3Client: S3Client,
): DashboardDocumentItem {
	return {
		id: row.id,
		objectKey: row.objectKey,
		name: documentName(row),
		contentType: row.contentType,
		sizeBytes: Number(row.sizeBytes),
		createdAt:
			row.createdAt instanceof Date
				? row.createdAt.toISOString()
				: row.createdAt,
		description: row.description,
		projectId: row.projectId,
		apiKeyId: row.apiKeyId,
		thumbnailUrl: getImageLink(row.objectKey, s3Client),
	};
}

export function toSegmentedResultItem(
	row: DocumentSegmentationRow,
	s3Client: S3Client,
): DashboardSegmentedResultItem {
	return {
		segmentationId: row.segmentationId,
		segmentationCreatedAt:
			row.segmentationCreatedAt instanceof Date
				? row.segmentationCreatedAt.toISOString()
				: row.segmentationCreatedAt,
		modelLabel: row.modelLabel,
		prompt: row.prompt,
		document: toDocumentItem(row, s3Client),
	};
}

export function toOCRResultItem(row: DocumentOCRRow): DashboardOCRResultItem {
	return {
		ocrResultId: row.ocrResultId,
		ocrCreatedAt:
			row.ocrCreatedAt instanceof Date
				? row.ocrCreatedAt.toISOString()
				: row.ocrCreatedAt,
		modelLabel: row.modelLabel,
		text: row.text,
		avgConfidence: row.avgConfidence == null ? null : Number(row.avgConfidence),
		result: row.result,
	};
}
