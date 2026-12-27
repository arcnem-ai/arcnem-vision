import type { PicturesSearch } from "@/features/dashboard/dashboard-navigation";

export const DASHBOARD_UPLOADS = "dashboard-uploads";

/** The filters of the address, as the API wants them. */
export function toListFilters({ project, source }: PicturesSearch) {
	return {
		...(project ? { projectId: project } : {}),
		...(source === DASHBOARD_UPLOADS
			? { dashboardUploadsOnly: true }
			: source
				? { apiKeyId: source }
				: {}),
	};
}
