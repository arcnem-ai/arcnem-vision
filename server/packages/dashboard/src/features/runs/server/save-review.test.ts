import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";

// The API client reads this setting when it loads.
process.env.API_URL ??= "http://api.invalid";

const session = await import("@/features/dashboard/server/better-auth-api");
const { saveReview } = await import("./save-review");

const cookie = spyOn(
	session,
	"getDashboardSessionCookieHeader",
).mockResolvedValue("session=test");
const request = spyOn(globalThis, "fetch");
beforeEach(() => {
	request.mockReset();
	request.mockImplementation((async () =>
		Response.json({ review: null })) as unknown as typeof fetch);
});
afterAll(() => {
	cookie.mockRestore();
	request.mockRestore();
});

const sent = () =>
	request.mock.calls.map(([url, init]) => [
		init?.method,
		new URL(String(url)).pathname,
		init?.body,
	]);

test("a page from before the release takes no review back", async () => {
	for (const data of [
		{ runId: "run-1", looksRight: true },
		{ runId: "run-1", looksRight: false },
		{ runId: "run-1", review: {} },
		{ runId: "run-1", review: { verdict: "maybe" } },
	]) {
		await expect(saveReview(data)).rejects.toThrow("Reload the page");
	}
	expect(sent()).toEqual([]);
});

test("a review is a PUT, and only null takes it back", async () => {
	await saveReview({ runId: "run-1", review: { verdict: "right" } });
	await saveReview({ runId: "run-1", review: null });
	const path = "/api/dashboard/runs/run-1/review";
	expect(sent()).toEqual([
		["PUT", path, '{"verdict":"right"}'],
		["DELETE", path, undefined],
	]);
});
