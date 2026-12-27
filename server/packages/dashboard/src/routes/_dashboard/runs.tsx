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
	const { failing, workflow, failure } = Route.useSearch();
	const { dashboard, lastLists } = useDashboard();
	const failures =
		workflow && failure ? { workflowId: workflow, reason: failure } : undefined;
	const isPart = Boolean(failures || failing);
	const organizationId = dashboard.organization?.id;
	const workflowName = dashboard.workflows.find(
		({ id }) => id === (failing ?? workflow),
	)?.name;
	return (
		<>
			<PageHead title="Runs">
				{isPart ? (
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
			{failing ? (
				<p className="mb-4 text-secondary-foreground wrap-anywhere">
					Failed since the last run that worked
					{workflowName ? ` · ${workflowName}` : null}
				</p>
			) : null}
			{organizationId ? (
				<RunsPanel
					// Another organization, or another part, starts with its own list.
					key={`${organizationId} ${failing ?? (failures ? JSON.stringify(failures) : "all")}`}
					initialData={
						isPart ? null : (lastLists.runs.get(organizationId) ?? null)
					}
					onLoaded={(newest) => {
						if (!isPart) lastLists.runs.set(organizationId, newest);
					}}
					organizationId={organizationId}
					failures={failures}
					failingWorkflowId={failing}
				/>
			) : (
				<NoOrganization />
			)}
		</>
	);
}
