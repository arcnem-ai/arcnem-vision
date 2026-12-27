import type { PGDB } from "@arcnem-vision/db/server";
import {
	type DocumentFindings,
	type Finding,
	findingSchema,
} from "@arcnem-vision/shared";
import { sql } from "drizzle-orm";

const MAX_RESULTS = 50;

type FindingsRow = {
	source: DocumentFindings["source"];
	id: string;
	runId: string | null;
	modelLabel: string | null;
	createdAt: Date | string;
	stored: unknown;
};

export function readStoredFindings(stored: unknown): Finding[] | null {
	return findingSchema.array().safeParse(stored).data ?? null;
}

function toDocumentFindings(row: FindingsRow): DocumentFindings {
	const { stored, createdAt, ...result } = row;
	return {
		...result,
		findings: readStoredFindings(stored),
		createdAt: new Date(createdAt).toISOString(),
	};
}

/** What the models found in a document and where, newest first. */
export async function listDocumentFindings(
	db: PGDB,
	input: { documentId: string; runId?: string },
): Promise<DocumentFindings[]> {
	const ofRun = (column: string) =>
		input.runId ? sql`AND ${sql.raw(column)} = ${input.runId}` : sql``;
	const { rows } = await db.execute<FindingsRow>(sql`
		SELECT
			'segmentation' AS source,
			ds.id,
			ds.agent_graph_run_id AS "runId",
			CONCAT(m.provider, '/', m.name) AS "modelLabel",
			ds.created_at AT TIME ZONE 'UTC' AS "createdAt",
			ds.findings AS stored
		FROM document_segmentations ds
		INNER JOIN models m ON m.id = ds.model_id
		WHERE ds.source_document_id = ${input.documentId}
			${ofRun("ds.agent_graph_run_id")}
		UNION ALL
		SELECT
			'ocr',
			dor.id,
			dor.agent_graph_run_id,
			CONCAT(m.provider, '/', m.name),
			dor.created_at AT TIME ZONE 'UTC',
			dor.findings
		FROM document_ocr_results dor
		INNER JOIN models m ON m.id = dor.model_id
		WHERE dor.document_id = ${input.documentId}
			${ofRun("dor.agent_graph_run_id")}
		ORDER BY "createdAt" DESC, id DESC
		LIMIT ${MAX_RESULTS}
	`);
	return rows.map(toDocumentFindings);
}
