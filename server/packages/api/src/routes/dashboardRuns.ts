import { agentGraphRuns, agentGraphs } from "@arcnem-vision/db/schema";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	getRunsQuerySchema,
	type RunItem,
	type RunReviewResponse,
	reviewRunInputSchema,
} from "@arcnem-vision/shared";
import type { S3Client } from "bun";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
	refuseOtherOrganization,
	requireDashboardOrganizationContext,
} from "@/lib/dashboard-auth";
import {
	readId,
	readValidatedBody,
	readValidatedInput,
} from "@/lib/request-validation";
import { findFailingRunIds } from "@/lib/run-results/failing-workflows";
import {
	findEqualFailureIds,
	findRunLines,
} from "@/lib/run-results/list-results";
import { reviewRun } from "@/lib/run-results/review-run";
import type { HonoServerContext } from "@/types/serverContext";

const PAGE_SIZE = 20;

export const dashboardRunsRouter = new Hono<HonoServerContext>({
	strict: false,
});

const runColumns = {
	id: agentGraphRuns.id,
	agentGraphId: agentGraphRuns.agentGraphId,
	status: agentGraphRuns.status,
	error: agentGraphRuns.error,
	startedAt: agentGraphRuns.startedAt,
	finishedAt: agentGraphRuns.finishedAt,
	workflowName: agentGraphs.name,
};

type RunRow = Pick<
	typeof agentGraphRuns.$inferSelect,
	"id" | "agentGraphId" | "status" | "error" | "startedAt" | "finishedAt"
> & { workflowName: string };

async function toRunItems(
	db: PGDB,
	s3Client: S3Client,
	organizationId: string,
	rows: RunRow[],
): Promise<RunItem[]> {
	const lines = await findRunLines(
		db,
		s3Client,
		organizationId,
		rows.map((row) => row.id),
	);
	return rows.flatMap((row) => {
		const line = lines.get(row.id);
		// The run was deleted between the two queries.
		if (!line) return [];
		const {
			state,
			review,
			answer,
			question,
			reason,
			advice,
			document,
			documentCount,
		} = line;
		return {
			...row,
			startedAt: row.startedAt.toISOString(),
			finishedAt: row.finishedAt?.toISOString() ?? null,
			state,
			review,
			answer,
			question,
			reason,
			advice,
			document,
			documentCount,
		};
	});
}

dashboardRunsRouter.get("/dashboard/runs", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const refused = refuseOtherOrganization(c, access.context.organizationId);
	if (refused) return refused;

	const workflowId = c.req.query("workflowId");
	const reason = c.req.query("reason");
	const parsed = readValidatedInput(getRunsQuerySchema, {
		workflowId,
		// Both together name one line of equal failures on the overview.
		failures: reason ? { workflowId, reason } : undefined,
		failingWorkflowId: c.req.query("failingWorkflow") || undefined,
		cursor: c.req.query("cursor") ?? undefined,
		limit: c.req.query("limit")
			? Number.parseInt(c.req.query("limit") ?? "", 10)
			: undefined,
	});
	if (!parsed.ok) {
		return c.json({ message: parsed.message }, 400);
	}

	const db = c.get("dbClient");
	const limit = parsed.data.limit ?? PAGE_SIZE;
	const inOrganization = eq(
		agentGraphs.organizationId,
		access.context.organizationId,
	);
	const { failures, failingWorkflowId } = parsed.data;
	const { organizationId } = access.context;
	const failureIds = failures
		? await findEqualFailureIds(db, organizationId, failures)
		: failingWorkflowId
			? await findFailingRunIds(db, organizationId, failingWorkflowId)
			: null;
	// The page starts after the cursor's run in the order of the list. Ids alone
	// do not follow the start times.
	const cursorRun = parsed.data.cursor
		? db
				.select({ startedAt: agentGraphRuns.startedAt, id: agentGraphRuns.id })
				.from(agentGraphRuns)
				.innerJoin(agentGraphs, eq(agentGraphRuns.agentGraphId, agentGraphs.id))
				.where(and(inOrganization, eq(agentGraphRuns.id, parsed.data.cursor)))
		: undefined;

	const rows = await db
		.select(runColumns)
		.from(agentGraphRuns)
		.innerJoin(agentGraphs, eq(agentGraphRuns.agentGraphId, agentGraphs.id))
		.where(
			and(
				inOrganization,
				parsed.data.workflowId
					? eq(agentGraphRuns.agentGraphId, parsed.data.workflowId)
					: undefined,
				failureIds ? inArray(agentGraphRuns.id, failureIds) : undefined,
				cursorRun
					? sql`(${agentGraphRuns.startedAt}, ${agentGraphRuns.id}) < ${cursorRun}`
					: undefined,
			),
		)
		.orderBy(desc(agentGraphRuns.startedAt), desc(agentGraphRuns.id))
		.limit(limit + 1);

	const hasMore = rows.length > limit;
	const pageRows = hasMore ? rows.slice(0, limit) : rows;

	return c.json({
		runs: await toRunItems(
			db,
			c.get("s3Client"),
			access.context.organizationId,
			pageRows,
		),
		nextCursor: hasMore ? (pageRows[pageRows.length - 1]?.id ?? null) : null,
	});
});

