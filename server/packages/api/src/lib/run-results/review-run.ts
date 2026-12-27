import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	createDashboardRealtimeEvent,
	DASHBOARD_REALTIME_REASON,
	type RunReview,
	type reviewRunInputSchema,
} from "@arcnem-vision/shared";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import {
	onlyDocumentId,
	publishDashboardRealtimeEvent,
} from "@/lib/dashboard-realtime";
import {
	type CurrentRun,
	describeRun,
	documentIdsOf,
	findNodes,
	findOutputs,
	findSteps,
	queryRows,
	reviewOf,
	runAsJSON,
} from "./list-results";
import { runsById } from "./review-rule";

const { agentGraphRunReviews } = schema;

type ReviewOutcome =
	| { status: "not_found" }
	| { status: "refused"; code: 400 | 409; message: string }
	| { status: "ok"; review: RunReview | null };

async function readRun(db: PGDB, runs: SQL) {
	const [row] = await queryRows<{ run: CurrentRun }>(
		db,
		sql`SELECT ${runAsJSON} AS run FROM (${runs}) run`,
	);
	return row?.run ?? null;
}

// The answer that the person sees, with the step that gave it.
async function findJudged(db: PGDB, run: CurrentRun) {
	const [outputs, steps, nodes] = await Promise.all([
		findOutputs(db, [run.id]),
		findSteps(db, [run.id]),
		findNodes(db, [run.workflow_id]),
	]);
	const { found } = describeRun(
		run,
		nodes,
		outputs[0]?.outputs ?? {},
		steps.map((step) => step.nodeKey),
	);
	return found;
}

// The model of a step as the run used it: from the workflow that the run stored,
// or for an older run from what the step recorded. The workflow of today can
// have another one.
async function findModel(db: PGDB, runId: string, nodeKey: string) {
	const { rows } = await db.execute<{
		provider: string | null;
		name: string | null;
	}>(sql`
		SELECT model.value ->> 'provider' AS provider, model.value ->> 'name' AS name
		FROM (
			SELECT 1 AS place, node -> 'model' AS value
			FROM agent_graph_runs run
			CROSS JOIN LATERAL jsonb_path_query(run.graph_snapshot, '$.nodes[*]') node
			WHERE run.id = ${runId} AND node #>> '{node,node_key}' = ${nodeKey}
			UNION ALL
			SELECT 2, jsonb_build_object('provider', record.value -> 'provider', 'name', record.value -> 'model')
			FROM agent_graph_run_steps step
			CROSS JOIN LATERAL (SELECT coalesce(
				step.state_delta -> ${`__decision:${nodeKey}`}::text,
				step.state_delta -> ${`__model:${nodeKey}`}::text
			) AS value) record
			WHERE step.run_id = ${runId} AND step.node_key = ${nodeKey}
		) model
		WHERE model.value ->> 'name' IS NOT NULL
		ORDER BY model.place
		LIMIT 1`);
	return rows[0] ?? null;
}

/**
 * Says whether the answer of a run is right, or takes that back with null. The
 * first review stands until somebody takes it back, and its row stays then too.
 */
export async function reviewRun(
	db: PGDB,
	input: {
		organizationId: string;
		runId: string;
		userId: string;
		review: z.output<typeof reviewRunInputSchema> | null;
	},
): Promise<ReviewOutcome> {
	const { organizationId, runId, userId, review } = input;
	const thisRun = runsById(organizationId, [runId]);
	const before = await readRun(db, thisRun);
	if (!before) return { status: "not_found" };

	let changed: { id: string }[];
	if (review) {
		if (before.state !== "needs_review" && before.state !== "done") {
			return {
				status: "refused",
				code: 409,
				message: "Only a run that finished can have a review",
			};
		}
		const judged = await findJudged(db, before);
		const said =
			review.verdict === "wrong" ? review : { note: null, correctAnswer: null };
		if (said.correctAnswer !== null && !judged) {
			return {
				status: "refused",
				code: 400,
				message: "This run has no answer. Say in the note what is wrong.",
			};
		}
		const nodeKey = judged?.nodeKey || null;
		const model = nodeKey ? await findModel(db, runId, nodeKey) : null;
		changed = await db
			.insert(agentGraphRunReviews)
			.values({
				runId,
				userId,
				verdict: review.verdict,
				note: said.note,
				correctAnswer: said.correctAnswer,
				answer: judged?.answer,
				question: judged?.question,
				nodeKey,
				modelProvider: model?.provider,
				modelName: model?.name,
			})
			.onConflictDoNothing()
			.returning({ id: agentGraphRunReviews.id });
		if (changed.length === 0) {
			const standing = await readRun(db, thisRun);
			const isSame =
				standing?.verdict === review.verdict &&
				standing.review_note === said.note &&
				standing.correct_answer === said.correctAnswer;
			if (!isSame) {
				return {
					status: "refused",
					code: 409,
					// It can be taken back between the insert and this read.
					message: standing?.verdict
						? "This run already has a review. Take it back before you give another one."
						: "The review of this run was just taken back. Try again.",
				};
			}
		}
	} else {
		changed = await db
			.update(agentGraphRunReviews)
			.set({ undoneAt: sql`now()`, undoneByUserId: userId })
			.where(
				and(
					eq(agentGraphRunReviews.runId, runId),
					isNull(agentGraphRunReviews.undoneAt),
				),
			)
			.returning({ id: agentGraphRunReviews.id });
	}
	if (changed.length > 0) {
		await publishDashboardRealtimeEvent(
			createDashboardRealtimeEvent({
				reason: review
					? DASHBOARD_REALTIME_REASON.runReviewed
					: DASHBOARD_REALTIME_REASON.runReviewUndone,
				organizationId,
				runId,
				workflowId: before.workflow_id,
				documentId: onlyDocumentId(documentIdsOf(before)),
			}),
		);
	}
	const after = await readRun(db, thisRun);
	return { status: "ok", review: after && reviewOf(after) };
}
