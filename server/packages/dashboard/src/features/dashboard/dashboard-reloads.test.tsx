import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
	createDashboardRealtimeEvent,
	type DashboardData,
	type DashboardRealtimeEventInput,
} from "@arcnem-vision/shared";
import { Window } from "happy-dom";
import type { ReactNode } from "react";
import type { DocumentItem } from "@/features/documents/types";
import type { RunItem } from "@/features/runs/types";

// The panels need a browser page. The names go away again after this file,
// because the tests of all packages share one process.
const page = new Window({ url: "http://dashboard.test/" });

class FakeEventSource extends EventTarget {
	static current: FakeEventSource | null = null;
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor() {
		super();
		FakeEventSource.current = this;
	}

	close() {}
}

const pageGlobals: Record<string, unknown> = {
	window: page,
	document: page.document,
	navigator: page.navigator,
	Node: page.Node,
	Element: page.Element,
	HTMLElement: page.HTMLElement,
	HTMLIFrameElement: page.HTMLIFrameElement,
	HTMLFormElement: page.HTMLFormElement,
	HTMLInputElement: page.HTMLInputElement,
	HTMLSelectElement: page.HTMLSelectElement,
	DocumentFragment: page.DocumentFragment,
	MutationObserver: page.MutationObserver,
	ResizeObserver: page.ResizeObserver,
	getComputedStyle: page.getComputedStyle.bind(page),
	EventSource: FakeEventSource,
	IS_REACT_ACT_ENVIRONMENT: true,
};
const previousGlobals = new Map(
	Object.keys(pageGlobals).map((name) => [
		name,
		Object.getOwnPropertyDescriptor(globalThis, name),
	]),
);
for (const [name, value] of Object.entries(pageGlobals)) {
	Object.defineProperty(globalThis, name, {
		value,
		configurable: true,
		writable: true,
	});
}

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";

// A server function runs only behind the Start server. Tests name the answer of
// the ones they use; any other function stays as it is.
type ServerFnInput = { data: Record<string, unknown> };
const answers = new Map<unknown, (input: ServerFnInput) => unknown>();
const calls: Array<{ fn: unknown; data: Record<string, unknown> }> = [];
const stableFns = new Map<unknown, unknown>();
const start = { ...(await import("@tanstack/react-start")) };
mock.module("@tanstack/react-start", () => ({
	...start,
	useServerFn: (fn: Parameters<typeof start.useServerFn>[0]) => {
		const real = start.useServerFn(fn);
		if (!answers.has(fn)) return real;
		if (!stableFns.has(fn)) {
			stableFns.set(fn, async (input: ServerFnInput) => {
				calls.push({ fn, data: input.data });
				return answers.get(fn)?.(input);
			});
		}
		return stableFns.get(fn);
	},
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createRootRoute, createRouter, RouterContextProvider } = await import(
	"@tanstack/react-router"
);
const { DashboardRealtimeProvider } = await import(
	"@/features/realtime/dashboard-realtime-provider"
);
const { ProjectAPIKeysPanel } = await import(
	"./components/project-api-keys-panel"
);
const { DocumentGalleryPanel } = await import(
	"@/features/documents/components/document-gallery-panel"
);
const { RunsPanel } = await import("@/features/runs/components/runs-panel");
const documentsData = await import(
	"@/features/documents/server/documents-data"
);
const runsData = await import("@/features/runs/server/runs-data");
const { updateServiceAPIKey } = await import("./server-fns");

const ORGANIZATION_ID = "org-1";
const CREATED_AT = "2026-12-01T00:00:00.000Z";

const router = createRouter({ routeTree: createRootRoute() });
const loaderRuns = spyOn(router, "invalidate").mockResolvedValue(undefined);

let unmount: (() => Promise<void>) | null = null;

async function mount(panel: () => ReactNode) {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const render = () =>
		act(async () => {
			root.render(
				<RouterContextProvider router={router}>
					<DashboardRealtimeProvider organizationId={ORGANIZATION_ID}>
						{panel()}
					</DashboardRealtimeProvider>
				</RouterContextProvider>,
			);
		});
	await render();
	unmount = async () => {
		await act(async () => root.unmount());
		container.remove();
	};
	return { container, render };
}

async function send(
	input: Omit<DashboardRealtimeEventInput, "organizationId">,
) {
	await act(async () => {
		FakeEventSource.current?.dispatchEvent(
			new MessageEvent("dashboard-event", {
				data: JSON.stringify(
					createDashboardRealtimeEvent({
						...input,
						organizationId: ORGANIZATION_ID,
					}),
				),
			}),
		);
	});
}

async function reconnect() {
	await act(async () => FakeEventSource.current?.onopen?.());
}

async function click(element: Element | null | undefined) {
	if (!element) throw new Error("nothing to click");
	await act(async () => {
		(element as HTMLElement).click();
	});
}

function buttonWith(container: Element, text: string) {
	return [...container.querySelectorAll("button")].find((button) =>
		button.textContent?.includes(text),
	);
}

function inputWith(container: Element, value: string) {
	const input = [...container.querySelectorAll("input")].find(
		(candidate) => candidate.value === value,
	);
	if (!input) throw new Error(`no field holds "${value}"`);
	return input;
}

async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		// React listens for a change it did not make itself.
		Object.getOwnPropertyDescriptor(
			page.HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(
			new page.Event("input", { bubbles: true }) as unknown as Event,
		);
	});
}