dashboardRunsRouter.get("/dashboard/runs/:id", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const requested = readId(c, "runId", c.req.param("id"));
	if (!requested.ok) return requested.response;

	const db = c.get("dbClient");
	const [row] = await db
		.select(runColumns)
		.from(agentGraphRuns)
		.innerJoin(agentGraphs, eq(agentGraphRuns.agentGraphId, agentGraphs.id))
		.where(
			and(
				eq(agentGraphRuns.id, requested.id),
				eq(agentGraphs.organizationId, access.context.organizationId),
			),
		)
		.limit(1);

	if (!row) {
		return c.json(null);
	}

	const [run = null] = await toRunItems(
		db,
		c.get("s3Client"),
		access.context.organizationId,
		[row],
	);
	return c.json(run);
});

// A member says whether the answer of a run is right. PUT says so, and DELETE
// takes it back, whoever said it. Both can be repeated.
dashboardRunsRouter.on(
	["PUT", "DELETE"],
	"/dashboard/runs/:id/review",
	async (c) => {
		const access = await requireDashboardOrganizationContext(c);
		if (!access.ok) return access.response;
		const requested = readId(c, "runId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const input =
			c.req.method === "PUT"
				? await readValidatedBody(c, reviewRunInputSchema)
				: { ok: true as const, data: null };
		if (!input.ok) return input.response;

		const { organizationId, session } = access.context;
		const outcome = await reviewRun(c.get("dbClient"), {
			organizationId,
			runId: requested.id,
			userId: session.userId,
			review: input.data,
		});
		if (outcome.status === "not_found") {
			return c.json({ message: "Run not found" }, 404);
		}
		if (outcome.status === "refused") {
			return c.json({ message: outcome.message }, outcome.code);
		}
		return c.json({ review: outcome.review } satisfies RunReviewResponse);
	},
);

dashboardRunsRouter.get("/dashboard/runs/:id/steps", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) {
		return access.response;
	}

	const requested = readId(c, "runId", c.req.param("id"));
	if (!requested.ok) return requested.response;

	const db = c.get("dbClient");
	const [run] = await db
		.select({
			initialState: agentGraphRuns.initialState,
			finalState: agentGraphRuns.finalState,
			error: agentGraphRuns.error,
		})
		.from(agentGraphRuns)
		.innerJoin(agentGraphs, eq(agentGraphRuns.agentGraphId, agentGraphs.id))
		.where(
			and(
				eq(agentGraphRuns.id, requested.id),
				eq(agentGraphs.organizationId, access.context.organizationId),
			),
		)
		.limit(1);

	if (!run) {
		return c.json({
			steps: [],
			initialState: null,
			finalState: null,
			error: null,
		});
	}

	const steps = await db.query.agentGraphRunSteps.findMany({
		where: (row, { eq }) => eq(row.runId, requested.id),
		orderBy: (row, { asc }) => [asc(row.stepOrder)],
	});

	return c.json({
		steps: steps.map((step) => ({
			id: step.id,
			nodeKey: step.nodeKey,
			stepOrder: step.stepOrder,
			stateDelta: step.stateDelta,
			startedAt: new Date(step.startedAt).toISOString(),
			finishedAt: step.finishedAt
				? new Date(step.finishedAt).toISOString()
				: null,
		})),
		initialState: run.initialState,
		finalState: run.finalState,
		error: run.error,
	});
});
