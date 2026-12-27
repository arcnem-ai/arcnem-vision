import type { PGDB } from "@arcnem-vision/db/server";
import type { FailingWorkflow } from "@arcnem-vision/shared";
import { type SQL, sql } from "drizzle-orm";
import type { Inngest } from "inngest";
import {
	buildDocumentProcessUploadEventData,
	DOCUMENT_PROCESS_UPLOAD_EVENT,
} from "@/lib/document-uploads/processing-event";
import { describeFailure } from "./failure";
import { inUTC, queryRows } from "./list-results";
import { documentIds, firstDocumentId } from "./review-rule";

// A workflow is failing while its latest runs all failed: this many in a row, or
// one when the provider refuses the key. The next run that works ends that, so
// nothing is stored. The agents tell Sentry by the same rule, in
// models/agents/graphs/failing_workflow.go.
export const FAILURES_IN_A_ROW = 3;

const endedAt = (run: SQL) =>
	sql`coalesce(${run}.finished_at, ${run}.started_at)`;

// The failed runs of the organization's workflows. An archived workflow starts no
// runs, so it could never recover. in_a_row says that no run worked after it. The
// last run that worked is read once for each workflow, not for each failed run.
const failedRuns = (organizationId: string, workflowId?: string) => sql`
	SELECT run.*, workflow.name AS workflow_name,
		${documentIds} AS document_ids, ${firstDocumentId} AS first_document_id,
		${endedAt(sql`run`)} > last_worked.ended_at AS in_a_row
	FROM agent_graphs workflow
	CROSS JOIN LATERAL (
		SELECT coalesce(max(${endedAt(sql`worked`)}), '-infinity') AS ended_at
		FROM agent_graph_runs worked
		WHERE worked.agent_graph_id = workflow.id AND worked.status = 'completed'
	) last_worked
	JOIN agent_graph_runs run ON run.agent_graph_id = workflow.id AND run.status = 'failed'
	WHERE workflow.organization_id = ${organizationId}
		AND workflow.archived_at IS NULL
		${workflowId ? sql`AND workflow.id = ${workflowId}::uuid` : sql``}`;

const failedInARow = (organizationId: string, workflowId?: string) =>
	sql`SELECT run.* FROM (${failedRuns(organizationId, workflowId)}) run WHERE run.in_a_row`;

// The failed runs that "Run again" can repeat: of one picture that still exists,
// and the latest run of the workflow on that picture. So a picture that failed
// twice, or that is being read again, is there once or not. Later runs that worked
// on other pictures change nothing. Each picture is looked up once, by the index on
// the first document, so the states of the other runs that worked stay closed.
const runsToRepeat = (organizationId: string, workflowId?: string) => sql`
	SELECT failed.*, document.id AS document_id
	FROM (
		SELECT DISTINCT ON (run.agent_graph_id, run.document_ids) run.*
		FROM (${failedRuns(organizationId, workflowId)}) run
		ORDER BY run.agent_graph_id, run.document_ids, run.started_at DESC, run.id DESC
	) failed
	CROSS JOIN LATERAL (
		SELECT run.id FROM agent_graph_runs run
		WHERE run.agent_graph_id = failed.agent_graph_id
			AND ${firstDocumentId} = failed.first_document_id
			AND ${documentIds} = failed.document_ids
		ORDER BY run.started_at DESC, run.id DESC
		LIMIT 1
	) latest
	JOIN documents document ON document.organization_id = ${organizationId}
		AND document.id = CASE
			WHEN pg_input_is_valid(failed.first_document_id, 'uuid') THEN failed.first_document_id::uuid
		END
	WHERE latest.id = failed.id AND failed.document_ids ->> 1 IS NULL`;

type FailedRuns = {
	workflow_id: string;
	workflow_name: string;
	latest_run_id: string;
	run_count: number;
	since: string;
	error: string | null;
	failure_reason: string | null;
	failure_provider: string | null;
	failure_key_setting: string | null;
};

