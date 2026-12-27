import {
	failingWorkflowsResponseSchema,
	type ResultList,
	resultsResponseSchema,
	runFailedAgainResponseSchema,
} from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import type { DocumentsResponse } from "@/features/documents/types";
import type { Overview } from "@/features/overview/types";
import { fetchDashboardAPI } from "@/lib/api-server";

const READ_LIMIT = 8;

const failure = {
	method: "GET",
	fallbackErrorMessage: "Failed to load the overview.",
} as const;

function getResults(list: ResultList, limit: number, since?: string) {
	const params = new URLSearchParams({ list, limit: String(limit) });
	if (since) params.set("since", since);
	return fetchDashboardAPI(
		`/dashboard/results?${params}`,
		failure,
		resultsResponseSchema,
	);
}

export const getOverview = createServerFn({ method: "GET" })
	.validator((input: { startOfToday: string; needsLimit: number }) => input)
	.handler(async ({ data }): Promise<Overview> => {
		const [{ workflows: failing }, needsPerson, readToday] = await Promise.all([
			fetchDashboardAPI(
				"/dashboard/failing-workflows",
				failure,
				failingWorkflowsResponseSchema,
			),
			getResults("needs_person", data.needsLimit),
			getResults("read", READ_LIMIT, data.startOfToday),
		]);
		if (readToday.count > 0) {
			return {
				failing,
				needsPerson,
				read: readToday,
				isReadToday: true,
				hasPictures: true,
			};
		}

		// A quiet day shows what was read last.
		const read = await getResults("read", READ_LIMIT);
		const hasPictures =
			read.count > 0 ||
			(
				await fetchDashboardAPI<DocumentsResponse>(
					"/dashboard/documents?limit=1",
					failure,
				)
			).documents.length > 0;
		return { failing, needsPerson, read, isReadToday: false, hasPictures };
	});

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
