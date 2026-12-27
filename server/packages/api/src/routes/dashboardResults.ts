import { getResultsQuerySchema } from "@arcnem-vision/shared";
import { Hono } from "hono";
import { requireDashboardOrganizationContext } from "@/lib/dashboard-auth";
import { readValidatedInput } from "@/lib/request-validation";
import { listResults } from "@/lib/run-results/list-results";
import type { HonoServerContext } from "@/types/serverContext";

const PAGE_SIZE = 20;

export const dashboardResultsRouter = new Hono<HonoServerContext>({
	strict: false,
});

// One line per run for the overview: first what needs a person, then the latest.
dashboardResultsRouter.get("/dashboard/results", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) return access.response;

	const limit = c.req.query("limit");
	const parsed = readValidatedInput(getResultsQuerySchema, {
		cursor: c.req.query("cursor") || undefined,
		limit: limit ? Number(limit) : undefined,
	});
	if (!parsed.ok) return c.json({ message: parsed.message }, 400);

	return c.json(
		await listResults(c.get("dbClient"), c.get("s3Client"), {
			organizationId: access.context.organizationId,
			cursor: parsed.data.cursor,
			limit: parsed.data.limit ?? PAGE_SIZE,
		}),
	);
});
