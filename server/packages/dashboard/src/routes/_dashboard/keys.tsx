import { createFileRoute } from "@tanstack/react-router";
import { KeysPanel } from "@/features/dashboard/components/keys-panel";
import { useDashboard } from "@/features/dashboard/dashboard-context";

export const Route = createFileRoute("/_dashboard/keys")({
	head: () => ({ meta: [{ title: "Keys · Arcnem Vision" }] }),
	component: KeysSection,
});

function KeysSection() {
	const { dashboard, showArchived } = useDashboard();
	return <KeysPanel dashboard={dashboard} showArchived={showArchived} />;
}
