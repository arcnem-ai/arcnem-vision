import {
	type EqualFailures,
	runItemSchema,
	runReviewResponseSchema,
	runStepsResponseSchema,
	runsResponseSchema,
} from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import { fetchDashboardAPI, fetchOfOrganization } from "@/lib/api-server";

/** Null when the session has another organization than the page. */
export const getAgentGraphRuns = createServerFn({ method: "GET" })
	.validator(
		(input: {
			organizationId: string;
			cursor?: string;
			limit?: number;
			/** Only the runs of this workflow. */
			workflowId?: string;
			failures?: EqualFailures;
			failingWorkflowId?: string;
		}) => input,
	)
	.handler(async ({ data }) => {
		const params = new URLSearchParams();
		if (data.cursor) params.set("cursor", data.cursor);
		if (data.workflowId) params.set("workflowId", data.workflowId);
		if (data.failures) {
			params.set("workflowId", data.failures.workflowId);
			params.set("reason", data.failures.reason);
		}
		if (data.failingWorkflowId) {
			params.set("failingWorkflow", data.failingWorkflowId);
		}
		if (typeof data.limit === "number") params.set("limit", String(data.limit));

		return fetchOfOrganization(
			data.organizationId,
			"/dashboard/runs",
			params,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to load workflow runs.",
			},
			runsResponseSchema,
		);
	});

export const getAgentGraphRun = createServerFn({ method: "GET" })
	.validator((input: { runId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/runs/${encodeURIComponent(data.runId)}`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to load workflow run.",
			},
			runItemSchema.nullable(),
		),
	);

/** Says that a run which needs review looks right, or takes that back. */
export const reviewRun = createServerFn({ method: "POST" })
	.validator((input: { runId: string; looksRight: boolean }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/runs/${encodeURIComponent(data.runId)}/review`,
			{
				method: data.looksRight ? "PUT" : "DELETE",
				fallbackErrorMessage: "The review could not be saved.",
			},
			runReviewResponseSchema,
		),
	);

export const getAgentGraphRunSteps = createServerFn({ method: "GET" })
	.validator((input: { runId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/runs/${encodeURIComponent(data.runId)}/steps`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to load workflow run steps.",
			},
			runStepsResponseSchema,
		),
	);
