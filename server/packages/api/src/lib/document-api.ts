import type { PGDB } from "@arcnem-vision/db/server";
import type { S3Client } from "bun";
import { sql } from "drizzle-orm";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { getAPIEnvVar } from "@/env/getAPIEnvVar";

export const PRESIGN_GET_EXPIRES_IN_SECONDS = 60 * 5;

export type APIDocumentRow = {
	id: string;
	objectKey: string;
	fileName: string | null;
	contentType: string;
	sizeBytes: number | string;
	createdAt: Date | string;
	description: string | null;
	visibility: string;
	apiKeyId?: string | null;
	distance?: number | string | null;
};

/**
 * The address in this API that opens a published document without a sign-in
 * (routes/publicDocuments.ts). Null for a document that is not published.
 */
export function getPublicDocumentURL({
	id,
	visibility,
}: Pick<APIDocumentRow, "id" | "visibility">) {
	if (visibility !== "public") return null;
	return new URL(
		`/api/public/documents/${id}`,
		getAPIEnvVar(API_ENV_VAR.BETTER_AUTH_BASE_URL),
	).toString();
}

export function toAPIDocumentItem(row: APIDocumentRow, s3Client: S3Client) {
	const downloadUrl = s3Client.presign(row.objectKey, {
		method: "GET",
		expiresIn: PRESIGN_GET_EXPIRES_IN_SECONDS,
	});

	return {
		id: row.id,
		objectKey: row.objectKey,
		fileName: row.fileName,
		contentType: row.contentType,
		sizeBytes: Number(row.sizeBytes),
		createdAt:
			row.createdAt instanceof Date
				? row.createdAt.toISOString()
				: row.createdAt,
		description: row.description,
		visibility:
			row.visibility === "private" || row.visibility === "public"
				? row.visibility
				: "org",
		apiKeyId: row.apiKeyId ?? null,
		distance: row.distance == null ? null : Number(row.distance),
		downloadUrl,
		thumbnailUrl: downloadUrl,
		publicUrl: getPublicDocumentURL(row),
	};
}

// The vector index covers every organization, so it is slow for a small scope.
// Up to this many documents are compared one by one, which is fast and exact.
// The MCP service's vector_search.go follows the same rules.
const EXACT_VECTOR_SEARCH_MAX_DOCUMENTS = 5000;
const INDEXED_VECTOR_DIMENSIONS = [768, 1536];

type SimilarityTarget = { documentId: string; distance: number };

// Similar documents are limited to the workflow key's own documents, the same
// scope as the list and read routes. Embeddings only compare within one model,
// so one model ranks all of them: CLIP, or another one when the document has no
// CLIP embedding. Each document appears once, at its closest distance.
export async function findSimilarKeyDocuments(
	db: PGDB,
	input: { documentId: string; apiKeyId: string; limit: number },
): Promise<APIDocumentRow[]> {
	const sources = await db.execute<{
		modelId: string;
		dimensions: number;
		embedding: string;
	}>(sql`
		SELECT
			source.model_id AS "modelId",
			source.embedding_dim AS "dimensions",
			source.embedding::text AS embedding
		FROM document_description_embeddings source
		JOIN document_descriptions dd ON dd.id = source.document_description_id
		JOIN models m ON m.id = source.model_id
		WHERE dd.document_id = ${input.documentId}
		ORDER BY
			(m.provider = 'REPLICATE' AND m.name = 'openai/clip') DESC,
			source.model_id,
			source.embedding_dim
	`);
	const first = sources.rows[0];
	if (!first) return [];
	const scope = await db.execute<{ documents: number }>(sql`
		SELECT count(*)::int AS documents
		FROM (
			SELECT 1 FROM documents
			WHERE api_key_id = ${input.apiKeyId}
			LIMIT ${EXACT_VECTOR_SEARCH_MAX_DOCUMENTS + 1}
		) scoped
	`);
	const useIndex =
		INDEXED_VECTOR_DIMENSIONS.includes(first.dimensions) &&
		Number(scope.rows[0]?.documents) > EXACT_VECTOR_SEARCH_MAX_DOCUMENTS;

	const closest = new Map<string, number>();
	for (const source of sources.rows) {
		if (
			source.modelId !== first.modelId ||
			source.dimensions !== first.dimensions
		) {
			continue;
		}
		const target = { ...input, ...source };
		let targets = useIndex ? await findTargetsWithIndex(db, target) : [];
		if (targets.length < input.limit) {
			targets = await findTargetsExactly(db, target);
		}
		for (const { documentId, distance } of targets) {
			const known = closest.get(documentId);
			if (known === undefined || distance < known) {
				closest.set(documentId, distance);
			}
		}
	}
	const best = [...closest]
		.map(([id, distance]) => ({ id, distance }))
		.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1))
		.slice(0, input.limit);
	if (best.length === 0) return [];

	const result = await db.execute<APIDocumentRow>(sql`
		SELECT
			d.id,
			d.object_key AS "objectKey",
			d.file_name AS "fileName",
			d.content_type AS "contentType",
			d.size_bytes AS "sizeBytes",
			d.created_at AS "createdAt",
			dd_latest.text AS description,
			d.visibility,
			d.api_key_id AS "apiKeyId"
		FROM documents d
		LEFT JOIN LATERAL (
			SELECT dd.text
			FROM document_descriptions dd
			WHERE dd.document_id = d.id
			ORDER BY dd.created_at DESC
			LIMIT 1
		) dd_latest ON TRUE
		WHERE d.id IN (${sql.join(
			best.map(({ id }) => sql`${id}`),
			sql`, `,
		)})
	`);
	const rows = new Map(result.rows.map((row) => [row.id, row]));
	return best.flatMap(({ id, distance }) => {
		const row = rows.get(id);
		return row ? [{ ...row, distance }] : [];
	});
}

