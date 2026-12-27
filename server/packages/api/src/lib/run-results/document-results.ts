import type { PGDB } from "@arcnem-vision/db/server";
import type { DocumentResult } from "@arcnem-vision/shared";
import { sql } from "drizzle-orm";
import { decidedFrom } from "./decided-from";
import { humanize } from "./labels";
import {
	type CurrentRun,
	describeRun,
	findNodes,
	findOutputs,
	findSteps,
	groupBy,
	queryRows,
	reviewOf,
	runAsJSON,
} from "./list-results";
import { documentRuns } from "./review-rule";

const MAX_RESULTS = 20;

/** The latest runs whose first document is this one, newest first. */
export async function listDocumentResults(
	db: PGDB,
	input: { documentId: string; organizationId: string },
): Promise<DocumentResult[]> {
	const rows = await queryRows<{ run: CurrentRun }>(
		db,
		sql`
			SELECT ${runAsJSON} AS run
			FROM (${documentRuns(input.organizationId, input.documentId)}) run
			ORDER BY run.started_at DESC, run.id DESC
			LIMIT ${MAX_RESULTS}`,
	);
	const runs = rows.map(({ run }) => run);
	if (runs.length === 0) return [];

	const runIds = runs.map((run) => run.id);
	const [outputs, steps, nodes] = await Promise.all([
		findOutputs(db, runIds),
		findSteps(db, runIds),
		findNodes(db, [...new Set(runs.map((run) => run.workflow_id))]),
	]);
	const outputsByRun = new Map(outputs.map((row) => [row.runId, row.outputs]));
	const stepsByRun = groupBy(steps, (step) => step.runId);
	const nodesByWorkflow = groupBy(nodes, (node) => node.workflowId);

	return runs.map((run) => {
		const runNodes = nodesByWorkflow.get(run.workflow_id) ?? [];
		const runSteps = stepsByRun.get(run.id) ?? [];
		const { found, reason, advice, failedNodeKey } = describeRun(
			run,
			runNodes,
			outputsByRun.get(run.id) ?? {},
			runSteps.map((step) => step.nodeKey),
		);
		return {
			runId: run.id,
			workflowId: run.workflow_id,
			workflowName: run.workflow_name,
			state: run.state,
			review: reviewOf(run),
			answer: found?.answer ?? null,
			question: found?.question ?? null,
			confidence: found?.confidence ?? null,
			explanation: found?.explanation ?? null,
			// "Not sure, 55%" says nothing more beside the answer and its reason.
			reason: run.cause === "uncertain" && found?.explanation ? null : reason,
			advice,
			failedNodeKey,
			decidedFrom: found ? decidedFrom(runNodes, found.nodeKey) : [],
			startedAt: new Date(run.started_at).toISOString(),
			finishedAt: run.finished_at && new Date(run.finished_at).toISOString(),
			steps: runSteps.map((step) => ({
				nodeKey: step.nodeKey,
				label: humanize(step.nodeKey),
				startedAt: step.startedAt.toISOString(),
				finishedAt: step.finishedAt?.toISOString() ?? null,
			})),
		};
	});
}
