import { Hono } from "hono";
import { buildDashboardState } from "@/lib/dashboard-state/build-state";
import type { HonoServerContext } from "@/types/serverContext";

export const dashboardStateRouter = new Hono<HonoServerContext>({
	strict: false,
});

dashboardStateRouter.get("/dashboard/state", async (c) => {
	return c.json(
		await buildDashboardState(c, c.req.query("includeArchived") === "true"),
	);
});
