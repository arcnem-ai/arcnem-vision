import { runFailedAgainResponseSchema } from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import { fetchDashboardAPI } from "@/lib/api-server";
import { fetchOverview, type OverviewInput } from "./fetch-overview";

export const getOverview = createServerFn({ method: "GET" })
	.validator((input: OverviewInput) => input)
	.handler(({ data }) => fetchOverview(data));

/** Runs the newest failed runs of a failing workflow again. */
export const runFailedAgain = createServerFn({ method: "POST" })
	.validator((input: { workflowId: string; count: number }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/failing-workflows/${encodeURIComponent(data.workflowId)}/run-again`,
			{
				method: "POST",
				body: { count: data.count },
				fallbackErrorMessage: "The runs could not start.",
			},
			runFailedAgainResponseSchema,
		),
	);
