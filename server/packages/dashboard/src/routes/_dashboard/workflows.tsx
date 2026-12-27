import { createFileRoute } from "@tanstack/react-router";
import { WorkflowLibraryPanel } from "@/features/dashboard/components/workflow-library-panel";
import { useDashboard } from "@/features/dashboard/dashboard-context";

export const Route = createFileRoute("/_dashboard/workflows")({
	head: () => ({ meta: [{ title: "Workflows · Arcnem Vision" }] }),
	component: WorkflowsSection,
});

function WorkflowsSection() {
	const { dashboard, showArchived, library } = useDashboard();
	return (
		<WorkflowLibraryPanel
			workflowTemplates={dashboard.workflowTemplates}
			workflows={dashboard.workflows}
			showArchived={showArchived}
			{...library}
		/>
	);
}
