import { isOwnerOrAdmin } from "@arcnem-vision/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { PageHead } from "@/components/page-head";
import { NoOrganization } from "@/features/dashboard/components/no-organization";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import {
	parseDashboardSearch,
	sectionOfOldLink,
} from "@/features/dashboard/dashboard-navigation";
import { OverviewPanel } from "@/features/overview/components/overview-panel";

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

function OverviewSection() {
	const { dashboard } = useDashboard();
	if (!dashboard.organization) {
		return (
			<>
				<PageHead title="Overview" />
				<NoOrganization />
			</>
		);
	}
	return (
		<OverviewPanel
			// Another organization starts with its own overview.
			key={dashboard.organization.id}
			organizationId={dashboard.organization.id}
			projects={dashboard.projects}
			workflows={dashboard.workflows}
			workflowTemplates={dashboard.workflowTemplates}
			canRunFailedAgain={isOwnerOrAdmin(
				dashboard.organizations.find(
					({ id }) => id === dashboard.organization?.id,
				)?.role,
			)}
		/>
	);
}
