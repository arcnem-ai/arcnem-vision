import {
	failingWorkflowsResponseSchema,
	overviewSchema,
	type ResultList,
	resultsResponseSchema,
} from "@arcnem-vision/shared";
import type { DocumentsResponse } from "@/features/documents/types";
import type { Overview } from "@/features/overview/types";
import {
	DashboardAPIError,
	fetchDashboardAPI,
	fetchOfOrganization,
} from "@/lib/api-server";

// Only the handler of getOverview imports this file: exported
// beside a server function, it would bring the code of the server into the browser.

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

export type OverviewInput = {
	organizationId: string;
	startOfToday: string;
	needsLimit: number;
};

// The overview in parts, from an API that has no /dashboard/overview yet: the
// services of a release do not switch at the same second.
async function getOverviewInParts({
	startOfToday,
	needsLimit,
}: OverviewInput): Promise<Overview> {
	const [{ workflows: failing }, needsPerson, readToday] = await Promise.all([
		fetchDashboardAPI(
			"/dashboard/failing-workflows",
			failure,
			failingWorkflowsResponseSchema,
		),
		getResults("needs_person", needsLimit),
		getResults("read", READ_LIMIT, startOfToday),
	]);
	const isReadToday = readToday.count > 0;
	const read = isReadToday ? readToday : await getResults("read", READ_LIMIT);
	const hasPictures =
		read.count > 0 ||
		(
			await fetchDashboardAPI<DocumentsResponse>(
				"/dashboard/documents?limit=1",
				failure,
			)
		).documents.length > 0;
	return { failing, needsPerson, read, isReadToday, hasPictures };
}

/** Null when the session has another organization than the page. */
export async function fetchOverview(
	input: OverviewInput,
): Promise<Overview | null> {
	const params = new URLSearchParams({
		startOfToday: input.startOfToday,
		needsLimit: String(input.needsLimit),
	});
	try {
		return await fetchOfOrganization(
			input.organizationId,
			"/dashboard/overview",
			params,
			failure,
			overviewSchema,
		);
	} catch (error) {
		if (error instanceof DashboardAPIError && error.status === 404) {
			return getOverviewInParts(input);
		}
		throw error;
	}
}
