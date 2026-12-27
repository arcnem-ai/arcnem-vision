import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type EqualFailures,
	formatResultsCursor,
	type GetResultsQuery,
	idInput,
	type LatestResult,
	type ResultLine,
	type ResultState,
	type ResultsCursor,
	type ResultsResponse,
	type RunReview,
	type RunVerdict,
} from "@arcnem-vision/shared";
import type { S3Client } from "bun";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { getImageLink } from "@/lib/dashboard-documents";
import { latestDocumentDescription } from "@/lib/document-descriptions";
import { describeFailure } from "./failure";
import { documentName } from "./labels";
import {
	describeReview,
	type FoundAnswer,
	findAnswer,
	type ResultNode,
} from "./line";
import {
	CONDITION_NEXT_PREFIX,
	currentRuns,
	latestDocumentRuns,
	NEEDS_PERSON_DAYS,
	type ReviewCause,
	runsById,
} from "./review-rule";

const { agentGraphNodes, agentGraphRunSteps, agentGraphRuns, documents } =
	schema;

export type CurrentRun = {
	id: string;
	workflow_id: string;
	workflow_name: string;
	started_at: string;
	finished_at: string | null;
	error: string | null;
	failure_reason: string | null;
	failure_provider: string | null;
	failure_key_setting: string | null;
	stopped_node_key: string | null;
	document_ids: unknown;
	cause: ReviewCause["cause"] | null;
	cause_key: string | null;
	cause_question: string | null;
	state: ResultState;
	// Set when a person said whether the answer is right.
	reviewed_at: string | null;
	reviewed_by: string | null;
	verdict: RunVerdict | null;
	review_note: string | null;
	correct_answer: string | null;
};

