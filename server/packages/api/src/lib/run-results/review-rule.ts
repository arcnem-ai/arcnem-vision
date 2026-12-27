import { sql } from "drizzle-orm";
import { ACTIVE_RUN_STATUSES } from "@/lib/run-status";

// The state of a run on the overview. Nothing stores "needs review"; it follows
// from what the agents already record. A completed run needs review when one of
// these is true:
//
// 1. gate: a condition node ended the run (`__condition_next:<node>` is END), so
//    the steps after it did not run.
// 2. uncertain: a decision is less than 80% sure of its answer. 80% is the
//    threshold of the Image Quality Gate, the only one that our workflows set.
//    When a condition of the workflow reads the answer, the workflow has its own
//    threshold and rule 1 applies instead.
// 3. verdict: a worker's structured output has a `finding_type` or `result_type`
//    that asks for a person or for a better picture.
//
// Only the latest run of a workflow on the same documents can need a person: a
// newer one replaces its failure or its doubt. Its state stays what it was. And
// only a run of the last 14 days can: older ones stay in the list of runs.
//
// A person ends that with "Looks right" or "Wrong", a row in
// agent_graph_run_reviews. The state stays needs_review, and the row belongs to
// that run alone, so a newer run can need a person again. A run that is done can
// have a review too: a sure answer can be wrong.

export const NEEDS_PERSON_DAYS = 14;
export const SURE_ENOUGH = 0.8;
export const CONDITION_NEXT_PREFIX = "__condition_next:";
export const VERDICT_FIELDS = ["finding_type", "result_type"] as const;
export const REVIEW_VERDICTS = [
	"manual_review_required",
	"needs_better_image",
] as const;

export type ReviewCause = {
	cause: "gate" | "uncertain" | "verdict";
	// The key in the run's final state, and for a decision its question.
	key: string;
	question: string | null;
};

const textList = (values: Iterable<string>) =>
	sql.join(
		[...values].map((value) => sql`${value}`),
		sql`, `,
	);

const objectOrEmpty = (value: ReturnType<typeof sql>) =>
	sql`CASE WHEN jsonb_typeof(${value}) = 'object' THEN ${value} ELSE '{}'::jsonb END`;

// A caller can write a value of any type into the state. A failed cast would fail
// the list of the whole organization.
const numberOrNull = (value: ReturnType<typeof sql>) =>
	sql`CASE WHEN jsonb_typeof(${value}) = 'number' THEN (${value})::float8 END`;

// A worker's structured output is stored as JSON text.
const structured = sql`CASE
	WHEN jsonb_typeof(entry.value) = 'object' THEN entry.value
	WHEN jsonb_typeof(entry.value) = 'string' AND pg_input_is_valid(entry.value #>> '{}', 'jsonb')
		THEN (entry.value #>> '{}')::jsonb
END`;

// How sure a decision is of its answer. Keep it the same as sureness() in line.ts.
const sureness = sql`CASE answer.value ->> 'type'
	WHEN 'predicate' THEN greatest(
		${numberOrNull(sql`answer.value -> 'probability'`)},
		1 - ${numberOrNull(sql`answer.value -> 'probability'`)}
	)
	WHEN 'choice' THEN coalesce(
		${numberOrNull(sql`answer.value -> 'confidence'`)},
		${numberOrNull(sql`answer.value -> 'probabilities' -> (answer.value ->> 'choice')`)}
	)
	WHEN 'score' THEN ${numberOrNull(sql`answer.value -> 'confidence'`)}
END`;

// The first cause for a review of the run in `run`, or no row. It reads only what
// the workflow's own nodes wrote: a state can hold megabytes of raw tool results.
const reviewCause = sql`
	SELECT
		CASE
			WHEN gate.stopped THEN 'gate'
			WHEN uncertain.question IS NOT NULL THEN 'uncertain'
			ELSE 'verdict'
		END AS cause,
		entry.key,
		uncertain.question
	FROM (
		SELECT state.key, state.value
		FROM jsonb_each(${objectOrEmpty(sql`run.final_state`)}) state
		WHERE starts_with(state.key, ${CONDITION_NEXT_PREFIX})
			OR state.key = ANY (run.output_keys)
		OFFSET 0
	) entry
	CROSS JOIN LATERAL (
		SELECT starts_with(entry.key, ${CONDITION_NEXT_PREFIX}) AND entry.value = '"END"' AS stopped
	) gate
	LEFT JOIN LATERAL (
		SELECT answer.key AS question
		FROM jsonb_each(${objectOrEmpty(sql`entry.value`)}) answer
		WHERE jsonb_typeof(answer.value) = 'object'
			AND ${sureness} < ${SURE_ENOUGH}::float8
			AND entry.key || '.' || answer.key <> ALL (run.gated_answers)
		ORDER BY ${sureness}, answer.key
		LIMIT 1
	) uncertain ON true
	CROSS JOIN LATERAL (SELECT ${structured} AS value) output
	WHERE run.status = 'completed' AND run.can_need_review AND (
		gate.stopped
		OR uncertain.question IS NOT NULL
		OR ${sql.join(
			VERDICT_FIELDS.map(
				(field) =>
					sql`output.value ->> ${field} IN (${textList(REVIEW_VERDICTS)})`,
			),
			sql` OR `,
		)}
	)
	ORDER BY 1, entry.key
	LIMIT 1`;

// The agents and the API name a run's documents in its first state. The scope
// comes first: the API resolved it, and a caller can write the other keys.
export const documentIds = sql`coalesce(
	run.initial_state #> '{scope,documentIds}',
	run.initial_state -> 'document_ids',
	jsonb_build_array(run.initial_state ->> 'document_id')
)`;

