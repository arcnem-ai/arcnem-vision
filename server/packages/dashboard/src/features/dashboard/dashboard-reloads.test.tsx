import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
	createDashboardRealtimeEvent,
	type DashboardData,
	type DashboardRealtimeEventInput,
	type FailingWorkflow,
} from "@arcnem-vision/shared";
import type { AnyRouter } from "@tanstack/react-router";
import { Window } from "happy-dom";
import type { ComponentProps, ReactNode } from "react";
import type { WorkflowDraft } from "@/features/dashboard/types";
import type {
	DocumentFindings,
	DocumentResult,
	OCRResultItem,
	PictureItem,
} from "@/features/documents/types";
import type { Overview, ResultLine } from "@/features/overview/types";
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
	NodeFilter: page.NodeFilter,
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
	CustomEvent: page.CustomEvent,
	CSS: page.CSS,
	EventSource: FakeEventSource,
	scrollTo: () => {},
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
const {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Matches,
	RouterContextProvider,
} = await import("@tanstack/react-router");
const { DashboardRealtimeProvider } = await import(
	"@/features/realtime/dashboard-realtime-provider"
);
const { KeysPanel } = await import("./components/keys-panel");
const { WorkflowLibraryPanel } = await import(
	"./components/workflow-library-panel"
);
const { WorkflowCanvasEditor } = await import(
	"./components/workflow-canvas-editor"
);
const { useLatestRun } = await import(
	"./components/workflow-canvas/use-latest-run"
);
const { DocumentGalleryPanel } = await import(
	"@/features/documents/components/document-gallery-panel"
);
const { PicturePage } = await import(
	"@/features/documents/components/picture-page"
);
const { RunsPanel } = await import("@/features/runs/components/runs-panel");
const documentsData = await import(
	"@/features/documents/server/documents-data"
);
const runsData = await import("@/features/runs/server/runs-data");
const {
	createServiceAPIKey,
	createWorkflowFromTemplate,
	listWebhookDeliveries,
	listWebhookEndpoints,
	updateServiceAPIKey,
} = await import("./server-fns");
const { Dialog } = await import("@/components/ui/dialog");
const { OverviewPanel } = await import(
	"@/features/overview/components/overview-panel"
);
const { getOverview, runFailedAgain } = await import(
	"@/features/overview/server/overview-data"
);
const documentMutations = await import(
	"@/features/documents/server/document-mutations"
);
const { PictureSearch } = await import("./components/picture-search");

const ORGANIZATION_ID = "org-1";
const CREATED_AT = "2026-12-01T00:00:00.000Z";

const router = createRouter({ routeTree: createRootRoute() });
const loaderRuns = spyOn(router, "invalidate").mockResolvedValue(undefined);

let unmount: (() => Promise<void>) | null = null;

async function mount(panel: () => ReactNode, pageRouter: AnyRouter = router) {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const render = () =>
		act(async () => {
			root.render(
				<RouterContextProvider router={pageRouter}>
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

/** Sends events that all arrive before the page renders again. */
async function send(
	...events: Omit<DashboardRealtimeEventInput, "organizationId">[]
) {
	await act(async () => {
		for (const input of events) {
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
		}
	});
}

/** What the browser does when the person changes to another tab, or comes back. */
async function hidePage(hidden: boolean) {
	await act(async () => {
		Object.defineProperty(page.document, "hidden", {
			value: hidden,
			configurable: true,
		});
		page.document.dispatchEvent(new page.Event("visibilitychange"));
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

async function type(
	input: HTMLInputElement | HTMLTextAreaElement,
	value: string,
) {
	await act(async () => {
		// React listens for a change it did not make itself.
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(input),
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(
			new page.Event("input", { bubbles: true }) as unknown as Event,
		);
	});
}

async function pressEnter(input: HTMLInputElement) {
	await act(async () => {
		input.form?.dispatchEvent(
			new page.Event("submit", {
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
	});
}

// The panels gather the events of a second. That second is short here.
const SHORT_SECOND_MS = 60;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((
	work: () => void,
	delay?: number,
	...rest: unknown[]
) =>
	realSetTimeout(
		work,
		delay !== undefined && delay > 700 && delay <= 1_000
			? SHORT_SECOND_MS
			: delay,
		...(rest as []),
	)) as typeof setTimeout;
// Longer than one of them, and shorter than two.
const settle = () => act(() => Bun.sleep(SHORT_SECOND_MS * 1.5));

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
	globalThis.setTimeout = realSetTimeout;
	// A closing dialog gives the focus back in a timer, which needs the page.
	await new Promise((done) => setTimeout(done, 0));
	// A dialog gives the focus back a moment after it is gone.
	await Bun.sleep(0);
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
		projects: [
			{
				id: "project-1",
				name: "Shelves",
				archivedAt: null,
				workflowApiKeyCount: 0,
				serviceApiKeyCount: 1,
			},
		],
		workflows: [],
		workflowTemplates: [],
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

function documentItem(id: string): PictureItem {
	return {
		id,
		objectKey: `uploads/${id}.png`,
		contentType: "image/png",
		sizeBytes: 1,
		createdAt: CREATED_AT,
		name: `${id}.png`,
		description: `about ${id}`,
		latestResult: null,
		projectId: "project-1",
		apiKeyId: null,
		thumbnailUrl: `http://storage.test/${id}.png?signature=1`,
	};
}

function gallery(
	documents: string[] | null,
	nextCursor: string | null = null,
	searchQuery = "",
	searchRun = 0,
	openPicture: ReactNode = null,
	more: Partial<ComponentProps<typeof DocumentGalleryPanel>> = {},
) {
	return (
		<DocumentGalleryPanel
			initialData={
				documents && { documents: documents.map(documentItem), nextCursor }
			}
			onLoaded={() => {}}
			organization={{ id: ORGANIZATION_ID, name: "Org" }}
			dashboard={{ ...dashboardData(), serviceApiKeys: [] }}
			showArchived={false}
			searchQuery={searchQuery}
			searchRun={searchRun}
			filters={{}}
			onSearchChange={() => {}}
			openPicture={openPicture}
			{...more}
		/>
	);
}

function shownDocuments(container: Element) {
	return [...container.querySelectorAll("img")].map((image) => image.alt);
}

function picturePage(id: string) {
	return (
		<PicturePage
			key={id}
			pictureId={id}
			filters={{}}
			dashboard={dashboardData()}
		/>
	);
}

const RUN_ENDED_AT = "2026-12-01T00:00:09.000Z";

const priceResult: DocumentResult = {
	runId: "run-1",
	workflowId: "workflow-1",
	workflowName: "Price Sign Check",
	state: "done",
	review: null,
	question: "Prices readable",
	answer: "Yes",
	confidence: 0.97,
	reason: null,
	advice: null,
	failedNodeKey: null,
	explanation: "Each sign was read in full.",
	decidedFrom: ["text"],
	steps: [],
	startedAt: CREATED_AT,
	finishedAt: RUN_ENDED_AT,
};

function answerDocumentDetails({
	results = [],
	found = [],
	ocrResults = [],
}: {
	results?: DocumentResult[];
	found?: DocumentFindings[];
	ocrResults?: OCRResultItem[];
} = {}) {
	answers.set(documentsData.getDocumentResults, () => ({ results }));
	answers.set(documentsData.getDocumentFindings, () => ({ results: found }));
	answers.set(documentsData.getDocumentPublication, () => ({
		isPublished: false,
		publicUrl: null,
	}));
	answers.set(documentsData.getDocumentNeighbors, () => ({
		previousId: null,
		nextId: "b",
		position: 1,
		total: 2,
	}));
	answers.set(documentsData.getDocument, ({ data }) =>
		documentItem(data.documentId as string),
	);
	answers.set(documentsData.getDocumentOCRResults, () => ({ ocrResults }));
	answers.set(documentsData.getDocumentSegmentations, () => ({
		segmentedResults: [],
	}));
}

test("a used API key changes its counter and does not run the loader", async () => {
	const { container } = await mount(() => (
		<KeysPanel dashboard={dashboardData()} showArchived={false} />
	));
	expect(container.textContent).toContain("4 requests in 24 h");

	await send({
		reason: "api-key-used",
		apiKeyId: "key-1",
		requestCount: 5,
	});
	// The loader ran one second after the event.
	await act(() => Bun.sleep(1_100));

	expect(container.textContent).toContain("5 requests in 24 h");
	expect(loaderRuns).not.toHaveBeenCalled();
});

test("the count of a key without a limit has no time window", async () => {
	const { container } = await mount(() => (
		<KeysPanel
			dashboard={dashboardData({ rateLimitEnabled: false })}
			showArchived={false}
		/>
	));
	expect(container.textContent).toContain("4 requests");
	expect(container.textContent).not.toContain("24 h");
});

test("newer loader data wins over an older counter event", async () => {
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<KeysPanel dashboard={dashboard} showArchived={false} />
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

	expect(container.textContent).toContain("9 requests in 24 h");
});

test("an unsaved key name survives a loader run", async () => {
	answers.set(listWebhookEndpoints, () => ({ endpoints: [] }));
	answers.set(listWebhookDeliveries, () => ({
		deliveries: [],
		nextCursor: null,
	}));
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<KeysPanel dashboard={dashboard} showArchived={false} />
	));
	await click(buttonWith(container, "Camera"));
	expect(buttonWith(document.body, "Save")).toBeUndefined();
	await type(inputWith(document.body, "Camera"), "Camera at the door");
	expect(buttonWith(document.body, "Save")).toBeDefined();

	dashboard = dashboardData({ enabled: false });
	await render();

	expect(inputWith(document.body, "Camera at the door")).toBeDefined();
	// The field nobody touched follows the server.
	expect(
		document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
	).toBe(false);
});

test("one save sends the changes of a key and closes it", async () => {
	answers.set(updateServiceAPIKey, () => ({}));
	answers.set(listWebhookEndpoints, () => ({ endpoints: [] }));
	answers.set(listWebhookDeliveries, () => ({
		deliveries: [],
		nextCursor: null,
	}));
	const { container } = await mount(() => (
		<KeysPanel dashboard={dashboardData()} showArchived={false} />
	));
	await click(buttonWith(container, "Camera"));
	const name = inputWith(document.body, "Camera");
	await type(name, "Door");
	await click(document.querySelector('input[type="checkbox"]'));
	await pressEnter(name);

	expect(calls.at(-1)?.data).toEqual({
		apiKeyId: "key-1",
		name: "Door",
		enabled: false,
	});
	expect(loaderRuns).toHaveBeenCalledTimes(1);
	expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a key that was not saved says why and keeps the changes", async () => {
	answers.set(updateServiceAPIKey, () => {
		throw new Error("The name is taken.");
	});
	answers.set(listWebhookEndpoints, () => {
		throw new Error("no connection");
	});
	const { container } = await mount(() => (
		<KeysPanel dashboard={dashboardData()} showArchived={false} />
	));
	await click(buttonWith(container, "Camera"));
	expect(document.body.textContent).toContain(
		"The webhooks could not be loaded.",
	);
	const name = inputWith(document.body, "Camera");
	await type(name, "Door");
	await pressEnter(name);

	expect(document.body.textContent).toContain("The name is taken.");
	expect(inputWith(document.body, "Door")).toBeDefined();
});

test("a new key loads the list at once and keeps its secret", async () => {
	const secret = "arcnem_not-a-real-key";
	answers.set(createServiceAPIKey, () => ({
		id: "key-2",
		name: "Door",
		start: "arcnem",
		prefix: null,
		value: secret,
	}));
	let dashboard = dashboardData();
	const { container, render } = await mount(() => (
		<KeysPanel dashboard={dashboard} showArchived={false} />
	));
	await click(buttonWith(container, "New key"));
	const name = document.querySelector<HTMLInputElement>(
		'input[placeholder="Warehouse backend"]',
	);
	if (!name) throw new Error("no field for the name of a new key");
	await type(name, "Door");
	await pressEnter(name);
	expect(loaderRuns).toHaveBeenCalledTimes(1);
	expect(document.body.textContent).toContain(secret);

	dashboard = dashboardData();
	const [camera] = dashboard.serviceApiKeys;
	if (!camera) throw new Error("no key to copy");
	dashboard.serviceApiKeys.unshift({ ...camera, id: "key-2", name: "Door" });
	await render();
	expect(document.body.textContent).toContain(secret);
	expect(buttonWith(container, "Door")).toBeDefined();

	await click(buttonWith(document.body, "Done"));
	expect(document.body.textContent).not.toContain(secret);
});

test("a closed dialog gives the focus back", async () => {
	let open = false;
	let working = false;
	const { container, render } = await mount(() => (
		<>
			<button type="button" disabled={working}>
				Open
			</button>
			<Dialog open={open} onClose={() => {}} title="Name">
				<input autoFocus />
			</Dialog>
		</>
	));
	const opener = buttonWith(container, "Open");
	opener?.focus();

	// A button that is disabled during its work loses the focus.
	working = true;
	await render();
	opener?.blur();
	working = false;
	open = true;
	await render();
	expect(document.activeElement?.tagName).toBe("INPUT");

	open = false;
	await render();
	// Radix gives the focus back in a timer.
	await act(() => Bun.sleep(10));
	expect(document.activeElement).toBe(opener ?? null);
});

async function mountPictureSearch(address: string) {
	const onSearchAgain = mock(() => {});
	const root = createRootRoute({
		component: () => <PictureSearch onSearchAgain={onSearchAgain} />,
	});
	const searchRouter = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/pictures" }),
			createRoute({ getParentRoute: () => root, path: "/keys" }),
		]),
		history: createMemoryHistory({ initialEntries: [address] }),
	});
	await searchRouter.load();
	const { container } = await mount(() => <Matches />, searchRouter);
	const input = container.querySelector("input");
	if (!input) throw new Error("no search field");
	return { input, onSearchAgain, searchRouter };
}

test("the search takes a number of the address as text and drops a list", async () => {
	const number = await mountPictureSearch("/keys?q=42");
	expect(number.input.value).toBe("42");
	await pressEnter(number.input);
	expect(number.searchRouter.state.location.pathname).toBe("/pictures");
	expect(number.searchRouter.state.location.search).toEqual({ q: "42" });
	expect(number.onSearchAgain).not.toHaveBeenCalled();

	await unmount?.();
	const list = await mountPictureSearch("/pictures?q=%5B1%5D");
	expect(list.input.value).toBe("");
});

test("the same search again asks for the pictures again", async () => {
	const { input, onSearchAgain } = await mountPictureSearch(
		"/pictures?q=red%20bike",
	);
	await pressEnter(input);
	expect(onSearchAgain).toHaveBeenCalledTimes(1);

	await unmount?.();
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("match")],
		nextCursor: null,
	}));
	let run = 0;
	const { render } = await mount(() => gallery([], null, "red bike", run));
	expect(countCalls(documentsData.getDocuments)).toBe(1);
	run = 1;
	await render();
	expect(countCalls(documentsData.getDocuments)).toBe(2);
});

