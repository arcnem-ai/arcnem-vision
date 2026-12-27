import { createFileRoute } from "@tanstack/react-router";
import {
	DashboardFailed,
	DashboardLoading,
} from "@/features/dashboard/components/dashboard-states";
import { parseDashboardSearch } from "@/features/dashboard/dashboard-navigation";
import { DashboardPage } from "@/features/dashboard/dashboard-page";
import { getDashboardData } from "@/features/dashboard/server-fns";

export const Route = createFileRoute("/_dashboard")({
	validateSearch: parseDashboardSearch,
	loaderDeps: ({ search }) => ({
		showArchived: search.showArchived === true,
	}),
	component: DashboardRoute,
	pendingComponent: DashboardLoading,
	errorComponent: DashboardFailed,
	// Each section loads its own list.
	loader: ({ deps }) =>
		getDashboardData({ data: { includeArchived: deps.showArchived } }),
});

function DashboardRoute() {
	const { showArchived = false } = Route.useSearch();
	const dashboard = Route.useLoaderData();
	return <DashboardPage dashboard={dashboard} showArchived={showArchived} />;
}
