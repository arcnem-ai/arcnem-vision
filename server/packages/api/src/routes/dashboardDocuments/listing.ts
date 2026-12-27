import type { Hono } from "hono";
import {
	listDashboardDocumentPage,
	resolveDashboardOrganizationId,
	searchDashboardDocumentsByMeaning,
	toDocumentItem,
} from "@/lib/dashboard-documents";
import { readId } from "@/lib/request-validation";
import { requireSession } from "@/middleware/requireSession";
import type { HonoServerContext } from "@/types/serverContext";

export function registerDashboardDocumentListingRoutes(
	router: Hono<HonoServerContext>,
) {
	router.get("/dashboard/documents", requireSession, async (c) => {
		const dbClient = c.get("dbClient");
		const organizationResolution = await resolveDashboardOrganizationId(c);
		if ("message" in organizationResolution) {
			return c.json(
				{ message: organizationResolution.message },
				organizationResolution.status,
			);
		}
		const { organizationId } = organizationResolution;

		const limitParam = c.req.query("limit");
		const cursor = c.req.query("cursor")?.trim() ?? "";
		const query = c.req.query("query")?.trim() ?? "";
		const projectId = c.req.query("projectId")?.trim() ?? "";
		const apiKeyId = c.req.query("apiKeyId")?.trim() ?? "";
		const dashboardUploadsOnly = c.req.query("dashboardUploadsOnly") === "true";
		const limit = Math.min(Math.max(Number(limitParam) || 20, 1), 100);

		for (const [name, value] of Object.entries({
			cursor,
			projectId,
			apiKeyId,
		})) {
			const checked = value ? readId(c, name, value) : null;
			if (checked && !checked.ok) return checked.response;
		}

		if (apiKeyId && dashboardUploadsOnly) {
			return c.json(
				{
					message: "apiKeyId cannot be combined with dashboardUploadsOnly",
				},
				400,
			);
		}

		if (query.length > 0) {
			if (query.length > 160) {
				return c.json(
					{ message: "query must be 160 characters or fewer" },
					400,
				);
			}

			const searchRows = await searchDashboardDocumentsByMeaning(
				organizationId,
				query,
				limit,
				{
					projectId: projectId || undefined,
					apiKeyId: apiKeyId || undefined,
					dashboardUploadsOnly,
				},
			);
			const docs = searchRows.map((row) =>
				toDocumentItem(row, c.get("s3Client")),
			);

			return c.json({ documents: docs, nextCursor: null });
		}

		const page = await listDashboardDocumentPage(dbClient, {
			organizationId,
			projectId: projectId || undefined,
			apiKeyId: apiKeyId || undefined,
			dashboardUploadsOnly,
			cursor: cursor || undefined,
			limit,
		});

		const docs = page.rows.map((row) => toDocumentItem(row, c.get("s3Client")));

		return c.json({ documents: docs, nextCursor: page.nextCursor });
	});
}