test("search results survive new pictures", async () => {
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("match")],
		nextCursor: null,
	}));
	const { container } = await mount(() =>
		gallery(["recent-1"], null, "red bike"),
	);
	expect(shownDocuments(container)).toEqual(["about match"]);

	await send({ reason: "document-created", documentId: "recent-2" });
	await settle();
	expect(countCalls(documentsData.getDocuments)).toBe(1);

	expect(container.textContent).toContain('"red bike"');
	expect(shownDocuments(container)).toEqual(["about match"]);
});

test("the search of the address loads, tries again and ends", async () => {
	let isDown = true;
	answers.set(documentsData.getDocuments, ({ data }) => {
		if (isDown) throw new Error("search is down");
		return {
			documents: [documentItem(data.query ? "match" : "recent")],
			nextCursor: null,
		};
	});
	let query = "red bike";
	const { container, render } = await mount(() =>
		gallery(["recent"], null, query),
	);
	expect(calls.at(-1)?.data).toMatchObject({ query: "red bike" });
	expect(container.textContent).toContain("Search failed");

	isDown = false;
	await click(buttonWith(container, "Try again"));
	expect(shownDocuments(container)).toEqual(["about match"]);
	expect(container.textContent).not.toContain("Search failed");

	query = "";
	await render();
	expect(shownDocuments(container)).toEqual(["about recent"]);
});

test("loaded pages stay when new pictures arrive", async () => {
	let recent = { ids: ["a", "b"], nextCursor: "after-b" };
	answers.set(documentsData.getDocuments, ({ data }) =>
		data.cursor
			? {
					documents: [documentItem(data.cursor === "after-b" ? "c" : "d")],
					nextCursor: data.cursor === "after-b" ? "after-c" : null,
				}
			: {
					documents: recent.ids.map(documentItem),
					nextCursor: recent.nextCursor,
				},
	);
	const { container } = await mount(() => gallery(null));
	await click(buttonWith(container, "Load more"));

	recent = { ids: ["new", "a"], nextCursor: "after-a" };
	await send({ reason: "document-created", documentId: "new" });
	await settle();
	expect(shownDocuments(container)).toEqual([
		"about new",
		"about a",
		"about b",
		"about c",
	]);

	await click(buttonWith(container, "Load more"));
	expect(calls.at(-1)?.data).toEqual({
		organizationId: ORGANIZATION_ID,
		cursor: "after-c",
	});
});

test("many uploads in a second ask for the newest pictures once", async () => {
	answerDocumentDetails();
	const ids = Array.from({ length: 20 }, (_, index) => `new-${index}`);
	let recent = ["a"];
	answers.set(documentsData.getDocuments, () => ({
		documents: recent.map(documentItem),
		nextCursor: null,
	}));
	const { container } = await mount(() => gallery(null));
	recent = [...ids, "a"];
	calls.length = 0;
	const uploads = ids.map((documentId) => ({
		reason: "document-created" as const,
		documentId,
	}));
	await send(...uploads.slice(0, 10));
	await act(() => Bun.sleep(5));
	await send(...uploads.slice(10));
	await settle();

	expect(calls.map(({ fn }) => fn)).toEqual([documentsData.getDocuments]);
	expect(shownDocuments(container)).toHaveLength(21);
});

