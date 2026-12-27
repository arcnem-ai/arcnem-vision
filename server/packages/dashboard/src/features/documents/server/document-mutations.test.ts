import { afterAll, expect, spyOn, test } from "bun:test";
import type { AsyncLocalStorage } from "node:async_hooks";

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";
const fetchDashboardAPI = spyOn(
	await import("@/lib/api-server"),
	"fetchDashboardAPI",
).mockResolvedValue({});
const { publishDocument, runDocumentWorkflow } = await import(
	"./document-mutations"
);
afterAll(() => fetchDashboardAPI.mockRestore());

// Start keeps the request it answers here, and a server function asks for it.
const asRequest = (fn: () => Promise<void>) => {
	const storage = (
		globalThis as unknown as Record<symbol, AsyncLocalStorage<object>>
	)[Symbol.for("tanstack-start:start-storage-context")];
	return storage.run({}, fn);
};

test("a document ID stays one part of the address", async () => {
	const documentId = "a/../b?c";
	await asRequest(async () => {
		await runDocumentWorkflow({ data: { documentId, workflowId: "w" } });
		await publishDocument({ data: { documentId, isPublished: true } });
	});
	expect(fetchDashboardAPI.mock.calls.map(([path]) => path)).toEqual([
		"/dashboard/documents/a%2F..%2Fb%3Fc/run",
		"/dashboard/documents/a%2F..%2Fb%3Fc/publication",
	]);
});
