import { createFileRoute } from "@tanstack/react-router";
import { PageHead } from "@/components/page-head";
import { NoOrganization } from "@/features/dashboard/components/no-organization";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import { RunsPanel } from "@/features/runs/components/runs-panel";

export const Route = createFileRoute("/_dashboard/runs")({
	head: () => ({ meta: [{ title: "Runs · Arcnem Vision" }] }),
	component: RunsSection,
});

function RunsSection() {
	const { dashboard, runs } = useDashboard();
	return (
		<>
			<PageHead title="Runs" />
			{dashboard.organization ? (
				<RunsPanel
					initialData={runs}
					organizationId={dashboard.organization.id}
				/>
			) : (
				<NoOrganization />
			)}
		</>
	);
}