test("changed pictures below the newest page load one each second", async () => {
	answerDocumentDetails();
	let recent = ["old-1", "old-2"];
	answers.set(documentsData.getDocuments, () => ({
		documents: recent.map(documentItem),
		nextCursor: null,
	}));
	await mount(() => gallery(null));
	recent = ["new"];
	calls.length = 0;
	await send(
		{ reason: "description-upserted", documentId: "old-1" },
		{ reason: "description-upserted", documentId: "old-2" },
	);
	await settle();
	expect(calls).toHaveLength(2);
	await settle();

	expect(calls).toHaveLength(3);
	expect(
		calls
			.filter(({ fn }) => fn === documentsData.getDocument)
			.map(({ data }) => data.documentId),
	).toEqual(["old-1", "old-2"]);
});

test("a gallery that nobody sees waits, and loads once when it is seen", async () => {
	answerDocumentDetails();
	let recent = ["a"];
	answers.set(documentsData.getDocuments, () => ({
		documents: recent.map(documentItem),
		nextCursor: null,
	}));
	const { container } = await mount(() => gallery(null));
	calls.length = 0;
	try {
		await hidePage(true);
		recent = ["b", "a"];
		await send({ reason: "document-created", documentId: "b" });
		await settle();
		expect(calls).toHaveLength(0);
	} finally {
		await hidePage(false);
	}
	expect(calls).toHaveLength(1);
	expect(shownDocuments(container)).toEqual(["about b", "about a"]);
});

test("opening and closing a picture does not handle the last event again", async () => {
	answerDocumentDetails();
	let isOpen = false;
	const { container, render } = await mount(() =>
		gallery(["a", "b"], null, "", 0, isOpen ? picturePage("b") : null),
	);
	await send({ reason: "description-upserted", documentId: "a" });
	await settle();
	expect(countCalls(documentsData.getDocument)).toBe(1);

	isOpen = true;
	await render();
	expect(container.querySelector("h1")?.textContent).toBe("b.png");
	isOpen = false;
	await render();

	// The page read its own picture, once.
	expect(
		calls.filter(({ data }) => data.documentId === "a").map(({ fn }) => fn),
	).toEqual([documentsData.getDocument]);
	expect(countCalls(documentsData.getDocument)).toBe(2);
	expect(countCalls(documentsData.getDocumentOCRResults)).toBe(1);
	expect(shownDocuments(container)).toEqual(["about a", "about b"]);
});

test("the gallery catches up once after reconnects, and not when a picture opens", async () => {
	answerDocumentDetails();
	answers.set(documentsData.getDocuments, () => ({
		documents: [documentItem("a")],
		nextCursor: null,
	}));
	let isOpen = false;
	const { render } = await mount(() =>
		gallery(["a"], null, "", 0, isOpen ? picturePage("a") : null),
	);
	await reconnect();
	await reconnect();
	await reconnect();
	await settle();
	expect(countCalls(documentsData.getDocuments)).toBe(2);

	isOpen = true;
	await render();

	expect(countCalls(documentsData.getDocuments)).toBe(2);
	expect(countCalls(documentsData.getDocumentResults)).toBe(1);
});

const rowNames = (container: Element) =>
	[...container.querySelectorAll("[data-row]")].map((row) => row.textContent);

async function press(key: string) {
	await act(async () => {
		document.activeElement?.dispatchEvent(
			new page.KeyboardEvent("keydown", {
				key,
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
	});
}

test("the arrow keys go through what was found, from one list to the next", async () => {
	answerDocumentDetails({
		results: [priceResult],
		found: [
			{
				source: "ocr",
				id: "ocr-1",
				runId: "run-1",
				createdAt: CREATED_AT,
				modelLabel: null,
				findings: [
					{
						kind: "text",
						label: "Title",
						text: "KIWI",
						confidence: 0.9,
						box: [0.1, 0.1, 0.2, 0.2],
					},
				],
			},
			{
				source: "segmentation",
				id: "segmentation-1",
				runId: "run-1",
				createdAt: CREATED_AT,
				modelLabel: null,
				findings: [
					{
						kind: "area",
						label: "Oranges",
						text: null,
						confidence: 0.98,
						box: [0.5, 0.5, 0.9, 0.9],
					},
				],
			},
		],
	});
	const { container } = await mount(() => picturePage("a"));
	expect(rowNames(container)).toEqual(["KIWI90%", "Oranges98%"]);
	const current = () =>
		container.querySelector("[aria-current]")?.textContent ?? null;
	// One press of Tab reaches the lists.
	const stops = container.querySelectorAll<HTMLElement>(
		'[data-row][tabindex="0"]',
	);
	expect(stops).toHaveLength(1);

	await act(async () => stops[0]?.focus());
	expect(current()).toBe("KIWI90%");
	await press("ArrowDown");
	expect(current()).toBe("Oranges98%");
	await press("ArrowDown");
	expect(current()).toBe("Oranges98%");
	await press("Home");
	expect(current()).toBe("KIWI90%");

	// The pointer and the keys share one place, and the last one used counts.
	const point = async (text: string, movementX: number) => {
		const row = [...container.querySelectorAll<HTMLElement>("[data-row]")].find(
			(item) => item.textContent === text,
		);
		await act(async () => {
			row?.dispatchEvent(
				new page.PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
					movementX,
				}) as unknown as Event,
			);
		});
	};
	await point("Oranges98%", 3);
	expect(current()).toBe("Oranges98%");
	await press("ArrowUp");
	expect(current()).toBe("KIWI90%");
	// The list scrolled under a pointer that rests.
	await point("Oranges98%", 0);
	expect(current()).toBe("KIWI90%");

	await press("Escape");
	expect(current()).toBeNull();
});

test("a new answer waits for what was found, and an answer seen before does not", async () => {
	const results = [{ ...priceResult, runId: "run-new" }];
	answerDocumentDetails({ results });
	let showFound = (_: { results: DocumentFindings[] }) => {};
	answers.set(
		documentsData.getDocumentFindings,
		() =>
			new Promise((resolve) => {
				showFound = resolve;
			}),
	);
	const { container } = await mount(() => picturePage("a"));
	expect(container.textContent).not.toContain("97% sure");
	await act(async () => showFound({ results: [] }));
	expect(container.textContent).toContain("97% sure");
	expect(container.querySelector(".arrive")).not.toBeNull();

	await unmount?.();
	const { container: again } = await mount(() => picturePage("a"));
	expect(again.textContent).toContain("97% sure");
});

test("slow findings do not keep a new answer back for long", async () => {
	answerDocumentDetails({ results: [{ ...priceResult, runId: "run-slow" }] });
	answers.set(documentsData.getDocumentFindings, () => new Promise(() => {}));
	const { container } = await mount(() => picturePage("a"));
	expect(container.textContent).not.toContain("97% sure");
	await act(async () => Bun.sleep(450));
	expect(container.textContent).toContain("97% sure");
});

test("a result from before places shows its text and offers no outlines", async () => {
	answerDocumentDetails({
		results: [priceResult],
		found: [
			{
				source: "ocr",
				id: "ocr-1",
				runId: null,
				createdAt: CREATED_AT,
				modelLabel: null,
				findings: null,
			},
		],
		ocrResults: [
			{
				ocrResultId: "ocr-1",
				text: "USAID\nSAFETY FIRST",
				ocrCreatedAt: CREATED_AT,
			} as unknown as OCRResultItem,
		],
	});
	const { container } = await mount(() => picturePage("a"));
	expect(container.textContent).toContain("SAFETY FIRST");
	expect(rowNames(container)).toEqual([]);
	expect(container.textContent).not.toContain("On the picture");
});

test("a failed run offers to run again and not to publish", async () => {
	answerDocumentDetails({
		results: [{ ...priceResult, state: "failed", answer: null }],
	});
	const { container } = await mount(() => picturePage("a"));
	expect(container.textContent).toContain("Failed");
	expect(buttonWith(container, "Publish")).toBeUndefined();

	await unmount?.();
	answerDocumentDetails({ results: [priceResult] });
	const { container: done } = await mount(() => picturePage("a"));
	expect(buttonWith(done, "Publish result")).toBeDefined();
});

test("the gallery catches up on what happened while another tab was open", async () => {
	let recent = ["a"];
	answers.set(documentsData.getDocuments, () => ({
		documents: recent.map(documentItem),
		nextCursor: null,
	}));
	let isOpen = true;
	const { container, render } = await mount(() =>
		isOpen ? gallery(["a"]) : null,
	);
	calls.length = 0;
	isOpen = false;
	recent = ["c", "b", "a"];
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
		state: "running",
		document: null,
		documentCount: 0,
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
	// A step changes nothing in a row that is closed.
	await send({ reason: "run-step-changed", runId: "run-1" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRun)).toBe(0);
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRun)).toBe(1);

	await click(buttonWith(container, "Describe"));
	expect(countCalls(runsData.getAgentGraphRun)).toBe(1);
	expect(countCalls(runsData.getAgentGraphRunSteps)).toBe(1);

	// The steps of an open one load together.
	await send(
		{ reason: "run-step-changed", runId: "run-1" },
		{ reason: "run-step-changed", runId: "run-1" },
	);
	await settle();
	expect(countCalls(runsData.getAgentGraphRunSteps)).toBe(2);
});

