import { createFileRoute } from "@tanstack/react-router";
import { ProjectAPIKeysPanel } from "@/features/dashboard/components/project-api-keys-panel";
import { useDashboard } from "@/features/dashboard/dashboard-context";

export const Route = createFileRoute("/_dashboard/keys")({
	head: () => ({ meta: [{ title: "Keys · Arcnem Vision" }] }),
	component: KeysSection,
});

function KeysSection() {
	const { dashboard, showArchived } = useDashboard();
	return (
		<ProjectAPIKeysPanel
			title="Keys"
			dashboard={dashboard}
			showArchived={showArchived}
		/>
	);
}
