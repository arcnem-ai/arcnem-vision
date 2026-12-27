import { createFileRoute } from "@tanstack/react-router";
import { useDashboard } from "@/features/dashboard/dashboard-context";
import { PicturePage } from "@/features/documents/components/picture-page";

export const Route = createFileRoute("/_dashboard/pictures/$pictureId")({
	head: () => ({ meta: [{ title: "Picture · Arcnem Vision" }] }),
	component: PictureSection,
});

function PictureSection() {
	const { pictureId } = Route.useParams();
	const search = Route.useSearch();
	const { dashboard } = useDashboard();
	return (
		<PicturePage
			// Another picture starts with nothing selected.
			key={pictureId}
			pictureId={pictureId}
			filters={search}
			dashboard={dashboard}
		/>
	);
}