test("a finished run changes the answer under its picture", async () => {
	answers.set(runsData.getAgentGraphRun, () => ({ document: { id: "a" } }));
	answers.set(documentsData.getDocument, () => ({
		...documentItem("a"),
		latestResult: { state: "done", answer: "Yes", question: "Sharp" },
	}));
	const { container } = await mount(() => gallery(["b", "a"]));
	expect(container.textContent).not.toContain("Yes");

	await send({
		reason: "run-step-changed",
		runId: "run-1",
		documentId: "a",
	});
	await settle();
	expect(countCalls(documentsData.getDocument)).toBe(0);
	await send({ reason: "run-finished", runId: "run-1", documentId: "a" });
	await settle();

	expect(countCalls(runsData.getAgentGraphRun)).toBe(0);
	expect(countCalls(documentsData.getDocument)).toBe(1);
	expect(container.textContent).toContain("YesSharp");
	expect(shownDocuments(container)).toEqual(["about b", "about a"]);
});

test("an event that does not name the picture of its run still changes the answer", async () => {
	answers.set(runsData.getAgentGraphRun, () => ({ document: { id: "a" } }));
	answers.set(documentsData.getDocument, () => ({
		...documentItem("a"),
		latestResult: { state: "done", answer: "Yes", question: "Sharp" },
	}));
	const { container } = await mount(() => gallery(["b", "a"]));
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	await settle();
	expect(container.textContent).toContain("YesSharp");
});

test("events that arrive before one render all count", async () => {
	answerDocumentDetails();
	await mount(() => picturePage("a"));
	calls.length = 0;
	await send(
		{ reason: "ocr-created", documentId: "a" },
		{ reason: "description-upserted", documentId: "a" },
		{ reason: "api-key-used", apiKeyId: "key-1", requestCount: 5 },
	);
	await settle();
	expect(new Set(calls.map(({ fn }) => fn))).toEqual(
		new Set([
			documentsData.getDocument,
			documentsData.getDocumentOCRResults,
			documentsData.getDocumentFindings,
		]),
	);
	expect(calls).toHaveLength(3);
});

test("a description of a segment loads the segments of its picture again", async () => {
	answerDocumentDetails();
	await mount(() => picturePage("a"));
	calls.length = 0;
	await send({
		reason: "description-upserted",
		documentId: "segment-1",
		sourceDocumentId: "a",
	});
	await settle();
	expect(calls.map(({ fn }) => fn)).toEqual([
		documentsData.getDocumentSegmentations,
	]);
});

test("the page of a picture loads nothing for a run on another picture", async () => {
	answerDocumentDetails({ results: [priceResult] });
	await mount(() => picturePage("a"));
	calls.length = 0;
	const run = { runId: "run-other", workflowId: "workflow-1" };
	await send(
		{ reason: "run-created", documentId: "b", ...run },
		{ reason: "run-finished", documentId: "b", ...run },
	);
	await settle();
	expect(calls).toHaveLength(0);

	await send(
		{ reason: "run-created", documentId: "a", ...run },
		{ reason: "run-step-changed", documentId: "a", ...run },
	);
	await settle();
	expect(calls.map(({ fn }) => fn)).toEqual([documentsData.getDocumentResults]);

	// An older service does not say which picture it is.
	calls.length = 0;
	await send({ reason: "run-created", runId: "run-old-service" });
	await settle();
	expect(calls.map(({ fn }) => fn)).toEqual([documentsData.getDocumentResults]);
});

function LatestRunProbe() {
	return useLatestRun(ORGANIZATION_ID, "workflow-1") ? "a run" : "no run";
}

test("an open editor asks for nothing when another workflow runs", async () => {
	answers.set(runsData.getAgentGraphRuns, () => ({
		runs: [],
		nextCursor: null,
	}));
	await mount(() => <LatestRunProbe />);
	expect(countCalls(runsData.getAgentGraphRuns)).toBe(1);
	await send({ reason: "run-finished", runId: "r", workflowId: "workflow-2" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRuns)).toBe(1);

	await send({ reason: "run-finished", runId: "r", workflowId: "workflow-1" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRuns)).toBe(2);
	// An older service does not say which workflow it is.
	await send({ reason: "run-finished", runId: "r" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRuns)).toBe(3);
});

test("many runs in a second ask for the newest runs once", async () => {
	answers.set(runsData.getAgentGraphRuns, () => ({
		runs: ["run-1", "run-2", "run-3"].map((id) => ({
			id,
			workflowName: "Describe",
			status: "running",
			startedAt: CREATED_AT,
			state: "running",
			document: null,
		})),
		nextCursor: null,
	}));
	await mount(() => (
		<RunsPanel initialData={null} organizationId={ORGANIZATION_ID} />
	));
	calls.length = 0;
	await send(
		{ reason: "run-created", runId: "run-1" },
		{ reason: "run-created", runId: "run-2" },
		{ reason: "run-created", runId: "run-3" },
	);
	await settle();
	expect(calls.map(({ fn }) => fn)).toEqual([runsData.getAgentGraphRuns]);
});

/** An answer that the test gives later. */
function later<T>() {
	const { promise, resolve } = Promise.withResolvers<T>();
	return { promise, answer: (value: T) => act(async () => resolve(value)) };
}

const manyRuns = Array.from({ length: 300 }, (_, index) => ({
	reason: "run-finished" as const,
	runId: `run-${index}`,
}));

test.each(["", "red bike"])(
	'300 runs behind a hidden tab make a few requests, searching for "%s"',
	async (query) => {
		answers.set(runsData.getAgentGraphRun, () => ({ document: { id: "a" } }));
		answerDocumentDetails();
		let answer: string | null = null;
		answers.set(documentsData.getDocuments, () => ({
			documents: ["b", "a"].map((id) => ({
				...documentItem(id),
				latestResult: answer && { state: "done", answer, question: "Sharp" },
			})),
			nextCursor: null,
		}));
		const { container } = await mount(() => gallery(null, null, query));
		calls.length = 0;
		try {
			await hidePage(true);
			answer = "Yes";
			await send(...manyRuns);
			await settle();
			expect(calls).toHaveLength(0);
		} finally {
			await hidePage(false);
		}
		await settle();
		await settle();
		expect(calls.length).toBeLessThanOrEqual(3);
		expect(container.textContent).toContain("YesSharp");
		expect(shownDocuments(container)).toEqual(["about b", "about a"]);
	},
);

test("a slow first page does not replace a newer list", async () => {
	const first = later<unknown>();
	const page = (...ids: string[]) => ({
		documents: ids.map(documentItem),
		nextCursor: null,
	});
	answers.set(documentsData.getDocuments, () => first.promise);
	const { container } = await mount(() => gallery(null));
	answers.set(documentsData.getDocuments, () => page("new", "a"));
	await send({ reason: "document-created", documentId: "new" });
	await settle();
	expect(shownDocuments(container)).toEqual(["about new", "about a"]);
	await first.answer(page("a"));
	expect(shownDocuments(container)).toEqual(["about new", "about a"]);
});

test("a refresh before the first page of a filter drops the pictures of the last one", async () => {
	const first = later<unknown>();
	const page = (...ids: string[]) => ({
		documents: ids.map(documentItem),
		nextCursor: null,
	});
	answers.set(documentsData.getDocuments, () => page("elsewhere"));
	let filters = {};
	const { container, render } = await mount(() =>
		gallery(null, null, "", 0, null, { filters }),
	);
	answers.set(documentsData.getDocuments, () => first.promise);
	filters = { project: "project-1" };
	await render();
	answers.set(documentsData.getDocuments, () => page("new", "a"));
	await send({ reason: "document-created", documentId: "new" });
	await settle();
	await first.answer(page("a"));
	expect(shownDocuments(container)).toEqual(["about new", "about a"]);
});

test("a panel that is gone asks for nothing again", async () => {
	answerDocumentDetails();
	const newest = later<unknown>();
	answers.set(documentsData.getDocuments, () => newest.promise);
	await mount(() => gallery(["old-1", "old-2"]));
	await send(
		{ reason: "description-upserted", documentId: "old-1" },
		{ reason: "description-upserted", documentId: "old-2" },
	);
	await settle();
	await unmount?.();
	calls.length = 0;
	await newest.answer({ documents: [], nextCursor: null });
	await settle();
	await settle();
	expect(calls).toHaveLength(0);

	const run = later<unknown>();
	answers.set(runsData.getAgentGraphRun, () => run.promise);
	await mount(() => gallery(["a"]));
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(countCalls(runsData.getAgentGraphRun)).toBe(1);
	await unmount?.();
	calls.length = 0;
	await run.answer({ document: { id: "a" } });
	await settle();
	await settle();
	expect(calls).toHaveLength(0);
});

// The server functions answer null when the session has another organization.
test("the pictures of another organization are not kept, and the page loads again", async () => {
	answers.set(documentsData.getDocuments, () => null);
	const onLoaded = mock(() => {});
	const { container } = await mount(() =>
		gallery(["a"], null, "", 0, null, { onLoaded }),
	);
	expect(calls.at(-1)?.data).toEqual({ organizationId: ORGANIZATION_ID });
	expect(loaderRuns).toHaveBeenCalledTimes(1);
	expect(onLoaded).not.toHaveBeenCalled();
	expect(shownDocuments(container)).toEqual(["about a"]);

	// Without a last list the first page asks in the same way.
	await unmount?.();
	await mount(() => gallery(null, null, "", 0, null, { onLoaded }));
	expect(calls.at(-1)?.data).toEqual({ organizationId: ORGANIZATION_ID });
	expect(loaderRuns).toHaveBeenCalledTimes(2);
	expect(onLoaded).not.toHaveBeenCalled();
});

