import { getOverviewQuerySchema, type Overview } from "@arcnem-vision/shared";
import { Hono } from "hono";
import {
	refuseOtherOrganization,
	requireDashboardOrganizationContext,
} from "@/lib/dashboard-auth";
import { readOverview } from "@/lib/overview";
import { readValidatedInput } from "@/lib/request-validation";
import type { HonoServerContext } from "@/types/serverContext";

export const dashboardOverviewRouter = new Hono<HonoServerContext>({
	strict: false,
});

dashboardOverviewRouter.get("/dashboard/overview", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) return access.response;
	const refused = refuseOtherOrganization(c, access.context.organizationId);
	if (refused) return refused;

	const needsLimit = c.req.query("needsLimit");
	const parsed = readValidatedInput(getOverviewQuerySchema, {
		startOfToday: c.req.query("startOfToday"),
		needsLimit: needsLimit ? Number(needsLimit) : undefined,
	});
	if (!parsed.ok) return c.json({ message: parsed.message }, 400);

	return c.json(
		(await readOverview(c.get("dbClient"), c.get("s3Client"), {
			...parsed.data,
			organizationId: access.context.organizationId,
		})) satisfies Overview,
	);
});
