import type { DocumentNeighbors } from "@arcnem-vision/shared";
import type { Context, Hono } from "hono";
import { refuseOtherOrganization } from "@/lib/dashboard-auth";
import {
	findDashboardDocumentNeighbors,
	listDashboardDocumentPage,
	resolveAccessibleDashboardDocument,
	resolveDashboardOrganizationId,
	searchDashboardDocumentsByMeaning,
	toDocumentItem,
} from "@/lib/dashboard-documents";
import { readId } from "@/lib/request-validation";
import { withLatestResults } from "@/lib/run-results/list-results";
import { requireSession } from "@/middleware/requireSession";
import type { HonoServerContext } from "@/types/serverContext";

// The filters that the list and the way from one document to the next share.
function readListFilters(c: Context<HonoServerContext>) {
	const projectId = c.req.query("projectId")?.trim() || undefined;
	const apiKeyId = c.req.query("apiKeyId")?.trim() || undefined;
	const dashboardUploadsOnly = c.req.query("dashboardUploadsOnly") === "true";

	for (const [name, value] of Object.entries({ projectId, apiKeyId })) {
		const checked = value ? readId(c, name, value) : null;
		if (checked && !checked.ok) return checked;
	}
	if (apiKeyId && dashboardUploadsOnly) {
		return {
			ok: false as const,
			response: c.json(
				{ message: "apiKeyId cannot be combined with dashboardUploadsOnly" },
				400,
			),
		};
	}
	return {
		ok: true as const,
		filters: { projectId, apiKeyId, dashboardUploadsOnly },
	};
}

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
		const refused = refuseOtherOrganization(c, organizationId);
		if (refused) return refused;

		const limitParam = c.req.query("limit");
		const cursor = c.req.query("cursor")?.trim() ?? "";
		const query = c.req.query("query")?.trim() ?? "";
		const limit = Math.min(Math.max(Number(limitParam) || 20, 1), 100);

		const checkedCursor = cursor ? readId(c, "cursor", cursor) : null;
		if (checkedCursor && !checkedCursor.ok) return checkedCursor.response;
		const listFilters = readListFilters(c);
		if (!listFilters.ok) return listFilters.response;
		const { filters } = listFilters;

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
				filters,
			);
			const docs = searchRows.map((row) =>
				toDocumentItem(row, c.get("s3Client")),
			);

			return c.json({
				documents: await withLatestResults(
					dbClient,
					c.get("s3Client"),
					organizationId,
					docs,
				),
				nextCursor: null,
			});
		}

		const page = await listDashboardDocumentPage(dbClient, {
			organizationId,
			...filters,
			cursor: cursor || undefined,
			limit,
		});

		const docs = page.rows.map((row) => toDocumentItem(row, c.get("s3Client")));

		return c.json({
			documents: await withLatestResults(
				dbClient,
				c.get("s3Client"),
				organizationId,
				docs,
			),
			nextCursor: page.nextCursor,
		});
	});
	router.get(
		"/dashboard/documents/:id/neighbors",
		requireSession,
		async (c) => {
			const requested = readId(c, "documentId", c.req.param("id"));
			if (!requested.ok) return requested.response;
			const listFilters = readListFilters(c);
			if (!listFilters.ok) return listFilters.response;

			const access = await resolveAccessibleDashboardDocument(c, requested.id);
			if ("message" in access) {
				return c.json({ message: access.message }, access.status);
			}

			return c.json(
				(await findDashboardDocumentNeighbors(c.get("dbClient"), requested.id, {
					...listFilters.filters,
					organizationId: access.document.organizationId,
				})) satisfies DocumentNeighbors,
			);
		},
	);
}