test("a panel that is gone does not load the page again", async () => {
	const pictures = later<null>();
	answers.set(documentsData.getDocuments, () => pictures.promise);
	await mount(() => gallery(null));
	await unmount?.();
	await pictures.answer(null);

	const refreshed = later<null>();
	answers.set(documentsData.getDocuments, () => refreshed.promise);
	await mount(() => gallery(["a"]));
	await unmount?.();
	await refreshed.answer(null);

	const runs = later<null>();
	answers.set(runsData.getAgentGraphRuns, () => runs.promise);
	await mount(() => (
		<RunsPanel initialData={null} organizationId={ORGANIZATION_ID} />
	));
	await unmount?.();
	await runs.answer(null);
	expect(loaderRuns).not.toHaveBeenCalled();
});

test("the runs of another organization are not kept, and the page loads again", async () => {
	answers.set(runsData.getAgentGraphRuns, () => null);
	const onLoaded = mock(() => {});
	await mount(() => (
		<RunsPanel
			initialData={null}
			onLoaded={onLoaded}
			organizationId={ORGANIZATION_ID}
		/>
	));
	expect(calls.at(-1)?.data).toMatchObject({ organizationId: ORGANIZATION_ID });
	expect(loaderRuns).toHaveBeenCalledTimes(1);
	expect(onLoaded).not.toHaveBeenCalled();
});

test("pictures and runs that did not load say so and load again", async () => {
	let isUp = false;
	answers.set(documentsData.getDocuments, () => {
		if (!isUp) throw new Error("no connection");
		return { documents: [documentItem("a")], nextCursor: null };
	});
	const pictures = await mount(() => gallery(null));
	expect(pictures.container.textContent).toContain(
		"The pictures could not be loaded.",
	);
	isUp = true;
	await click(buttonWith(pictures.container, "Try again"));
	expect(shownDocuments(pictures.container)).toEqual(["about a"]);
	await unmount?.();

	isUp = false;
	answers.set(runsData.getAgentGraphRuns, () => {
		if (!isUp) throw new Error("no connection");
		return { runs: [], nextCursor: null };
	});
	const root = createRootRoute({
		component: () => (
			<RunsPanel initialData={null} organizationId={ORGANIZATION_ID} />
		),
	});
	const runsRouter = createRouter({
		routeTree: root,
		history: createMemoryHistory(),
	});
	await runsRouter.load();
	const runs = await mount(() => <Matches />, runsRouter);
	expect(runs.container.textContent).toContain("The runs could not be loaded.");
	isUp = true;
	await click(buttonWith(runs.container, "Try again"));
	expect(runs.container.textContent).toContain("No runs yet");
});

