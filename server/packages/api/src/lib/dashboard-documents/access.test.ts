import { expect, test } from "bun:test";
import type { PGDB } from "@arcnem-vision/db/server";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";
import {
	hasDashboardOrganizationAccess,
	resolveDashboardOrganizationId,
} from "./access";

const organizationId = "019f0400-0000-7000-8000-000000000001";

// The routes answer 401 before these helpers run, so the helpers are called
// directly, in a request that has no session.
async function withoutSession(
	run: (
		c: Parameters<typeof hasDashboardOrganizationAccess>[0],
	) => Promise<unknown>,
	query = "",
) {
	const app = new Hono<HonoServerContext>();
	app.get("/", async (c) => {
		c.set("session", null);
		c.set("user", null);
		c.set("dbClient", {} as PGDB);
		return c.json({ result: await run(c) });
	});
	const response = await app.request(`/${query}`);
	return ((await response.json()) as { result: unknown }).result;
}

test("a request without a session has no organization access", async () => {
	expect(
		await withoutSession((c) =>
			hasDashboardOrganizationAccess(c, organizationId),
		),
	).toBe(false);
});

test("a request without a session cannot choose its organization", async () => {
	expect(
		await withoutSession(
			(c) => resolveDashboardOrganizationId(c),
			`?organizationId=${organizationId}`,
		),
	).toEqual({ status: 401, message: "Unauthorized" });
});
