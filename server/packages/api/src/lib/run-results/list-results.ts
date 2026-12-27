import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	formatResultsCursor,
	idInput,
	type ResultLine,
	type ResultState,
	type ResultsCursor,
	type ResultsResponse,
} from "@arcnem-vision/shared";
import type { S3Client } from "bun";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getImageLink } from "@/lib/dashboard-documents";
import { describeFailure } from "./failure";
import { describeReview, findAnswer, type ResultNode } from "./line";
import {
	CONDITION_NEXT_PREFIX,
	placedRuns,
	type ReviewCause,
} from "./review-rule";

const { agentGraphNodes, agentGraphRunSteps, agentGraphRuns, documents } =
	schema;

type PlacedRun = {
	id: string;
	workflow_id: string;
	workflow_name: string;
	started_at: string;
	finished_at: string | null;
	error: string | null;
	document_ids: unknown;
	cause: ReviewCause["cause"] | null;
	cause_key: string | null;
	cause_question: string | null;
	state: ResultState;
	needs_person: boolean;
};

const toISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`);

// First what needs a person, then the latest. The count is of the whole list.
async function findPage(
	db: PGDB,
	organizationId: string,
	cursor: ResultsCursor | undefined,
	limit: number,
) {
	const afterCursor = cursor
		? sql`WHERE (placed.needs_person, placed.started_at, placed.id) < (
			SELECT ${cursor.needsPerson}::boolean, run.started_at, run.id
			FROM agent_graph_runs run
			JOIN agent_graphs graph ON graph.id = run.agent_graph_id
			WHERE run.id = ${cursor.runId} AND graph.organization_id = ${organizationId}
		)`
		: sql``;
	const query = sql`
		WITH placed AS MATERIALIZED (${placedRuns(organizationId)}),
		page AS (
			SELECT placed.* FROM placed ${afterCursor}
			ORDER BY placed.needs_person DESC, placed.started_at DESC, placed.id DESC
			LIMIT ${limit + 1}
		)
		SELECT
			(SELECT count(*)::int FROM placed WHERE needs_person) AS count,
			(
				SELECT jsonb_agg(
					to_jsonb(page) || jsonb_build_object(
						'started_at', to_char(page.started_at, ${toISO}),
						'finished_at', to_char(page.finished_at, ${toISO})
					)
					ORDER BY page.needs_person DESC, page.started_at DESC, page.id DESC
				) FROM page
			) AS runs`;
	// Compiling this query takes longer than it saves.
	const { rows } = await db.transaction(async (tx) => {
		await tx.execute(sql`SET LOCAL jit = off`);
		return tx.execute<{ count: number; runs: PlacedRun[] | null }>(query);
	});
	return { count: rows[0]?.count ?? 0, runs: rows[0]?.runs ?? [] };
}

// Only the parts of the final states that a line can show. A whole state can
// hold megabytes of OCR and segmentation results.
function findOutputs(db: PGDB, runIds: string[]) {
	return db
		.select({
			runId: agentGraphRuns.id,
			outputs: sql<Record<string, unknown> | null>`(
				SELECT jsonb_object_agg(entry.key, entry.value)
				FROM jsonb_each(CASE
					WHEN jsonb_typeof(${agentGraphRuns.finalState}) = 'object'
					THEN ${agentGraphRuns.finalState} ELSE '{}'::jsonb
				END) entry
				WHERE starts_with(entry.key, ${CONDITION_NEXT_PREFIX}) OR entry.key IN (
					SELECT node.output_key FROM agent_graph_nodes node
					WHERE node.agent_graph_id = ${agentGraphRuns.agentGraphId}
						AND node.node_type <> 'tool'
				)
			)`,
		})
		.from(agentGraphRuns)
		.where(inArray(agentGraphRuns.id, runIds));
}

function findSteps(db: PGDB, runIds: string[]) {
	return db
		.select({
			runId: agentGraphRunSteps.runId,
			nodeKey: agentGraphRunSteps.nodeKey,
			finishedAt: agentGraphRunSteps.finishedAt,
			failed: sql<boolean>`${agentGraphRuns.status} = 'failed'
				AND coalesce(jsonb_exists(${agentGraphRunSteps.stateDelta}, 'error'), false)`,
		})
		.from(agentGraphRunSteps)
		.innerJoin(agentGraphRuns, eq(agentGraphRuns.id, agentGraphRunSteps.runId))
		.where(inArray(agentGraphRunSteps.runId, runIds))
		.orderBy(asc(agentGraphRunSteps.stepOrder));
}

function findNodes(db: PGDB, workflowIds: string[]) {
	return db
		.select({
			workflowId: agentGraphNodes.agentGraphId,
			nodeKey: agentGraphNodes.nodeKey,
			nodeType: agentGraphNodes.nodeType,
			outputKey: agentGraphNodes.outputKey,
			config: agentGraphNodes.config,
		})
		.from(agentGraphNodes)
		.where(inArray(agentGraphNodes.agentGraphId, workflowIds))
		.orderBy(asc(agentGraphNodes.id));
}

// A state can name any document, so only the organization's own are shown.
function findDocuments(db: PGDB, organizationId: string, ids: string[]) {
	if (ids.length === 0) return Promise.resolve([]);
	return db
		.select({
			id: documents.id,
			objectKey: documents.objectKey,
			contentType: documents.contentType,
			projectId: documents.projectId,
		})
		.from(documents)
		.where(
			and(
				eq(documents.organizationId, organizationId),
				inArray(documents.id, ids),
			),
		);
}

const isId = (value: unknown): value is string =>
	idInput("documentId").safeParse(value).success;

function documentIdsOf(run: PlacedRun) {
	return Array.isArray(run.document_ids) ? run.document_ids.filter(isId) : [];
}

function groupBy<Row>(rows: Row[], keyOf: (row: Row) => string) {
	const groups = new Map<string, Row[]>();
	for (const row of rows) {
		const group = groups.get(keyOf(row));
		if (group) group.push(row);
		else groups.set(keyOf(row), [row]);
	}
	return groups;
}

export async function listResults(
	db: PGDB,
	s3Client: S3Client,
	{
		organizationId,
		cursor,
		limit,
	}: { organizationId: string; cursor?: ResultsCursor; limit: number },
): Promise<ResultsResponse> {
	const { count, runs } = await findPage(db, organizationId, cursor, limit);
	const page = runs.slice(0, limit);
	const last = page.at(-1);
	if (!last) {
		return { results: [], needsPersonCount: count, nextCursor: null };
	}

	const runIds = page.map((run) => run.id);
	const [outputs, steps, nodes, documentRows] = await Promise.all([
		findOutputs(db, runIds),
		findSteps(db, runIds),
		findNodes(db, [...new Set(page.map((run) => run.workflow_id))]),
		findDocuments(db, organizationId, [
			...new Set(page.flatMap((run) => documentIdsOf(run).slice(0, 1))),
		]),
	]);
	const outputsByRun = new Map(outputs.map((row) => [row.runId, row.outputs]));
	const stepsByRun = groupBy(steps, (step) => step.runId);
	const nodesByWorkflow = groupBy(nodes, (node) => node.workflowId);
	const documentsById = new Map(documentRows.map((row) => [row.id, row]));

	const results = page.map((run): ResultLine => {
		const documentIds = documentIdsOf(run);
		const document = documentsById.get((documentIds[0] ?? "").toLowerCase());
		return {
			runId: run.id,
			workflowId: run.workflow_id,
			workflowName: run.workflow_name,
			state: run.state,
			needsPerson: run.needs_person,
			...describeRun(
				run,
				nodesByWorkflow.get(run.workflow_id) ?? [],
				outputsByRun.get(run.id) ?? {},
				stepsByRun.get(run.id) ?? [],
			),
			startedAt: run.started_at,
			finishedAt: run.finished_at,
			document: document
				? {
						...document,
						thumbnailUrl: getImageLink(document.objectKey, s3Client),
					}
				: null,
			documentCount: documentIds.length,
		};
	});

	return {
		results,
		needsPersonCount: count,
		nextCursor:
			runs.length > limit
				? formatResultsCursor({
						needsPerson: last.needs_person,
						runId: last.id,
					})
				: null,
	};
}

type Step = Awaited<ReturnType<typeof findSteps>>[number];

function describeRun(
	run: PlacedRun,
	nodes: ResultNode[],
	outputs: Record<string, unknown>,
	steps: Step[],
): Pick<
	ResultLine,
	"answer" | "question" | "confidence" | "reason" | "failedNodeKey"
> {
	const nothing = {
		answer: null,
		question: null,
		confidence: null,
		reason: null,
		failedNodeKey: null,
	};
	if (run.state === "running") return nothing;
	if (run.state === "failed") {
		// A run that was cut off has no failed step, only one that never ended.
		const latestFirst = [...steps].reverse();
		const stopped =
			latestFirst.find((step) => step.failed) ??
			latestFirst.find((step) => !step.finishedAt);
		const failure = describeFailure(run.error, stopped?.nodeKey ?? null);
		return {
			...nothing,
			reason: failure.reason,
			failedNodeKey: failure.nodeKey,
		};
	}

	const ran = steps.map((step) => step.nodeKey);
	if (run.cause && run.cause_key !== null) {
		const review = describeReview(
			{ cause: run.cause, key: run.cause_key, question: run.cause_question },
			nodes,
			outputs,
			ran,
		);
		return { ...nothing, ...review.answer, reason: review.reason };
	}
	return { ...nothing, ...findAnswer(nodes, outputs, ran) };
}