// One row for each workflow: how many of the runs it has, and the latest one.
const byWorkflow = (runs: SQL) => sql`
	SELECT DISTINCT ON (run.agent_graph_id)
		run.agent_graph_id AS workflow_id,
		run.workflow_name,
		run.id AS latest_run_id,
		(count(*) OVER workflow)::int AS run_count,
		${inUTC(sql`min(run.started_at) OVER workflow`)} AS since,
		run.error,
		run.failure_reason,
		run.failure_provider,
		run.failure_key_setting
	FROM (${runs}) run
	WINDOW workflow AS (PARTITION BY run.agent_graph_id)
	ORDER BY run.agent_graph_id, ${endedAt(sql`run`)} DESC, run.id DESC`;

const failureOf = (runs: FailedRuns) =>
	describeFailure(runs.error, null, {
		reason: runs.failure_reason,
		provider: runs.failure_provider,
		keySetting: runs.failure_key_setting,
	});

/**
 * The workflows that fail every time, and after them those that work again and
 * still have failed runs to run again.
 */
export async function listFailingWorkflows(
	db: PGDB,
	organizationId: string,
): Promise<FailingWorkflow[]> {
	const read = async (runs: SQL) =>
		new Map(
			(await queryRows<FailedRuns>(db, byWorkflow(runs))).map((row) => [
				row.workflow_id,
				row,
			]),
		);
	const inARow = await read(failedInARow(organizationId));
	const toRepeat = await read(runsToRepeat(organizationId));

	const workflows: FailingWorkflow[] = [];
	for (const id of new Set([...inARow.keys(), ...toRepeat.keys()])) {
		const latest = inARow.get(id);
		const left = toRepeat.get(id);
		const isFailing =
			latest !== undefined &&
			(latest.run_count >= FAILURES_IN_A_ROW || failureOf(latest).refusesKey);
		const shown = isFailing ? latest : left;
		if (!shown) continue;
		const failure = failureOf(shown);
		workflows.push({
			workflowId: id,
			workflowName: shown.workflow_name,
			isFailing,
			runCount: shown.run_count,
			latestRunId: shown.latest_run_id,
			since: new Date(shown.since).toISOString(),
			reason: failure.cause,
			advice: failure.advice,
			canRunAgainCount: left?.run_count ?? 0,
			// A run that worked since has already shown it.
			tryOneFirst: failure.tryOneFirst && latest !== undefined,
		});
	}
	return workflows.sort(
		(a, b) =>
			Number(b.isFailing) - Number(a.isFailing) ||
			a.since.localeCompare(b.since),
	);
}

/** The runs that the notice counts while the workflow fails. */
export async function findFailingRunIds(
	db: PGDB,
	organizationId: string,
	workflowId: string,
) {
	const rows = await queryRows<{ id: string }>(
		db,
		sql`SELECT run.id FROM (${failedInARow(organizationId, workflowId)}) run`,
	);
	return rows.map(({ id }) => id);
}

/**
 * Asks for the newest failed runs of a workflow again, as the button of one run
 * does. The agents work through them a few at a time, within the limit of the
 * organization.
 */
export async function runFailedAgain(
	db: PGDB,
	inngest: Inngest,
	input: { organizationId: string; workflowId: string; count: number },
) {
	const { organizationId, workflowId } = input;
	const runs = await queryRows<{ run_id: string; document_id: string }>(
		db,
		sql`
			SELECT run.id AS run_id, run.document_id
			FROM (${runsToRepeat(organizationId, workflowId)}) run
			ORDER BY run.started_at DESC, run.id DESC
			LIMIT ${input.count}`,
	);
	if (runs.length > 0) {
		await inngest.send(
			runs.map((run) => ({
				// A run that waits in the queue has no row yet. Inngest drops an event
				// whose ID it has seen, so a second click starts nothing twice.
				id: `run-again-${run.run_id}`,
				name: DOCUMENT_PROCESS_UPLOAD_EVENT,
				data: buildDocumentProcessUploadEventData({
					documentId: run.document_id,
					organizationId,
					agentGraphId: workflowId,
				}),
			})),
		);
	}
	return runs.length;
}
