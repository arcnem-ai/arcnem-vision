import { afterEach, expect, spyOn, test } from "bun:test";

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";

const api = await import("@/lib/api-server");
const { fetchOverview } = await import("./fetch-overview");

const input = {
	organizationId: "org-1",
	startOfToday: "2026-12-26T00:00:00.000Z",
	needsLimit: 5,
};
const page = (count: number) => ({ results: [], count, nextCursor: null });

const fetchAPI = spyOn(api, "fetchDashboardAPI");
afterEach(() => fetchAPI.mockReset());

function answerWith(answer: (path: string) => unknown) {
	fetchAPI.mockImplementation((async (path: string) =>
		answer(path)) as typeof api.fetchDashboardAPI);
}

test("the overview is one request", async () => {
	const overview = { failing: [], needsPerson: page(0), read: page(1) };
	answerWith(() => overview);
	expect(await fetchOverview(input)).toEqual(overview as never);
	expect(fetchAPI).toHaveBeenCalledTimes(1);
});

test("an API from before the overview route gives it in parts", async () => {
	answerWith((path) => {
		if (path.startsWith("/dashboard/overview")) {
			throw new api.DashboardAPIError("404 Not Found", 404);
		}
		if (path === "/dashboard/failing-workflows") return { workflows: [] };
		if (path.startsWith("/dashboard/documents")) return { documents: [{}] };
		return page(path.includes("needs_person") ? 2 : 0);
	});
	expect(await fetchOverview(input)).toEqual({
		failing: [],
		needsPerson: page(2),
		read: page(0),
		isReadToday: false,
		hasPictures: true,
	});
});

test("another failure of the overview is not tried in parts", async () => {
	answerWith(() => {
		throw new api.DashboardAPIError("no database", 500);
	});
	expect(fetchOverview(input)).rejects.toThrow("no database");
	expect(fetchAPI).toHaveBeenCalledTimes(1);
});