export const inUTC = (time: SQL) =>
	sql`to_char(${time}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const daysAgo = (days: number) =>
	sql`(now() AT TIME ZONE 'UTC') - make_interval(days => ${days}::int)`;

const fromUTC = (time: string) => sql`${time}::timestamptz AT TIME ZONE 'UTC'`;

// The times are text with microseconds, as exact as the database, so that they
// sort and compare as the times do.
export const runAsJSON = sql`to_jsonb(run) || jsonb_build_object(
	'started_at', ${inUTC(sql`run.started_at`)},
	'finished_at', ${inUTC(sql`run.finished_at`)},
	'reviewed_at', ${inUTC(sql`run.reviewed_at`)}
)`;

// Compiling these queries takes longer than it saves.
export function queryRows<Row extends Record<string, unknown>>(
	db: PGDB,
	query: SQL,
) {
	return db.transaction(async (tx) => {
		await tx.execute(sql`SET LOCAL jit = off`);
		return (await tx.execute<Row>(query)).rows;
	});
}

// A line is its latest run, and for equal failures all of them.
type Line = { run: CurrentRun; runIds: string[] };

const placeOf = ({ run }: Line): ResultsCursor => ({
	startedAt: run.started_at,
	runId: run.id,
});

// The later one first, as ORDER BY started_at DESC, id DESC.
function comparePlaces(a: ResultsCursor, b: ResultsCursor) {
	const [left, right] = [formatResultsCursor(a), formatResultsCursor(b)];
	return left < right ? 1 : left > right ? -1 : 0;
}

const failureOf = (run: CurrentRun) =>
	describeFailure(run.error, run.stopped_node_key, {
		reason: run.failure_reason,
		provider: run.failure_provider,
		keySetting: run.failure_key_setting,
	});

/** What a person said about the answer of a run, who and when. */
export const reviewOf = (run: CurrentRun): RunReview | null =>
	run.reviewed_at === null || run.verdict === null
		? null
		: {
				verdict: run.verdict,
				note: run.review_note,
				correctAnswer: run.correct_answer,
				by: run.reviewed_by,
				at: new Date(run.reviewed_at).toISOString(),
			};

const reasonOf = (run: CurrentRun) => failureOf(run).reason;

// Everything that needs a person, the latest first. Failures of one workflow
// with the same plain sentence are one line. The sentence is written here, so
// SQL joins only what has the same message and step.
async function findNeedsPerson(db: PGDB, organizationId: string) {
	const rows = await queryRows<{ run: CurrentRun; run_ids: string[] }>(
		db,
		sql`
			SELECT
				(array_agg(${runAsJSON} ORDER BY run.started_at DESC, run.id DESC))[1] AS run,
				jsonb_agg(run.id) AS run_ids
			FROM (${currentRuns(organizationId, daysAgo(NEEDS_PERSON_DAYS))}) run
			WHERE run.state IN ('failed', 'needs_review') AND run.reviewed_at IS NULL
			GROUP BY run.workflow_id, run.state, run.error, run.stopped_node_key,
				run.failure_reason, run.failure_provider, run.failure_key_setting,
				CASE WHEN run.state = 'needs_review' THEN run.id END`,
	);
	const inOrder = rows
		.map((row): Line => ({ run: row.run, runIds: row.run_ids }))
		.sort((a, b) => comparePlaces(placeOf(a), placeOf(b)));

	const lines = new Map<string, Line>();
	for (const line of inOrder) {
		const { run } = line;
		const key = JSON.stringify(
			run.state === "failed" ? [run.workflow_id, reasonOf(run)] : [run.id],
		);
		const later = lines.get(key);
		if (later) later.runIds.push(...line.runIds);
		else lines.set(key, line);
	}
	return [...lines.values()];
}

/** The runs behind one line of equal failures. */
export async function findEqualFailureIds(
	db: PGDB,
	organizationId: string,
	{ workflowId, reason }: EqualFailures,
) {
	const lines = await findNeedsPerson(db, organizationId);
	return (
		lines.find(
			({ run }) =>
				run.state === "failed" &&
				run.workflow_id === workflowId.toLowerCase() &&
				reasonOf(run) === reason,
		)?.runIds ?? []
	);
}

// The latest run of each workflow on each picture, when it is done, still works,
// or needed a review that a person finished. A run whose picture is gone, or that never had one, has nothing to show.
async function findReadPage(
	db: PGDB,
	{
		organizationId,
		since,
		cursor,
		limit,
	}: {
		organizationId: string;
		since?: string;
		cursor?: ResultsCursor;
		limit: number;
	},
) {
	const documentId = sql`run.document_ids ->> 0`;
	const rows = await queryRows<{ count: number; runs: CurrentRun[] | null }>(
		db,
		sql`
			WITH read AS MATERIALIZED (
				SELECT run.*
				FROM (${currentRuns(organizationId, since ? fromUTC(since) : null)}) run
				JOIN documents document ON document.organization_id = ${organizationId}
					AND document.id = CASE
						WHEN pg_input_is_valid(${documentId}, 'uuid') THEN (${documentId})::uuid
					END
				WHERE run.state IN ('running', 'done') OR run.reviewed_at IS NOT NULL
			),
			page AS (
				SELECT run.* FROM read run
				${cursor ? sql`WHERE (run.started_at, run.id) < (${fromUTC(cursor.startedAt)}, ${cursor.runId}::uuid)` : sql``}
				ORDER BY run.started_at DESC, run.id DESC
				LIMIT ${limit}
			)
			SELECT
				(SELECT count(*)::int FROM read) AS count,
				(
					SELECT jsonb_agg(${runAsJSON} ORDER BY run.started_at DESC, run.id DESC)
					FROM page run
				) AS runs`,
	);
	return {
		count: rows[0]?.count ?? 0,
		lines: (rows[0]?.runs ?? []).map(
			(run): Line => ({ run, runIds: [run.id] }),
		),
	};
}

// Only the parts of the final states that a line can show. A whole state can
// hold megabytes of OCR and segmentation results.
export function findOutputs(db: PGDB, runIds: string[]) {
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

export function findSteps(db: PGDB, runIds: string[]) {
	return db
		.select({
			runId: agentGraphRunSteps.runId,
			nodeKey: agentGraphRunSteps.nodeKey,
			startedAt: agentGraphRunSteps.startedAt,
			finishedAt: agentGraphRunSteps.finishedAt,
		})
		.from(agentGraphRunSteps)
		.where(inArray(agentGraphRunSteps.runId, runIds))
		.orderBy(asc(agentGraphRunSteps.stepOrder));
}

export function findNodes(db: PGDB, workflowIds: string[]) {
	return db
		.select({
			workflowId: agentGraphNodes.agentGraphId,
			nodeKey: agentGraphNodes.nodeKey,
			nodeType: agentGraphNodes.nodeType,
			inputKey: agentGraphNodes.inputKey,
			outputKey: agentGraphNodes.outputKey,
			config: agentGraphNodes.config,
			// The names are written out, because Drizzle leaves the table out of them.
			toolNames: sql<string[]>`ARRAY(
				SELECT tool.name FROM agent_graph_node_tools link
				JOIN tools tool ON tool.id = link.tool_id
				WHERE link.agent_graph_node_id = agent_graph_nodes.id
			)`,
		})
		.from(agentGraphNodes)
		.where(inArray(agentGraphNodes.agentGraphId, workflowIds))
		.orderBy(asc(agentGraphNodes.id));
}

// A state can name any document, so only the organization's own are shown.
function findDocuments(db: PGDB, organizationId: string, ids: string[]) {
	if (ids.length === 0) return Promise.resolve([]);
	const latestDescription = latestDocumentDescription(db);
	return db
		.select({
			id: documents.id,
			objectKey: documents.objectKey,
			fileName: documents.fileName,
			description: latestDescription.text,
		})
		.from(documents)
		.leftJoinLateral(latestDescription, sql`true`)
		.where(
			and(
				eq(documents.organizationId, organizationId),
				inArray(documents.id, ids),
			),
		);
}

const isId = (value: unknown): value is string =>
	idInput("documentId").safeParse(value).success;

export function documentIdsOf(run: CurrentRun) {
	return Array.isArray(run.document_ids) ? run.document_ids.filter(isId) : [];
}

export function groupBy<Row>(rows: Row[], keyOf: (row: Row) => string) {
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
		list,
		since,
		cursor,
		limit,
	}: GetResultsQuery & { organizationId: string; limit: number },
): Promise<ResultsResponse> {
	let count: number;
	let lines: Line[];
	if (list === "needs_person") {
		const all = await findNeedsPerson(db, organizationId);
		count = all.length;
		lines = cursor
			? all.filter((line) => comparePlaces(placeOf(line), cursor) > 0)
			: all;
	} else {
		({ count, lines } = await findReadPage(db, {
			organizationId,
			since,
			cursor,
			limit: limit + 1,
		}));
	}
	const page = lines.slice(0, limit);
	const last = page.at(-1);
	if (!last) return { results: [], count, nextCursor: null };

	return {
		results: await describeLines(db, s3Client, organizationId, page),
		count,
		nextCursor:
			lines.length > limit ? formatResultsCursor(placeOf(last)) : null,
	};
}

async function describeRuns(
	db: PGDB,
	s3Client: S3Client,
	organizationId: string,
	runs: SQL,
) {
	const rows = await queryRows<{ run: CurrentRun }>(
		db,
		sql`SELECT ${runAsJSON} AS run FROM (${runs}) run`,
	);
	if (rows.length === 0) return [];
	return describeLines(
		db,
		s3Client,
		organizationId,
		rows.map(({ run }) => ({ run, runIds: [run.id] })),
	);
}

/** The line of each given run, by the ID of the run. */
export async function findRunLines(
	db: PGDB,
	s3Client: S3Client,
	organizationId: string,
	runIds: string[],
) {
	if (runIds.length === 0) return new Map<string, ResultLine>();
	const lines = await describeRuns(
		db,
		s3Client,
		organizationId,
		runsById(organizationId, runIds),
	);
	return new Map(lines.map((line) => [line.runId, line]));
}

/** Each document with the line of its latest run, or null when none read it. */
export async function withLatestResults<Item extends { id: string }>(
	db: PGDB,
	s3Client: S3Client,
	organizationId: string,
	items: Item[],
): Promise<(Item & { latestResult: LatestResult | null })[]> {
	if (items.length === 0) return [];
	const lines = await describeRuns(
		db,
		s3Client,
		organizationId,
		latestDocumentRuns(
			organizationId,
			items.map((item) => item.id),
		),
	);
	const byDocument = new Map(lines.map((line) => [line.document?.id, line]));
	return items.map((item) => {
		const line = byDocument.get(item.id);
		return {
			...item,
			latestResult: line
				? {
						state: line.state,
						review: line.review,
						answer: line.answer,
						question: line.question,
					}
				: null,
		};
	});
}

async function describeLines(
	db: PGDB,
	s3Client: S3Client,
	organizationId: string,
	lines: Line[],
): Promise<ResultLine[]> {
	const runIds = lines.map(({ run }) => run.id);
	const [outputs, steps, nodes, documentRows] = await Promise.all([
		findOutputs(db, runIds),
		findSteps(db, runIds),
		findNodes(db, [...new Set(lines.map(({ run }) => run.workflow_id))]),
		findDocuments(db, organizationId, [
			...new Set(lines.flatMap(({ run }) => documentIdsOf(run).slice(0, 1))),
		]),
	]);
	const outputsByRun = new Map(outputs.map((row) => [row.runId, row.outputs]));
	const stepsByRun = groupBy(steps, (step) => step.runId);
	const nodesByWorkflow = groupBy(nodes, (node) => node.workflowId);
	const documentsById = new Map(documentRows.map((row) => [row.id, row]));

	return lines.map(({ run, runIds }): ResultLine => {
		const documentIds = documentIdsOf(run);
		const document = documentsById.get((documentIds[0] ?? "").toLowerCase());
		const { found, reason, advice, failedNodeKey } = describeRun(
			run,
			nodesByWorkflow.get(run.workflow_id) ?? [],
			outputsByRun.get(run.id) ?? {},
			(stepsByRun.get(run.id) ?? []).map((step) => step.nodeKey),
		);
		return {
			runId: run.id,
			runCount: runIds.length,
			workflowId: run.workflow_id,
			workflowName: run.workflow_name,
			state: run.state,
			review: reviewOf(run),
			answer: found?.answer ?? null,
			question: found?.question ?? null,
			confidence: found?.confidence ?? null,
			reason,
			advice,
			failedNodeKey,
			startedAt: new Date(run.started_at).toISOString(),
			finishedAt: run.finished_at && new Date(run.finished_at).toISOString(),
			document: document
				? {
						id: document.id,
						name: documentName(document),
						description: document.description,
						thumbnailUrl: getImageLink(document.objectKey, s3Client),
					}
				: null,
			documentCount: documentIds.length,
		};
	});
}

export function describeRun(
	run: CurrentRun,
	nodes: ResultNode[],
	outputs: Record<string, unknown>,
	ran: string[],
): {
	found: FoundAnswer | null;
	reason: string | null;
	advice: string | null;
	failedNodeKey: string | null;
} {
	const nothing = {
		found: null,
		reason: null,
		advice: null,
		failedNodeKey: null,
	};
	if (run.state === "running") return nothing;
	if (run.state === "failed") {
		const failure = failureOf(run);
		return {
			...nothing,
			reason: failure.reason,
			advice: failure.advice,
			failedNodeKey: failure.nodeKey,
		};
	}

	if (run.cause && run.cause_key !== null) {
		const review = describeReview(
			{ cause: run.cause, key: run.cause_key, question: run.cause_question },
			nodes,
			outputs,
			ran,
		);
		return { ...nothing, found: review.answer, reason: review.reason };
	}
	return { ...nothing, found: findAnswer(nodes, outputs, ran) };
}