type SimilaritySearch = {
	documentId: string;
	apiKeyId: string;
	limit: number;
	modelId: string;
	dimensions: number;
	embedding: string;
};

// The index is on embedding::vector(N) for rows with embedding_dim = N, so the
// query needs the same cast and a constant N. The scope is a scalar subquery
// because the planner ignores the index when it is a join, and enable_sort is off
// so that stale table statistics cannot hide the index.
async function findTargetsWithIndex(db: PGDB, search: SimilaritySearch) {
	const dimensions = sql.raw(String(search.dimensions));
	// A document can have several descriptions and so take several rows.
	const rowLimit = search.limit * 3;
	return db.transaction(async (tx) => {
		await tx.execute(sql`
			SELECT
				set_config('enable_sort', 'off', true),
				set_config('hnsw.iterative_scan', 'strict_order', true),
				set_config('hnsw.ef_search', '400', true),
				set_config('hnsw.max_scan_tuples', '4000', true)
		`);
		const result = await tx.execute<SimilarityTarget>(sql`
			SELECT dd.document_id AS "documentId", MIN(nearest.distance) AS distance
			FROM (
				SELECT
					target.document_description_id,
					target.embedding::vector(${dimensions})
						<=> ${search.embedding}::vector(${dimensions}) AS distance
				FROM document_description_embeddings target
				WHERE target.model_id = ${search.modelId}
					AND target.embedding_dim = ${dimensions}
					AND (
						SELECT TRUE
						FROM document_descriptions dd
						JOIN documents d ON d.id = dd.document_id
						WHERE dd.id = target.document_description_id
							AND d.api_key_id = ${search.apiKeyId}
							AND d.id != ${search.documentId}
					)
				ORDER BY distance
				LIMIT ${rowLimit}
			) nearest
			JOIN document_descriptions dd ON dd.id = nearest.document_description_id
			GROUP BY dd.document_id
			ORDER BY distance, dd.document_id
			LIMIT ${search.limit}
		`);
		return result.rows;
	});
}

async function findTargetsExactly(db: PGDB, search: SimilaritySearch) {
	const result = await db.execute<SimilarityTarget>(sql`
		SELECT
			dd.document_id AS "documentId",
			MIN(target.embedding <=> ${search.embedding}::vector) AS distance
		FROM documents d
		JOIN document_descriptions dd ON dd.document_id = d.id
		JOIN document_description_embeddings target
			ON target.document_description_id = dd.id
		WHERE d.api_key_id = ${search.apiKeyId}
			AND d.id != ${search.documentId}
			AND target.model_id = ${search.modelId}
			AND target.embedding_dim = ${search.dimensions}
		GROUP BY dd.document_id
		ORDER BY distance, dd.document_id
		LIMIT ${search.limit}
	`);
	return result.rows;
}
