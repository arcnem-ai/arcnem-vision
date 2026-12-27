import { createFileRoute } from "@tanstack/react-router";
import { PageHead } from "@/components/page-head";
import { NoOrganization } from "@/features/dashboard/components/no-organization";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import { parsePicturesSearch } from "@/features/dashboard/dashboard-navigation";
import { DocumentGalleryPanel } from "@/features/documents/components/document-gallery-panel";

export const Route = createFileRoute("/_dashboard/pictures")({
	validateSearch: parsePicturesSearch,
	head: () => ({ meta: [{ title: "Pictures · Arcnem Vision" }] }),
	component: PicturesSection,
});

function PicturesSection() {
	const { q = "", picture } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { dashboard, documents, showArchived, searchRun } = useDashboard();
	if (!dashboard.organization) {
		return (
			<>
				<PageHead title="Pictures" />
				<NoOrganization />
			</>
		);
	}
	return (
		<DocumentGalleryPanel
			// Another organization starts with its own gallery.
			key={dashboard.organization.id}
			initialData={documents}
			organizationId={dashboard.organization.id}
			organizationName={dashboard.organization.name}
			projects={dashboard.projects}
			workflowApiKeys={dashboard.workflowApiKeys}
			serviceApiKeys={dashboard.serviceApiKeys}
			workflows={dashboard.workflows}
			showArchived={showArchived}
			searchQuery={q}
			searchRun={searchRun}
			onClearSearch={() =>
				void navigate({
					search: (previous) => ({ ...previous, q: undefined }),
					resetScroll: false,
				})
			}
			openPictureId={picture}
			onPictureClosed={() =>
				void navigate({
					search: (previous) => ({ ...previous, picture: undefined }),
					replace: true,
					resetScroll: false,
				})
			}
		/>
	);
}
