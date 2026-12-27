export const dashboardSections = [
	{ to: "/", label: "Overview" },
	{ to: "/pictures", label: "Pictures" },
	{ to: "/workflows", label: "Workflows" },
	{ to: "/runs", label: "Runs" },
	{ to: "/keys", label: "Keys" },
] as const;

export type DashboardSearch = {
	/** Only in the address while archived items are shown. */
	showArchived?: true;
};

export type PicturesSearch = {
	/** What the person searched for. */
	q?: string;
	/** The project whose pictures are shown; all without it. */
	project?: string;
	/** The API key that sent the pictures, or `dashboard-uploads`. */
	source?: string;
};

export type RunsSearch = {
	/** The workflow of a notice on the overview: only its latest failed runs. */
	failing?: string;
	/** Both together name one line of equal failures on the overview. */
	workflow?: string;
	failure?: string;
};

function isTrue(value: unknown) {
	return value === true || value === "true";
}

export function parseDashboardSearch(
	search: Record<string, unknown>,
): DashboardSearch {
	return isTrue(search.showArchived) ? { showArchived: true } : {};
}

// The router reads a text such as `42` or `true` as a number or a boolean.
function readText(value: unknown) {
	return ["string", "number", "boolean"].includes(typeof value)
		? String(value).trim()
		: "";
}

export function parsePicturesSearch(
	search: Record<string, unknown>,
): PicturesSearch {
	const found = {
		q: readText(search.q),
		project: readText(search.project),
		source: readText(search.source),
	};
	return Object.fromEntries(Object.entries(found).filter(([, text]) => text));
}

export function parseRunsSearch(search: Record<string, unknown>): RunsSearch {
	const failing = readText(search.failing);
	if (failing) return { failing };
	const workflow = readText(search.workflow);
	const failure = readText(search.failure);
	return workflow && failure ? { workflow, failure } : {};
}

// Before each section had its own address, `/?tab=` named it.
const sectionByOldTab = {
	"project-view": "/keys",
	"workflow-view": "/workflows",
	"documents-view": "/pictures",
	"runs-view": "/runs",
} as const;

export function sectionOfOldLink(search: unknown) {
	const tab =
		search && typeof search === "object" && "tab" in search ? search.tab : null;
	return typeof tab === "string" && Object.hasOwn(sectionByOldTab, tab)
		? sectionByOldTab[tab as keyof typeof sectionByOldTab]
		: null;
}