// The same expression as the index agent_graph_runs_document_id_idx.
export const firstDocumentId = sql`coalesce(
	run.initial_state #>> '{scope,documentIds,0}',
	run.initial_state ->> 'document_id'
)`;

// The start of the period to read, or null for every run. Leaving older runs out
// changes no answer: only a newer run can replace one.
type Since = ReturnType<typeof sql> | null;

// The organization's runs with what the rule needs to know of their workflow: the
// keys its nodes write, the answers that its conditions read, and whether any node
// can cause a review at all. Opening the states is most of the work, so OFFSET 0
// makes PostgreSQL apply the organization and the other filters first.
const organizationRuns = (
	organizationId: string,
	{
		since,
		documentIds,
		runIds,
	}: { since?: Since; documentIds?: string[]; runIds?: string[] },
) => sql`
	SELECT run.*, workflow.name AS workflow_name, workflow.output_keys,
		workflow.gated_answers, workflow.can_need_review
	FROM (
		SELECT
			graph.id,
			graph.name,
			coalesce(array_agg(node.output_key) FILTER (
				WHERE node.output_key IS NOT NULL AND node.node_type <> 'tool'
			), '{}') AS output_keys,
			coalesce(array_agg(
				coalesce(node.config ->> 'source_key', '') || '.' || split_part(node.config ->> 'source_path', '.', 1)
			) FILTER (
				WHERE node.node_type = 'condition' AND node.config ->> 'source_path' <> ''
			), '{}') AS gated_answers,
			coalesce(bool_or(
				node.node_type IN ('condition', 'decision')
				OR node.config::text ~ ${REVIEW_VERDICTS.join("|")}
			), false) AS can_need_review
		FROM agent_graphs graph
		LEFT JOIN agent_graph_nodes node ON node.agent_graph_id = graph.id
		WHERE graph.organization_id = ${organizationId}
		GROUP BY graph.id
	) workflow
	JOIN agent_graph_runs run ON run.agent_graph_id = workflow.id
		${since ? sql`AND run.started_at >= ${since}` : sql``}
		${documentIds ? sql`AND ${firstDocumentId} IN (${textList(documentIds)})` : sql``}
		${
			runIds
				? sql`AND run.id IN (${sql.join(
						runIds.map((id) => sql`${id}::uuid`),
						sql`, `,
					)})`
				: sql``
		}
	OFFSET 0`;

// Where a failed run stopped. One that was cut off has no failed step, only a
// step that never ended.
const stoppedNodeKey = sql`
	SELECT step.node_key
	FROM agent_graph_run_steps step
	WHERE step.run_id = line.id AND line.state = 'failed' AND (
		coalesce(jsonb_exists(step.state_delta, 'error'), false)
		OR step.finished_at IS NULL
	)
	ORDER BY coalesce(jsonb_exists(step.state_delta, 'error'), false) DESC, step.step_order DESC
	LIMIT 1`;

// Any runs, each with its state.
const withStates = (runs: ReturnType<typeof sql>) => sql`
	SELECT line.*, stopped.node_key AS stopped_node_key,
		reviewed.created_at AS reviewed_at, reviewer.name AS reviewed_by,
		reviewed.verdict, reviewed.note AS review_note, reviewed.correct_answer
	FROM (
		SELECT
			run.id,
			run.agent_graph_id AS workflow_id,
			run.workflow_name,
			run.started_at,
			run.finished_at,
			run.error,
			run.failure_reason,
			run.failure_provider,
			run.failure_key_setting,
			run.document_ids,
			review.cause,
			review.key AS cause_key,
			review.question AS cause_question,
			CASE
				WHEN run.status IN (${textList(ACTIVE_RUN_STATUSES)}) THEN 'running'
				WHEN run.status = 'failed' THEN 'failed'
				WHEN review.cause IS NOT NULL THEN 'needs_review'
				ELSE 'done'
			END AS state
		FROM (${runs}) run
		LEFT JOIN LATERAL (${reviewCause}) review ON true
	) line
	LEFT JOIN LATERAL (${stoppedNodeKey}) stopped ON true
	LEFT JOIN agent_graph_run_reviews reviewed
		ON reviewed.run_id = line.id AND reviewed.undone_at IS NULL
	LEFT JOIN users reviewer ON reviewer.id = reviewed.user_id`;

// The organization's runs that nothing newer replaces, each with its state.
export const currentRuns = (organizationId: string, since: Since) =>
	withStates(sql`
		SELECT run.*
		FROM (
			SELECT run.*, run.document_ids ->> 0 IS NULL OR row_number() OVER (
				PARTITION BY run.agent_graph_id, run.document_ids
				ORDER BY run.started_at DESC, run.id DESC
			) = 1 AS is_latest
			FROM (
				SELECT run.*, ${documentIds} AS document_ids
				FROM (${organizationRuns(organizationId, { since })}) run
			) run
		) run
		WHERE run.is_latest`);

// Every run whose first document is the given one, each with its state.
export const documentRuns = (organizationId: string, documentId: string) =>
	withStates(sql`
		SELECT run.*, ${documentIds} AS document_ids
		FROM (${organizationRuns(organizationId, { documentIds: [documentId] })}) run`);

// The given runs, each with its state.
export const runsById = (organizationId: string, runIds: string[]) =>
	withStates(sql`
		SELECT run.*, ${documentIds} AS document_ids
		FROM (${organizationRuns(organizationId, { runIds })}) run`);

// The latest run of each given document that is the first one of any run.
export const latestDocumentRuns = (organizationId: string, ids: string[]) =>
	withStates(sql`
		SELECT DISTINCT ON (${firstDocumentId}) run.*, ${documentIds} AS document_ids
		FROM (${organizationRuns(organizationId, { documentIds: ids })}) run
		ORDER BY ${firstDocumentId}, run.started_at DESC, run.id DESC`);
