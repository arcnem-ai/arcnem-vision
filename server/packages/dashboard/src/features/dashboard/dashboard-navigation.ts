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
};

function isTrue(value: unknown) {
	return value === true || value === "true";
}

export function parseDashboardSearch(
	search: Record<string, unknown>,
): DashboardSearch {
	return isTrue(search.showArchived) ? { showArchived: true } : {};
}

export function parsePicturesSearch(
	search: Record<string, unknown>,
): PicturesSearch {
	// The router reads a search for `42` or `true` as a number or a boolean.
	const q = ["string", "number", "boolean"].includes(typeof search.q)
		? String(search.q).trim()
		: "";
	return q ? { q } : {};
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