function countCalls(fn: unknown) {
	return calls.filter((call) => call.fn === fn).length;
}

beforeEach(async () => {
	await unmount?.();
	unmount = null;
	answers.clear();
	calls.length = 0;
	loaderRuns.mockClear();
});

afterAll(async () => {
	await unmount?.();
	for (const [name, descriptor] of previousGlobals) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
	await page.happyDOM.close();
});

function dashboardData(
	serviceKey: Partial<DashboardData["serviceApiKeys"][number]> = {},
): DashboardData {
	return {
		projects: [{ id: "project-1", name: "Shelves", archivedAt: null }],
		workflows: [],
		workflowApiKeys: [],
		serviceApiKeys: [
			{
				id: "key-1",
				kind: "service",
				name: "Camera",
				projectId: "project-1",
				enabled: true,
				start: "arcnem",
				prefix: null,
				requestCount: 4,
				lastRequest: CREATED_AT,
				expiresAt: null,
				rateLimitEnabled: true,
				rateLimitMax: 10_000,
				rateLimitTimeWindow: 86_400_000,
				...serviceKey,
			},
		],
	} as unknown as DashboardData;
}

function documentItem(id: string): DocumentItem {
	return {
		id,
		objectKey: `uploads/${id}.png`,
		contentType: "image/png",
		sizeBytes: 1,
		createdAt: CREATED_AT,
		description: `about ${id}`,
		distance: null,
		projectId: "project-1",
		apiKeyId: null,
		thumbnailUrl: `http://storage.test/${id}.png?signature=1`,
	};
}

function gallery(documents: string[], nextCursor: string | null = null) {
	return (
		<DocumentGalleryPanel
			initialData={{ documents: documents.map(documentItem), nextCursor }}
			organizationId={ORGANIZATION_ID}
			organizationName="Org"
			projects={dashboardData().projects}
			workflowApiKeys={[]}
			serviceApiKeys={[]}
			workflows={[]}
		/>
	);
}

function shownDocuments(container: Element) {
	return [...container.querySelectorAll("img")].map((image) => image.alt);
}

function answerDocumentDetails() {
	answers.set(documentsData.getDocument, ({ data }) =>
		documentItem(data.documentId as string),
	);
	answers.set(documentsData.getDocumentOCRResults, () => ({ ocrResults: [] }));
	answers.set(documentsData.getDocumentSegmentations, () => ({
		segmentedResults: [],
	}));
}

test("a used API key changes its counter and does not run the loader", async () => {
	const { container } = await mount(() => (
		<ProjectAPIKeysPanel dashboard={dashboardData()} showArchived={false} />
	));
	expect(container.textContent).toContain("4 requests");

	await send({
		reason: "api-key-used",
		apiKeyId: "key-1",
		requestCount: 5,
	});
	// The loader ran one second after the event.
	await act(() => Bun.sleep(1_100));

	expect(container.textContent).toContain("5 requests");
	expect(loaderRuns).not.toHaveBeenCalled();
});

test("newer loader data wins over an older counter event", async () => {
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<ProjectAPIKeysPanel dashboard={dashboard} showArchived={false} />
	));
	await send({
		reason: "api-key-used",
		apiKeyId: "key-1",
		requestCount: 5,
		occurredAt: "2026-12-01T00:00:01.000Z",
	});

	dashboard = dashboardData({
		requestCount: 9,
		lastRequest: "2026-12-01T00:00:02.000Z",
	});
	await render();

	expect(container.textContent).toContain("9 requests");
});

test("an unsaved key name survives a loader run", async () => {
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<ProjectAPIKeysPanel dashboard={dashboard} showArchived={false} />
	));
	await type(inputWith(container, "Camera"), "Camera at the door");

	dashboard = dashboardData({ enabled: false });
	await render();

	expect(inputWith(container, "Camera at the door")).toBeDefined();
	// The field nobody touched follows the server.
	expect(
		container
			.querySelector("button[aria-pressed]")
			?.getAttribute("aria-pressed"),
	).toBe("false");
});

test("a saved key name follows the server again", async () => {
	answers.set(updateServiceAPIKey, () => ({}));
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<ProjectAPIKeysPanel dashboard={dashboard} showArchived={false} />
	));
	await type(inputWith(container, "Camera"), "Door");
	await click(
		[...container.querySelectorAll("button")].find(
			(button) => button.textContent === "Save",
		),
	);
	expect(calls.at(-1)?.data).toMatchObject({ name: "Door", enabled: true });

	dashboard = dashboardData({ name: "Renamed elsewhere" });
	await render();

	expect(inputWith(container, "Renamed elsewhere")).toBeDefined();
});

