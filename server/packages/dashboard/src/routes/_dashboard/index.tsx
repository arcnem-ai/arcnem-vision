import { createFileRoute, redirect } from "@tanstack/react-router";
import { ProjectAPIKeysPanel } from "@/features/dashboard/components/project-api-keys-panel";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import {
	parseDashboardSearch,
	sectionOfOldLink,
} from "@/features/dashboard/dashboard-navigation";

export const Route = createFileRoute("/_dashboard/")({
	beforeLoad: ({ location }) => {
		const section = sectionOfOldLink(location.search);
		if (section) {
			throw redirect({
				to: section,
				search: parseDashboardSearch({ ...location.search }),
				replace: true,
			});
		}
	},
	head: () => ({ meta: [{ title: "Overview · Arcnem Vision" }] }),
	component: OverviewSection,
});

// Shows the keys until the overview exists.
function OverviewSection() {
	const { dashboard, showArchived } = useDashboard();
	return (
		<ProjectAPIKeysPanel
			title="Overview"
			dashboard={dashboard}
			showArchived={showArchived}
		/>
	);
}