test("a failed run runs again from its row", async () => {
	const run: RunItem = {
		id: "run-1",
		agentGraphId: "workflow-1",
		workflowName: "Describe",
		status: "failed",
		error: "error in node describe: 503",
		startedAt: CREATED_AT,
		finishedAt: RUN_ENDED_AT,
		state: "failed",
		review: null,
		answer: null,
		question: null,
		reason: "The model provider did not answer",
		advice: "Wait until it works again.",
		document: {
			id: "a",
			name: "sign.png",
			description: null,
			thumbnailUrl: "http://storage.test/a.png",
		},
		documentCount: 1,
	};
	answers.set(runsData.getAgentGraphRuns, () => ({
		runs: [run],
		nextCursor: null,
	}));
	answers.set(runsData.getAgentGraphRunSteps, () => ({
		steps: [],
		error: run.error,
	}));
	answers.set(documentMutations.runDocumentWorkflow, () => ({}));
	const { container } = await mount(() => (
		<RunsPanel
			initialData={{ runs: [run], nextCursor: null }}
			organizationId={ORGANIZATION_ID}
		/>
	));
	expect(container.textContent).toContain("The model provider did not answer");
	expect(container.textContent).not.toContain("503");

	// Open, it says what to do, and has the full error.
	await click(buttonWith(container, "sign.png"));
	expect(container.textContent).toContain("Wait until it works again.");
	expect(container.textContent).toContain("503");
	await click(buttonWith(container, "sign.png"));

	await click(buttonWith(container, "Run again"));
	expect(calls.at(-1)?.data).toEqual({
		documentId: "a",
		workflowId: "workflow-1",
	});
	expect(buttonWith(container, "Run again")).toBeUndefined();
	expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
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

function resultLine(
	name: string,
	startedAt: number,
	more: Partial<ResultLine> = {},
): ResultLine {
	return {
		runId: `run-${name}-${startedAt}`,
		runCount: 1,
		workflowId: "workflow-1",
		workflowName: "Describe",
		state: "done",
		review: null,
		answer: "Yes",
		question: "Sharp",
		confidence: null,
		reason: null,
		advice: null,
		failedNodeKey: null,
		startedAt: new Date(Date.parse(CREATED_AT) + startedAt).toISOString(),
		finishedAt: null,
		document: {
			id: name,
			name: `${name}.png`,
			description: null,
			thumbnailUrl: `http://storage.test/${name}.png`,
		},
		documentCount: 1,
		...more,
	};
}

const failedLine = (name: string, startedAt: number, more = {}) =>
	resultLine(name, startedAt, {
		state: "failed",
		answer: null,
		question: null,
		reason: "The model provider refused the key",
		...more,
	});

function overviewOf(
	needs: ResultLine[],
	read: ResultLine[],
	more: Partial<Overview> = {},
): Overview {
	const page = (results: ResultLine[]) => ({
		results,
		count: results.length,
		nextCursor: null,
	});
	return {
		failing: [],
		needsPerson: page(needs),
		read: page(read),
		isReadToday: true,
		hasPictures: true,
		...more,
	};
}

let overviewMounts = 0;

// Every mount is another organization, so no test sees the answer of another.
async function mountOverview(
	answer: () => Overview,
	{
		workflowTemplates = [],
		canRunFailedAgain = false,
	}: {
		workflowTemplates?: DashboardData["workflowTemplates"];
		canRunFailedAgain?: boolean;
	} = {},
) {
	answers.set(getOverview, answer);
	overviewMounts += 1;
	const organizationId = `overview-${overviewMounts}`;
	const root = createRootRoute({
		component: () => (
			<OverviewPanel
				organizationId={organizationId}
				projects={dashboardData().projects}
				workflows={[]}
				workflowTemplates={workflowTemplates}
				canRunFailedAgain={canRunFailedAgain}
			/>
		),
	});
	const overviewRouter = createRouter({
		routeTree: root.addChildren(
			["/pictures", "/pictures/$pictureId", "/runs", "/keys"].map((path) =>
				createRoute({ getParentRoute: () => root, path }),
			),
		),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await overviewRouter.load();
	return {
		...(await mount(() => <Matches />, overviewRouter)),
		organizationId,
		overviewRouter,
	};
}

const shownLines = (container: Element) =>
	[...container.querySelectorAll("li")].map(
		(line) =>
			/(?:sign|stall|dock|ship|road|[a-f])\.png|\d+ pictures failed/.exec(
				line.textContent ?? "",
			)?.[0],
	);

test("a new result waits for the person, and a shown one changes in its place", async () => {
	let answer = overviewOf(
		[failedLine("sign", 1)],
		[
			resultLine("stall", 3, { state: "running", answer: null }),
			resultLine("dock", 2),
		],
	);
	const { container } = await mountOverview(() => answer);
	const before = ["sign.png", "stall.png", "dock.png"];
	expect(shownLines(container)).toEqual(before);
	expect(container.textContent).toContain("Reading");

	answer = overviewOf(
		[failedLine("ship", 5), failedLine("sign", 1)],
		[resultLine("road", 4), resultLine("stall", 3), resultLine("dock", 2)],
	);
	await send({ reason: "run-step-changed", runId: "run-1" });
	await send({ reason: "run-finished", runId: "run-1" });
	await send({ reason: "run-finished", runId: "run-2" });
	await settle();
	expect(countCalls(getOverview)).toBe(2);
	expect(shownLines(container)).toEqual(before);
	expect(container.textContent).not.toContain("Reading");

	await click(buttonWith(container, "Show 2 new"));
	expect(shownLines(container)).toEqual([
		"ship.png",
		"sign.png",
		"road.png",
		"stall.png",
		"dock.png",
	]);
	expect(buttonWith(container, "new")).toBeUndefined();
});

test("the overview of another organization is not shown, and the page loads again", async () => {
	const { container, organizationId, overviewRouter } = await mountOverview(
		() => overviewOf([], [resultLine("dock", 1)]),
	);
	const reload = spyOn(overviewRouter, "invalidate").mockResolvedValue(
		undefined,
	);
	answers.set(getOverview, () => null);
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(calls.at(-1)?.data).toMatchObject({ organizationId });
	expect(reload).toHaveBeenCalledTimes(1);
	expect(shownLines(container)).toEqual(["dock.png"]);
});

test("run again shows its progress in the row", async () => {
	let answer = overviewOf([failedLine("sign", 1)], [resultLine("dock", 0)]);
	answers.set(documentMutations.runDocumentWorkflow, () => ({}));
	const { container } = await mountOverview(() => answer);
	await click(buttonWith(container, "Run again"));
	expect(calls.at(-1)?.data).toEqual({
		documentId: "sign",
		workflowId: "workflow-1",
	});
	expect(container.textContent).toContain("Queued");
	expect(buttonWith(container, "Run again")).toBeUndefined();

	answer = overviewOf(
		[],
		[resultLine("sign", 9, { state: "running" }), resultLine("dock", 0)],
	);
	await send({ reason: "run-created", runId: "run-9" });
	await settle();
	expect(shownLines(container)).toEqual(["sign.png", "dock.png"]);
	expect(container.querySelector("li")?.textContent).toContain("Reading");
	expect(buttonWith(container, "new")).toBeUndefined();

	// It fails again, so the same row can be tried again.
	answer = overviewOf([failedLine("sign", 9)], [resultLine("dock", 0)]);
	await send({ reason: "run-finished", runId: "run-9" });
	await settle();
	expect(shownLines(container)).toEqual(["sign.png", "dock.png"]);
	expect(buttonWith(container, "Run again")).toBeDefined();
});

const needsHead = (container: Element) =>
	container.querySelector("h2")?.parentElement?.textContent;

const REVIEWED = {
	verdict: "right" as const,
	note: null,
	correctAnswer: null,
	by: "Ada",
	at: CREATED_AT,
};

const reviewLine = (name: string, startedAt: number, more = {}) =>
	resultLine(name, startedAt, {
		state: "needs_review",
		reason: "Sharp? Not sure, 55%",
		...more,
	});

test("Looks right removes the line, and lowers the count", async () => {
	let answer = overviewOf(
		[reviewLine("sign", 5), failedLine("stall", 4)],
		[resultLine("dock", 1)],
	);
	answers.set(runsData.reviewRun, ({ data }) => ({
		review: data.review ? REVIEWED : null,
	}));
	const { container } = await mountOverview(() => answer);
	expect(needsHead(container)).toBe("Needs you2");

	answer = overviewOf(
		[failedLine("stall", 4)],
		[reviewLine("sign", 5, { review: REVIEWED }), resultLine("dock", 1)],
	);
	await click(buttonWith(container, "Looks right"));
	expect(calls.find((call) => call.fn === runsData.reviewRun)?.data).toEqual({
		runId: "run-sign-5",
		review: { verdict: "right" },
	});
	expect(shownLines(container)).toEqual(["stall.png", "dock.png"]);
	expect(needsHead(container)).toBe("Needs you1");
	expect(document.activeElement?.textContent).toContain("stall.png");
	expect(buttonWith(container, "new")).toBeUndefined();
});

test("a second open page loses the line that another person finished", async () => {
	const lines = ["a", "b", "c", "d", "e", "f"].map((name, index) =>
		reviewLine(name, 9 - index),
	);
	const firstOf = (all: ResultLine[]) => {
		const overview = overviewOf(all.slice(0, 5), []);
		overview.needsPerson.count = all.length;
		overview.needsPerson.nextCursor = all.length > 5 ? "next" : null;
		return overview;
	};
	let answer = firstOf(lines);
	const { container } = await mountOverview(() => answer);
	const names = () => shownLines(container).map((name) => name?.[0]);
	expect(names()).toEqual(["a", "b", "c", "d", "e"]);

	// The older line fills the end, and nothing else moves.
	answer = firstOf(lines.filter((_, index) => index !== 1));
	await send({ reason: "run-reviewed", runId: lines[1]?.runId });
	await settle();
	expect(names()).toEqual(["a", "c", "d", "e", "f"]);
	expect(needsHead(container)).toBe("Needs you5");

	// Its person takes it back. It waits, as every line that comes in between.
	answer = firstOf(lines);
	await send({ reason: "run-review-undone", runId: lines[1]?.runId });
	await settle();
	expect(names()).toEqual(["a", "c", "d", "e", "f"]);
	await click(buttonWith(container, "Show 1 new"));
	expect(names()).toEqual(["a", "b", "c", "d", "e"]);

	// A new line pushes "e" out of the answer, which says nothing about "e".
	const newer = [reviewLine("ship", 20), ...lines];
	answer = firstOf(newer);
	await send({ reason: "run-finished", runId: "run-ship-20" });
	await settle();
	expect(names()).toEqual(["a", "b", "c", "d", "e"]);
	answer = firstOf(newer.filter((line) => line !== lines[4]));
	await send({ reason: "run-reviewed", runId: lines[4]?.runId });
	await settle();
	expect(names()).toEqual(["a", "b", "c", "d"]);
});

test("the last finished review shows the picture as read", async () => {
	let answer = overviewOf([reviewLine("sign", 1)], []);
	answers.set(runsData.reviewRun, () => ({ review: REVIEWED }));
	const { container } = await mountOverview(() => answer);
	answer = overviewOf([], [reviewLine("sign", 1, { review: REVIEWED })]);
	await click(buttonWith(container, "Looks right"));
	expect(container.textContent).not.toContain("Needs you");
	expect(shownLines(container)).toEqual(["sign.png"]);
	expect(container.querySelector("li")?.textContent).toContain("Looks right");
});

test("a review that is not saved leaves the line", async () => {
	answers.set(runsData.reviewRun, () => {
		throw new Error("down");
	});
	const { container } = await mountOverview(() =>
		overviewOf([reviewLine("sign", 1)], []),
	);
	await click(buttonWith(container, "Looks right"));
	expect(shownLines(container)).toEqual(["sign.png"]);
	expect(buttonWith(container, "Looks right")).toBeDefined();
});

test("the page of a picture says who agreed, and takes it back", async () => {
	let review: typeof REVIEWED | null = null;
	answerDocumentDetails();
	answers.set(documentsData.getDocumentResults, () => ({
		results: [{ ...priceResult, state: "needs_review", review }],
	}));
	answers.set(runsData.reviewRun, ({ data }) => {
		review = data.review ? REVIEWED : null;
		return { review };
	});
	const { container } = await mount(() =>
		gallery(["a"], null, "", 0, picturePage("a")),
	);
	expect(container.textContent).toContain("Needs review");
	await click(buttonWith(container, "Looks right"));
	expect(container.textContent).toContain("Looks right, says Ada");
	expect(container.textContent).not.toContain("Needs review");
	await click(buttonWith(container, "Take back"));
	expect(container.textContent).toContain("Needs review");
	expect(buttonWith(container, "Looks right")).toBeDefined();
});

test("the page of a picture says wrong, and what would be right", async () => {
	let review: RunItem["review"] = null;
	answerDocumentDetails();
	// The run was sure, and nothing asked for a review.
	answers.set(documentsData.getDocumentResults, () => ({
		results: [
			{ ...priceResult, state: "done", answer: "Yes", question: "OK", review },
		],
	}));
	answers.set(runsData.reviewRun, ({ data }) => {
		const said = data.review as typeof REVIEWED | null;
		review = said && { ...REVIEWED, ...said };
		return { review };
	});
	const { container } = await mount(() =>
		gallery(["a"], null, "", 0, picturePage("a")),
	);
	const dialog = () => document.querySelector('[role="dialog"]') as Element;
	await click(buttonWith(container, "Wrong"));
	expect(dialog().textContent).toContain("OK: Yes");
	const [answer, note] = [...dialog().querySelectorAll("input, textarea")] as [
		HTMLInputElement,
		HTMLTextAreaElement,
	];
	expect(answer.value).toBe("No");
	await type(note, "One strap is open.");
	await click(buttonWith(dialog(), "Save"));

	expect(calls.find((call) => call.fn === runsData.reviewRun)?.data).toEqual({
		runId: priceResult.runId,
		review: {
			verdict: "wrong",
			note: "One strap is open.",
			correctAnswer: "No",
		},
	});
	expect(dialog()).toBeNull();
	expect(container.textContent).toContain("Wrong, says Ada");
	expect(container.textContent).toContain("Right answer: No");
	expect(container.textContent).toContain("One strap is open.");
	expect(document.activeElement?.textContent).toBe("Take back");

	await click(buttonWith(container, "Take back"));
	expect(container.textContent).not.toContain("says Ada");
	expect(buttonWith(container, "Wrong")).toBeDefined();
});

test("a review that is not saved keeps what the person wrote", async () => {
	answerDocumentDetails();
	answers.set(documentsData.getDocumentResults, () => ({
		results: [{ ...priceResult, state: "done", review: null }],
	}));
	answers.set(runsData.reviewRun, () => {
		throw new Error("down");
	});
	const { container } = await mount(() =>
		gallery(["a"], null, "", 0, picturePage("a")),
	);
	await click(buttonWith(container, "Wrong"));
	const dialog = document.querySelector('[role="dialog"]') as Element;
	const note = dialog.querySelector("textarea") as HTMLTextAreaElement;
	await type(note, "Too dark");
	await click(buttonWith(dialog, "Save"));
	expect(document.contains(dialog)).toBe(true);
	expect(note.value).toBe("Too dark");
});

test("a running or failed run has no review", async () => {
	answerDocumentDetails();
	for (const state of ["running", "failed"]) {
		answers.set(documentsData.getDocumentResults, () => ({
			results: [{ ...priceResult, state, review: null }],
		}));
		const { container } = await mount(() =>
			gallery(["a"], null, "", 0, picturePage("a")),
		);
		expect(buttonWith(container, "Looks right")).toBeUndefined();
		expect(buttonWith(container, "Wrong")).toBeUndefined();
	}
});

test("the workflows say how often people agreed, by version, step and model", async () => {
	const workflow = (id: string, name: string) => ({
		id,
		name,
		description: null,
		archivedAt: null,
		attachedWorkflowKeyCount: 1,
		nodeTypeCounts: {
			decision: 1,
			worker: 0,
			supervisor: 0,
			condition: 0,
			tool: 0,
		},
	});
	const line = {
		workflowId: "load",
		version: "abcdef0123",
		versionSince: CREATED_AT,
		step: "Check load",
		model: "OPENAI / luna",
		right: 7,
		wrong: 1,
	};
	answers.set(runsData.getWorkflowAgreements, () => ({
		agreements: [
			line,
			{ ...line, model: "OPENAI / terra", right: 1, wrong: 0 },
			{ ...line, version: null, step: null, model: null, right: 0, wrong: 1 },
		],
	}));
	const { container } = await mount(() => (
		<WorkflowLibraryPanel
			{...({} as ComponentProps<typeof WorkflowLibraryPanel>)}
			organizationId="org-1"
			workflowTemplates={[]}
			workflows={
				[
					workflow("load", "Load check"),
					workflow("shelf", "Shelf check"),
				] as unknown as DashboardData["workflows"]
			}
			showArchived={false}
		/>
	));
	const rows = [...container.querySelectorAll("section li")]
		.map((row) => row.textContent)
		.filter((text) => text?.includes("check"));
	expect(rows[0]).toContain("80% of 10");
	expect(rows[1]).toContain("No reviews");

	await click(buttonWith(container, "80% of 10"));
	const cells = [...document.querySelectorAll('[role="dialog"] tbody tr')].map(
		(row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent),
	);
	expect(cells).toEqual([
		[
			expect.stringMatching(/^abcdef0 since \d+ \w+$/),
			"88% of 8",
			"Check load",
			"OPENAI / luna",
			"7",
			"1",
		],
		["", "100% of 1", "Check load", "OPENAI / terra", "1", "0"],
		["Not known", "0% of 1", "Not known", "Not known", "0", "1"],
	]);
});

test("a workflow that does not start leaves the button", async () => {
	answers.set(documentMutations.runDocumentWorkflow, () => {
		throw new Error("Workflow not found");
	});
	const { container } = await mountOverview(() =>
		overviewOf([failedLine("sign", 1)], []),
	);
	await click(buttonWith(container, "Run again"));
	expect(buttonWith(container, "Run again")).toBeDefined();
	expect(container.textContent).not.toContain("Queued");
});

test("equal failures are one line that links to their runs", async () => {
	const { container } = await mountOverview(() =>
		overviewOf([failedLine("sign", 1, { runCount: 47 })], []),
	);
	expect(shownLines(container)).toEqual(["47 pictures failed"]);
	expect(buttonWith(container, "Run again")).toBeUndefined();
	const link = [...container.querySelectorAll("a")].find(
		(candidate) => candidate.textContent === "See runs",
	);
	const address = new URL(link?.getAttribute("href") ?? "", page.location.href);
	expect(address.pathname).toBe("/runs");
	expect(Object.fromEntries(address.searchParams)).toEqual({
		workflow: "workflow-1",
		failure: "The model provider refused the key",
	});
});

test("five lines, then all that need a person", async () => {
	const lines = ["a", "b", "c", "d", "e", "f"].map((name, index) =>
		failedLine(name, 9 - index),
	);
	const { container } = await mountOverview(() => {
		const limit = Number(calls.at(-1)?.data.needsLimit);
		const overview = overviewOf(lines.slice(0, limit), []);
		overview.needsPerson.count = lines.length;
		overview.needsPerson.nextCursor = limit < lines.length ? "next" : null;
		return overview;
	});
	expect(shownLines(container)).toHaveLength(5);
	await click(buttonWith(container, "All that need you"));
	expect(shownLines(container)).toHaveLength(6);
	expect(buttonWith(container, "All that need you")).toBeUndefined();
});

test("slow answers are shown while newer ones are on their way", async () => {
	const lines = ["a", "b", "c", "d", "e", "f"].map((name, index) =>
		failedLine(name, 9 - index),
	);
	let isSlow = false;
	const waiting: Array<() => void> = [];
	const { container } = await mountOverview((): Overview => {
		const limit = Number(calls.at(-1)?.data.needsLimit);
		const overview = overviewOf(lines.slice(0, limit), []);
		overview.needsPerson.nextCursor = limit < lines.length ? "next" : null;
		if (!isSlow) return overview;
		return new Promise<void>((resolve) => waiting.push(resolve)).then(
			() => overview,
		) as unknown as Overview;
	});
	isSlow = true;
	await click(buttonWith(container, "All that need you"));
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(waiting).toHaveLength(2);

	await act(async () => waiting[0]?.());
	expect(shownLines(container)).toHaveLength(6);
	await act(async () => waiting[1]?.());
	expect(shownLines(container)).toHaveLength(6);
});

test("nothing that needs a person, no pictures, and a failed answer", async () => {
	let answer: () => Overview = () => {
		throw new Error("down");
	};
	const { container } = await mountOverview(() => answer());
	expect(container.textContent).toContain("could not be loaded");

	answer = () => overviewOf([], [], { hasPictures: false });
	await click(buttonWith(container, "Try again"));
	expect(container.textContent).not.toContain("Needs you");
	expect(
		[...container.querySelectorAll("button")].map(
			(button) => button.textContent,
		),
	).toEqual(["Add pictures"]);

	// The first picture has nothing to move, so it does not wait.
	answer = () => overviewOf([], [resultLine("dock", 1)]);
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(shownLines(container)).toEqual(["dock.png"]);
	expect(container.textContent).not.toContain("Needs you");
});

test("the first picture is read with a template, which becomes one workflow", async () => {
	const { container, overviewRouter } = await mountOverview(
		() => overviewOf([], [], { hasPictures: false }),
		{
			workflowTemplates: [
				{ id: "template-1", name: "Read prices", archivedAt: null },
				{ id: "template-2", name: "Read text", archivedAt: null },
			] as DashboardData["workflowTemplates"],
		},
	);
	const upload = spyOn(globalThis, "fetch").mockResolvedValue(new Response());
	answers.set(createWorkflowFromTemplate, () => ({ id: "workflow-1" }));
	answers.set(documentMutations.createDocumentUpload, () => ({
		uploadUrl: "http://storage.test/a",
		objectKey: "a",
		contentType: "image/png",
	}));
	answers.set(documentMutations.acknowledgeDocumentUpload, () => ({
		document: documentItem("a"),
	}));
	answers.set(documentMutations.runDocumentWorkflow, () => {
		throw new Error("The queue is down");
	});

	await click(container.querySelectorAll('input[type="radio"]')[1]);
	const input = container.querySelector('input[type="file"]');
	Object.defineProperty(input, "files", {
		value: [new File(["x"], "stall.png", { type: "image/png" })],
	});
	await act(async () => {
		input?.dispatchEvent(
			new page.Event("change", { bubbles: true }) as unknown as Event,
		);
	});
	// The dialog stays until the page knows the new workflow: a dialog opened
	// before that would make a second one.
	const reload = Promise.withResolvers<void>();
	const invalidate = spyOn(overviewRouter, "invalidate").mockReturnValue(
		reload.promise,
	);
	await click(buttonWith(document.body, "Add and read"));
	expect(invalidate).toHaveBeenCalledTimes(1);
	expect(buttonWith(document.body, "Adding...")?.disabled).toBe(true);
	expect(buttonWith(document.body, "Cancel")?.disabled).toBe(true);
	await act(async () => reload.resolve());
	expect(document.body.textContent).toContain(
		"Added, but not read: The queue is down",
	);

	// The second try sends no file again and makes no second workflow.
	answers.set(documentMutations.runDocumentWorkflow, () => ({}));
	await click(buttonWith(document.body, "Try again"));
	expect(buttonWith(document.body, "Try again")).toBeUndefined();
	expect(calls.filter(({ fn }) => fn === createWorkflowFromTemplate)).toEqual([
		{ fn: createWorkflowFromTemplate, data: { templateId: "template-2" } },
	]);
	expect(upload).toHaveBeenCalledTimes(1);
	expect(
		calls
			.filter(({ fn }) => fn === documentMutations.runDocumentWorkflow)
			.at(-1)?.data,
	).toEqual({ documentId: "a", workflowId: "workflow-1" });
	upload.mockRestore();
});

test("the address opens a picture that the gallery has not loaded", async () => {
	answerDocumentDetails();
	const { container } = await mount(() =>
		gallery(["a"], null, "", 0, picturePage("old")),
	);
	expect(container.querySelector("h1")?.textContent).toBe("old.png");
	expect(container.textContent).toContain("about old");
});

const failing: FailingWorkflow = {
	workflowId: "workflow-9",
	workflowName: "Satellite review",
	isFailing: true,
	runCount: 12,
	latestRunId: "run-12",
	since: CREATED_AT,
	reason: "OpenAI refused the key in OPENAI_API_KEY",
	advice: "Set a key that works.",
	canRunAgainCount: 10,
	tryOneFirst: true,
};

test("a workflow that fails every time is told, until a run works again", async () => {
	let answer = overviewOf([], [resultLine("dock", 1)], { failing: [failing] });
	const { container } = await mountOverview(() => answer);
	expect(container.textContent).toContain(failing.reason);
	expect(container.textContent).toContain("the last 12 runs failed, since");
	// A member sees it, but cannot run them again.
	expect(buttonWith(container, "Run again")).toBeUndefined();
	const link = [...container.querySelectorAll("a")].find(
		(candidate) => candidate.textContent === "See runs",
	);
	expect(link?.getAttribute("href")).toBe("/runs?failing=workflow-9");

	answer = overviewOf([], [resultLine("dock", 1)]);
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(container.textContent).not.toContain(failing.reason);
});

test("an owner runs the newest failed runs again after a confirmation", async () => {
	answers.set(runFailedAgain, ({ data }) => ({ queued: data.count }));
	let answer = overviewOf([], [], { failing: [failing] });
	const { container } = await mountOverview(() => answer, {
		canRunFailedAgain: true,
	});
	await click(buttonWith(container, "Run again"));
	expect(countCalls(runFailedAgain)).toBe(0);
	const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
	expect(dialog.textContent).toContain("10 pictures can be read again");
	expect(dialog.textContent).toContain("A failed run is left out when");

	// A new key is tried with one run.
	const field = dialog.querySelector("input") as HTMLInputElement;
	expect(field.value).toBe("1");
	expect(dialog.textContent).toContain("One run shows whether the fix worked");
	await type(field, "11");
	expect(buttonWith(dialog, "Run again")?.disabled).toBe(true);
	await type(field, "4");
	await click(buttonWith(dialog, "Run 4 again"));
	expect(calls.at(-1)).toMatchObject({
		fn: runFailedAgain,
		data: { workflowId: "workflow-9", count: 4 },
	});
	expect(document.querySelector('[role="dialog"]')).toBeNull();
	expect(buttonWith(container, "Run again")).toBeUndefined();
	expect(container.textContent).toContain("Running again");

	// It did not help: one of them failed too.
	answer = overviewOf([], [], {
		failing: [{ ...failing, runCount: 13, latestRunId: "run-13" }],
	});
	await send({ reason: "run-finished", runId: "run-1" });
	await settle();
	expect(buttonWith(container, "Run again")).toBeDefined();
});

test("a workflow that works again keeps a calm line until the rest ran", async () => {
	const left: FailingWorkflow = {
		...failing,
		isFailing: false,
		runCount: 9,
		canRunAgainCount: 9,
		tryOneFirst: false,
	};
	const answer = overviewOf([], [], { failing: [left] });
	const { container } = await mountOverview(() => answer, {
		canRunFailedAgain: true,
	});
	expect(container.textContent).toContain(
		"Satellite review · 9 failed runs can run again",
	);
	expect(container.textContent).not.toContain(failing.reason);
	await click(buttonWith(container, "Run again"));
	const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
	expect(dialog.querySelector("input")?.value).toBe("9");
	expect(dialog.textContent).not.toContain("whether the fix worked");
	await click(buttonWith(dialog, "Cancel"));

	// A member can do nothing about it.
	const member = await mountOverview(() => answer);
	expect(member.container.textContent).not.toContain("can run again");
});

// Two tools, read -> store -> END.
async function mountEditor() {
	const saved: WorkflowDraft[] = [];
	const tool = { id: "tool-1", name: "ocr", inputFields: [], outputFields: [] };
	const draftSeed: WorkflowDraft = {
		name: "Read prices",
		description: "",
		entryNode: "read",
		nodes: ["read", "store"].map((nodeKey, index) => ({
			nodeKey,
			nodeType: "tool",
			x: index * 300,
			y: 0,
			inputKey: null,
			outputKey: null,
			modelId: null,
			toolIds: [tool.id],
			config: {},
		})),
		edges: [
			{ fromNode: "read", toNode: "store" },
			{ fromNode: "store", toNode: "END" },
		],
	};
	const toolCatalog = [tool] as unknown as DashboardData["toolCatalog"];
	const modelCatalog: DashboardData["modelCatalog"] = [];
	await mount(() => (
		<WorkflowCanvasEditor
			organizationId={null}
			isOpen
			mode="workflow-create"
			draftSeed={draftSeed}
			workflow={null}
			template={null}
			modelCatalog={modelCatalog}
			toolCatalog={toolCatalog}
			canAddModels={false}
			saveMessage={null}
			creatingWorkflow={false}
			updatingWorkflowId={null}
			updatingTemplateId={null}
			onClose={() => {}}
			onCreateWorkflow={async (draft) => {
				saved.push(draft);
			}}
			onUpdateWorkflow={async () => {}}
			onUpdateTemplate={async () => {}}
		/>
	));
	const node = (nodeKey: string) =>
		document.querySelector<HTMLElement>(`[data-node="${nodeKey}"]`);
	const nameField = () =>
		document.querySelector("#canvas-node-key") as HTMLInputElement;
	const save = async () => {
		await click(buttonWith(document.body, "Save workflow"));
		const draft = saved.at(-1);
		return {
			nodeKeys: draft?.nodes.map(({ nodeKey }) => nodeKey),
			edges: draft?.edges,
		};
	};
	const config = async (nodeKey: string) => {
		await save();
		return saved.at(-1)?.nodes.find((saved) => saved.nodeKey === nodeKey)
			?.config;
	};
	return { node, nameField, save, config };
}

test("a node whose name was cleared first takes its edges to the new name", async () => {
	const { node, nameField, save } = await mountEditor();
	await click(node("store"));
	await type(nameField(), "");
	expect(nameField().value).toBe("");
	expect(document.body.textContent).toContain("A node needs a name.");
	expect(node("store")).not.toBeNull();

	await type(nameField(), "r");
	await type(nameField(), "result");
	expect(document.body.textContent).not.toContain("A node needs a name.");
	expect(await save()).toEqual({
		nodeKeys: ["read", "result"],
		edges: [
			{ fromNode: "read", toNode: "result" },
			{ fromNode: "result", toNode: "END" },
		],
	});
});

test("typing through the name of another node does not merge the two", async () => {
	const { node, nameField, save } = await mountEditor();
	await click(node("store"));
	await type(nameField(), "rea");
	for (const taken of ["read", "END"]) {
		await type(nameField(), taken);
		expect(nameField().value).toBe(taken);
		expect(document.body.textContent).toContain(
			`The name ${taken} is already used. This node is still called rea.`,
		);
	}
	await type(nameField(), "read_2");
	expect(await save()).toEqual({
		nodeKeys: ["read", "read_2"],
		edges: [
			{ fromNode: "read", toNode: "read_2" },
			{ fromNode: "read_2", toNode: "END" },
		],
	});

	// The field belongs to its node: a refused name does not go to the next one.
	await type(nameField(), "");
	await click(node("read"));
	expect(nameField().value).toBe("read");
	expect(document.body.textContent).not.toContain("A node needs a name.");
});

test("a letter on the closed list of next nodes adds no edge", async () => {
	const { node, save } = await mountEditor();
	await click(node("store"));
	const list = document.querySelector("#canvas-node-next");
	expect(list?.textContent).toContain("Add a next node");
	await act(async () => {
		list?.dispatchEvent(
			new page.KeyboardEvent("keydown", {
				key: "r",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
	});
	expect((await save()).edges).toHaveLength(2);
});

test("a clicked node has the focus, so that the keys work on it", async () => {
	const { node } = await mountEditor();
	// This click gives no focus by itself, as in Safari.
	await click(node("store"));
	expect(document.activeElement).toBe(node("store"));
});

test("settings as JSON keep what is typed until the person leaves the field", async () => {
	const { node, nameField, config } = await mountEditor();
	await click(node("store"));
	const field = () =>
		document.querySelector("#canvas-node-config-json") as HTMLTextAreaElement;
	const leave = () =>
		act(async () => {
			field().dispatchEvent(
				new page.FocusEvent("focusout", {
					bubbles: true,
				}) as unknown as Event,
			);
		});

	for (const text of [
		'{"threshold": 0}',
		'{"threshold": 0.}',
		'{"threshold": 0.0}',
		'{"threshold": 0.05}',
	]) {
		await type(field(), text);
		expect(field().value).toBe(text);
	}
	expect(document.body.textContent).not.toContain("Config JSON is invalid.");
	expect(await config("store")).toMatchObject({ threshold: 0.05 });

	// After that the field shows what the node has, with its defaults.
	await leave();
	expect(JSON.parse(field().value)).toEqual({
		threshold: 0.05,
		input_mapping: {},
		output_mapping: {},
	});

	// Text that is not JSON stays, with the reason, until the node changes.
	await type(field(), '{"threshold": ');
	await leave();
	expect(field().value).toBe('{"threshold": ');
	expect(document.body.textContent).toContain("Config JSON is invalid.");
	await type(nameField(), "keep");
	expect(JSON.parse(field().value)).toMatchObject({ threshold: 0.05 });
	expect(document.body.textContent).not.toContain("Config JSON is invalid.");

	// Another node shows its own settings.
	await type(field(), '{"threshold": 0.0}');
	await click(node("read"));
	expect(JSON.parse(field().value)).toEqual({
		input_mapping: {},
		output_mapping: {},
	});
});