test("search results survive a loader run", async () => {
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("match")],
		nextCursor: null,
	}));
	let recent = ["recent-1"];
	const { container, render } = await mount(() => gallery(recent));
	await type(inputWith(container, ""), "red bike");
	await click(buttonWith(container, "Search"));
	expect(shownDocuments(container)).toEqual(["about match"]);

	recent = ["recent-2", "recent-1"];
	await render();

	expect(container.textContent).toContain('"red bike"');
	expect(shownDocuments(container)).toEqual(["about match"]);
});

test("loaded pages survive a loader run, which still adds new documents", async () => {
	answers.set(documentsData.getDocuments, ({ data }) => ({
		documents: [documentItem(data.cursor === "after-b" ? "c" : "d")],
		nextCursor: data.cursor === "after-b" ? "after-c" : null,
	}));
	let recent = ["a", "b"];
	let cursor = "after-b";
	const { container, render } = await mount(() => gallery(recent, cursor));
	await click(buttonWith(container, "Load more"));

	recent = ["new", "a"];
	cursor = "after-a";
	await render();
	expect(shownDocuments(container)).toEqual([
		"about new",
		"about a",
		"about b",
		"about c",
	]);

	await click(buttonWith(container, "Load more"));
	expect(calls.at(-1)?.data).toEqual({ cursor: "after-c" });
});

test("opening and closing a document does not handle the last event again", async () => {
	answerDocumentDetails();
	const { container } = await mount(() => gallery(["a", "b"]));
	await send({ reason: "description-upserted", documentId: "a" });
	expect(countCalls(documentsData.getDocument)).toBe(1);

	await click(container.querySelector('img[alt="about b"]')?.closest("button"));
	await click(buttonWith(container, "Close"));

	expect(countCalls(documentsData.getDocument)).toBe(1);
	expect(countCalls(documentsData.getDocumentOCRResults)).toBe(1);
});

test("opening a document does not catch up again after a reconnect", async () => {
	answerDocumentDetails();
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("a")],
		nextCursor: null,
	}));
	const { container } = await mount(() => gallery(["a"]));
	await reconnect();
	await reconnect();
	expect(countCalls(documentsData.getDocuments)).toBe(1);

	await click(container.querySelector("img")?.closest("button"));

	expect(countCalls(documentsData.getDocuments)).toBe(1);
});

test("the gallery catches up on what happened while another tab was open", async () => {
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("c"), documentItem("b"), documentItem("a")],
		nextCursor: null,
	}));
	let isOpen = true;
	const { container, render } = await mount(() =>
		isOpen ? gallery(["a"]) : null,
	);
	// The data of a page that was just loaded is new enough.
	expect(countCalls(documentsData.getDocuments)).toBe(0);

	isOpen = false;
	await render();
	await send({ reason: "document-created", documentId: "b" });
	await send({ reason: "document-created", documentId: "c" });
	await send({ reason: "run-created", runId: "run-1" });
	isOpen = true;
	await render();

	expect(shownDocuments(container)).toEqual(["about c", "about b", "about a"]);
	expect(countCalls(documentsData.getDocuments)).toBe(1);
});

test("opening a run does not handle the last event again", async () => {
	const run = {
		id: "run-1",
		workflowName: "Describe",
		status: "running",
		startedAt: CREATED_AT,
		finishedAt: null,
		error: null,
	} as unknown as RunItem;
	answers.set(runsData.getAgentGraphRun, () => run);
	answers.set(runsData.getAgentGraphRuns, () => ({
		runs: [run],
		nextCursor: null,
	}));
	answers.set(runsData.getAgentGraphRunSteps, () => ({ steps: [] }));
	const { container } = await mount(() => (
		<RunsPanel
			initialData={{ runs: [run], nextCursor: null }}
			organizationId={ORGANIZATION_ID}
		/>
	));
	await send({ reason: "run-step-changed", runId: "run-1" });
	expect(countCalls(runsData.getAgentGraphRun)).toBe(1);

	await click(buttonWith(container, "Describe"));

	expect(countCalls(runsData.getAgentGraphRun)).toBe(1);
});

test("gallery images load lazily, and a link that ended is fetched again once", async () => {
	answerDocumentDetails();
	const fresh = {
		...documentItem("a"),
		thumbnailUrl: "http://storage.test/a.png?signature=2",
	};
	answers.set(documentsData.getDocument, () => fresh);
	const { container } = await mount(() => gallery(["a"]));
	const image = () => container.querySelector("img");
	expect(image()?.getAttribute("loading")).toBe("lazy");

	const fail = () =>
		act(async () => {
			image()?.dispatchEvent(new page.Event("error") as unknown as Event);
		});
	await fail();
	expect(image()?.getAttribute("src")).toBe(fresh.thumbnailUrl);

	// The new link fails too, so the image itself is missing.
	await fail();
	expect(image()).toBeNull();
	expect(container.textContent).toContain("Unable to load");
	expect(countCalls(documentsData.getDocument)).toBe(2);
});
