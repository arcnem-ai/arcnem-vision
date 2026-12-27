import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHead } from "@/components/page-head";
import { buttonVariants } from "@/components/ui/button";
import { NoOrganization } from "@/features/dashboard/components/no-organization";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import { parseRunsSearch } from "@/features/dashboard/dashboard-navigation";
import { RunsPanel } from "@/features/runs/components/runs-panel";

export const Route = createFileRoute("/_dashboard/runs")({
	head: () => ({ meta: [{ title: "Runs · Arcnem Vision" }] }),
	validateSearch: parseRunsSearch,
	component: RunsSection,
});

function RunsSection() {
	const { workflow, failure } = Route.useSearch();
	const { dashboard, runs } = useDashboard();
	const failures =
		workflow && failure ? { workflowId: workflow, reason: failure } : undefined;
	const workflowName = dashboard.workflows.find(
		({ id }) => id === workflow,
	)?.name;
	return (
		<>
			<PageHead title="Runs">
				{failures ? (
					<Link
						to="/runs"
						search={(previous) => ({ showArchived: previous.showArchived })}
						className={buttonVariants({ variant: "outline" })}
					>
						All runs
					</Link>
				) : null}
			</PageHead>
			{failures ? (
				<p className="mb-4 text-secondary-foreground wrap-anywhere">
					{failures.reason}
					{workflowName ? ` · ${workflowName}` : null}
				</p>
			) : null}
			{dashboard.organization ? (
				<RunsPanel
					key={failures ? JSON.stringify(failures) : "all"}
					initialData={failures ? null : runs}
					organizationId={dashboard.organization.id}
					failures={failures}
				/>
			) : (
				<NoOrganization />
			)}
		</>
	);
}
