import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";

// The server functions read this setting when they load.
process.env.API_URL ??= "http://api.invalid";

const session = await import("@/features/dashboard/server/better-auth-api");
const { fetchOfOrganization } = await import("./api-server");

const cookie = spyOn(
	session,
	"getDashboardSessionCookieHeader",
).mockResolvedValue("session=test");
const request = spyOn(globalThis, "fetch");
beforeEach(() => request.mockReset());
afterAll(() => {
	cookie.mockRestore();
	request.mockRestore();
});

const init = { method: "GET", fallbackErrorMessage: "No list." };
const load = () =>
	fetchOfOrganization(
		"org-1",
		"/dashboard/runs",
		new URLSearchParams({ limit: "5" }),
		init,
	);

test("a list names the organization that the page shows", async () => {
	request.mockResolvedValue(Response.json({ runs: [] }));
	expect(await load()).toEqual({ runs: [] });
	const url = new URL(String(request.mock.calls[0]?.[0]));
	expect(url.pathname).toBe("/api/dashboard/runs");
	expect(Object.fromEntries(url.searchParams)).toEqual({
		limit: "5",
		organizationId: "org-1",
	});
});

test("a list is null when another organization is active, and other failures stay", async () => {
	request.mockResolvedValue(Response.json({ message: "x" }, { status: 409 }));
	expect(await load()).toBeNull();
	request.mockResolvedValue(Response.json({ message: "x" }, { status: 500 }));
	expect(load()).rejects.toThrow("x");
});

test("a page from before the release still gets its list", async () => {
	request.mockResolvedValue(Response.json({ runs: [] }));
	await fetchOfOrganization(
		undefined,
		"/dashboard/runs",
		new URLSearchParams(),
		init,
	);
	expect(String(request.mock.calls[0]?.[0])).not.toContain("organizationId");
});
