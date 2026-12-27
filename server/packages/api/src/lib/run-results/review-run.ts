import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	createDashboardRealtimeEvent,
	DASHBOARD_REALTIME_REASON,
	type RunReview,
} from "@arcnem-vision/shared";
import { eq, type SQL, sql } from "drizzle-orm";
import {
	onlyDocumentId,
	publishDashboardRealtimeEvent,
} from "@/lib/dashboard-realtime";
import {
	type CurrentRun,
	documentIdsOf,
	queryRows,
	reviewOf,
	runAsJSON,
} from "./list-results";
import { runsById } from "./review-rule";

const { agentGraphRunReviews } = schema;

type ReviewOutcome =
	| { status: "not_found" }
	| { status: "needs_no_review" }
	| { status: "ok"; review: RunReview | null };

async function readRun(db: PGDB, runs: SQL) {
	const [row] = await queryRows<{ run: CurrentRun }>(
		db,
		sql`SELECT ${runAsJSON} AS run FROM (${runs}) run`,
	);
	return row?.run ?? null;
}

/**
 * Says that a run which needs review looks right, or takes that back. The first
 * person who agreed stays the one who did.
 */
export async function reviewRun(
	db: PGDB,
	input: {
		organizationId: string;
		runId: string;
		userId: string;
		looksRight: boolean;
	},
): Promise<ReviewOutcome> {
	const { organizationId, runId, userId, looksRight } = input;
	const thisRun = runsById(organizationId, [runId]);
	const before = await readRun(db, thisRun);
	if (!before) return { status: "not_found" };
	if (before.state !== "needs_review") {
		return looksRight
			? { status: "needs_no_review" }
			: { status: "ok", review: null };
	}

	const changed = looksRight
		? await db
				.insert(agentGraphRunReviews)
				.values({ runId, userId })
				.onConflictDoNothing({ target: agentGraphRunReviews.runId })
				.returning({ id: agentGraphRunReviews.id })
		: await db
				.delete(agentGraphRunReviews)
				.where(eq(agentGraphRunReviews.runId, runId))
				.returning({ id: agentGraphRunReviews.id });
	if (changed.length > 0) {
		await publishDashboardRealtimeEvent(
			createDashboardRealtimeEvent({
				reason: looksRight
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
