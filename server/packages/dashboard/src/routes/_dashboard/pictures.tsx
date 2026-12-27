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
	const { dashboard, lastLists, showArchived, searchRun } = useDashboard();
	if (!dashboard.organization) {
		return (
			<>
				<PageHead title="Pictures" />
				<NoOrganization />
			</>
		);
	}
	const organizationId = dashboard.organization.id;
	return (
		<DocumentGalleryPanel
			// Another organization starts with its own gallery.
			key={organizationId}
			initialData={lastLists.documents.get(organizationId) ?? null}
			onLoaded={(newest) => lastLists.documents.set(organizationId, newest)}
			organization={dashboard.organization}
			dashboard={dashboard}
			showArchived={showArchived}
			searchQuery={q}
			searchRun={searchRun}
			filters={{ project, source }}
			onSearchChange={(changes) =>
				void navigate({
					search: (previous) => ({ ...previous, ...changes }),
					// Going back returns to a search, but not to each filter.
					replace: !("q" in changes),
					resetScroll: false,
				})
			}
			openPicture={pictureId ? <Outlet /> : null}
		/>
	);
}
