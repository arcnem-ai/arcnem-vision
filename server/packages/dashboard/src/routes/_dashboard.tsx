import { createFileRoute } from "@tanstack/react-router";
import {
	DashboardFailed,
	DashboardLoading,
} from "@/features/dashboard/components/dashboard-states";
import { parseDashboardSearch } from "@/features/dashboard/dashboard-navigation";
import { DashboardPage } from "@/features/dashboard/dashboard-page";
import { getDashboardData } from "@/features/dashboard/server-fns";
import { getDocuments } from "@/features/documents/server/documents-data";
import { getAgentGraphRuns } from "@/features/runs/server/runs-data";

export const Route = createFileRoute("/_dashboard")({
	validateSearch: parseDashboardSearch,
	loaderDeps: ({ search }) => ({
		showArchived: search.showArchived === true,
	}),
	component: DashboardRoute,
	pendingComponent: DashboardLoading,
	errorComponent: DashboardFailed,
	loader: async ({ deps }) => {
		const dashboard = await getDashboardData({
			data: {
				includeArchived: deps.showArchived,
			},
		});

		if (!dashboard.organization) {
			return { dashboard, documents: null, runs: null };
		}
		// A section whose list is missing says so and asks for it again.
		const [documents, runs] = await Promise.all([
			getDocuments({ data: {} }).catch(() => null),
			getAgentGraphRuns({
				data: { organizationId: dashboard.organization.id },
			}).catch(() => null),
		]);
		return { dashboard, documents, runs };
	},
});

function DashboardRoute() {
	const { showArchived = false } = Route.useSearch();
	const { dashboard, documents, runs } = Route.useLoaderData();
	return (
		<DashboardPage
			dashboard={dashboard}
			documents={documents}
			runs={runs}
			showArchived={showArchived}
		/>
	);
}
