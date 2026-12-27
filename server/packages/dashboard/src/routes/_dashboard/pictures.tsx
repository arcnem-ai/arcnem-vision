import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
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
	const { q = "", project, source } = Route.useSearch();
	const { pictureId } = useParams({ strict: false });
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
			showArchived={showArchived}
			searchQuery={q}
			searchRun={searchRun}
			filters={{ project, source }}
			onFiltersChange={(filters) =>
				void navigate({
					search: (previous) => ({ ...previous, ...filters }),
					replace: true,
					resetScroll: false,
				})
			}
			onAdded={(id, filters) =>
				void navigate({
					to: "/pictures/$pictureId",
					params: { pictureId: id },
					search: (previous) => ({ ...previous, ...filters, q: undefined }),
				})
			}
			openPicture={pictureId ? <Outlet /> : null}
			onClearSearch={() =>
				void navigate({
					search: (previous) => ({ ...previous, q: undefined }),
					resetScroll: false,
				})
			}
		/>
	);
}
