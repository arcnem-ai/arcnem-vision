import {
	type EqualFailures,
	type ReviewRunInput,
	runItemSchema,
	runStepsResponseSchema,
	runsResponseSchema,
	workflowAgreementsResponseSchema,
} from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import { fetchDashboardAPI, fetchOfOrganization } from "@/lib/api-server";
import { saveReview } from "./save-review";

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

/** Says whether the answer of a run is right, or takes that back with null. */
export const reviewRun = createServerFn({ method: "POST" })
	.validator((input: { runId: string; review: ReviewRunInput | null }) => input)
	.handler(({ data }) => saveReview(data));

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

/** Null when the session has another organization than the page. */
export const getWorkflowAgreements = createServerFn({ method: "GET" })
	.validator((input: { organizationId?: string }) => input)
	.handler(async ({ data }) =>
		fetchOfOrganization(
			data.organizationId,
			"/dashboard/workflows/agreement",
			new URLSearchParams(),
			{
				method: "GET",
				fallbackErrorMessage: "Failed to load how often people agreed.",
			},
			workflowAgreementsResponseSchema,
		),
	);
