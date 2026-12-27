import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
} from "@arcnem-vision/shared";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { PageHead } from "@/components/page-head";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { FailedNotice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { ArchivedButton } from "@/features/dashboard/components/archived-button";
import type { PicturesSearch } from "@/features/dashboard/dashboard-navigation";
import type { DashboardData } from "@/features/dashboard/types";
import { useAddPictures } from "@/features/documents/components/add-pictures";
import {
	PictureGrid,
	PictureGridLoading,
	PictureTile,
} from "@/features/documents/components/picture-tile";
import { getDocumentSourceLabel } from "@/features/documents/document-facts";
import { GalleryDocumentsContext } from "@/features/documents/gallery-documents";
import {
	DASHBOARD_UPLOADS,
	toListFilters,
} from "@/features/documents/list-filters";
import {
	getDocument,
	getDocuments,
} from "@/features/documents/server/documents-data";
import type {
	DocumentsResponse,
	PictureItem,
} from "@/features/documents/types";
import { DocumentCollectionChat } from "@/features/documents-chat/components/document-collection-chat";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { refreshChanged, useGathered } from "@/features/realtime/use-gathered";
import { getAgentGraphRun } from "@/features/runs/server/runs-data";
import { useIsMounted } from "@/lib/use-is-mounted";

const ALL_PROJECTS_FILTER = "all-projects";
const ALL_SOURCES_FILTER = "all-sources";
const LOAD_FAILED = "The pictures could not be loaded.";
/** Asks for the newest pictures, where another item asks for one picture. */
const NEWEST = "newest";
const SEARCH_LIMIT = 36;
/** More runs than this in one go ask for the page instead of for each run. */
const MAX_RUN_LOOKUPS = 3;

function mergeDocuments(
	primary: PictureItem[],
	secondary: PictureItem[],
): PictureItem[] {
	const seen = new Set<string>();
	return [...primary, ...secondary].filter((document) => {
		if (seen.has(document.id)) {
			return false;
		}
		seen.add(document.id);
		return true;
	});
}

function replaceDocument(
	items: PictureItem[],
	nextDocument: PictureItem,
): PictureItem[] {
	let replaced = false;
	const nextItems = items.map((document) => {
		if (document.id !== nextDocument.id) {
			return document;
		}
		replaced = true;
		return nextDocument;
	});

	return replaced ? nextItems : items;
}

const filterClassName = "w-[calc(50%-4px)] sm:w-48";

type Filters = Pick<PicturesSearch, "project" | "source">;

export function DocumentGalleryPanel({
	initialData,
	onLoaded,
	organization,
	dashboard,
	showArchived,
	searchQuery,
	searchRun,
	filters,
	onSearchChange,
	openPicture,
}: {
	/** The newest pictures of the last visit, shown until they are loaded again. */
	initialData: DocumentsResponse | null;
	onLoaded: (newest: DocumentsResponse) => void;
	organization: { id: string; name: string };
	dashboard: Pick<
		DashboardData,
		| "projects"
		| "workflows"
		| "workflowTemplates"
		| "workflowApiKeys"
		| "serviceApiKeys"
	>;
	showArchived: boolean;
	/** What the address searches for, or an empty text. */
	searchQuery: string;
	searchRun: number;
	/** The filters of the address. */
	filters: Filters;
	/** Changes the search and the filters of the address. */
	onSearchChange: (changes: PicturesSearch) => void;
	/** The page of a picture. The gallery waits behind it as it was. */
	openPicture: ReactNode;
}) {
	const { projects, workflowApiKeys, serviceApiKeys } = dashboard;
	const fetchDocuments = useServerFn(getDocuments);
	const fetchDocument = useServerFn(getDocument);
	const fetchRun = useServerFn(getAgentGraphRun);
	const router = useRouter();
	const isMounted = useIsMounted();
	const requestIdRef = useRef(0);
	// The newest request whose answer is shown. An older answer is dropped.
	const answeredIdRef = useRef(0);
	// A search with its filters: the one asked for, and the one shown.
	const askedListRef = useRef(0);
	const shownListRef = useRef(0);
	const hasLoadedRef = useRef(false);

	const [documents, setDocuments] = useState<PictureItem[]>(
		initialData?.documents ?? [],
	);
	const [nextCursor, setNextCursor] = useState<string | null>(
		initialData?.nextCursor ?? null,
	);
	const [loadingMore, setLoadingMore] = useState(false);
	// The search that the shown documents answer.
	const [activeQuery, setActiveQuery] = useState("");
	const [searchError, setSearchError] = useState<string | null>(null);
	const [searching, setSearching] = useState(
		Boolean(!initialData || searchQuery || filters.project || filters.source),
	);
	const isSearching = searchQuery.length > 0;
	const isFiltered = Boolean(filters.project || filters.source);
	const selectedProjectFilterId = filters.project ?? ALL_PROJECTS_FILTER;
	const selectedSourceFilterValue = filters.source ?? ALL_SOURCES_FILTER;

	const projectNameById = useMemo(
		() => new Map(projects.map((project) => [project.id, project.name])),
		[projects],
	);
	const apiKeys = useMemo(
		() => [...workflowApiKeys, ...serviceApiKeys],
		[serviceApiKeys, workflowApiKeys],
	);
	const filteredApiKeys = useMemo(() => {
		if (selectedProjectFilterId === ALL_PROJECTS_FILTER) {
			return apiKeys;
		}
		return apiKeys.filter(
			(apiKey) => apiKey.projectId === selectedProjectFilterId,
		);
	}, [apiKeys, selectedProjectFilterId]);

	// Puts the newest documents on top and keeps the older pages below them. When
	// the two meet, loading goes on from the last page that was loaded.
	const applyNewestDocuments = useEffectEvent((newest: DocumentsResponse) => {
		const loadedIds = new Set(documents.map((document) => document.id));
		setDocuments((prev) => mergeDocuments(newest.documents, prev));
		if (!newest.documents.some((document) => loadedIds.has(document.id))) {
			setNextCursor((prev) => newest.nextCursor ?? prev);
		}
	});

	// A key belongs to one project, so another project ends the filter on the key.
	const changeProject = (project: string | undefined) =>
		onSearchChange({
			project,
			source:
				!project ||
				filters.source === DASHBOARD_UPLOADS ||
				apiKeys.some(
					(apiKey) =>
						apiKey.id === filters.source && apiKey.projectId === project,
				)
					? filters.source
					: undefined,
		});

	// The address can name a project or a key that is gone.
	const dropUnknownFilters = useEffectEvent(() => {
		const project = projects.some(({ id }) => id === filters.project)
			? filters.project
			: undefined;
		const source =
			filters.source === DASHBOARD_UPLOADS ||
			apiKeys.some(
				(apiKey) =>
					apiKey.id === filters.source &&
					(!project || apiKey.projectId === project),
			)
				? filters.source
				: undefined;
		if (project !== filters.project || source !== filters.source) {
			onSearchChange({ project, source });
		}
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: these can make a filter unknown
	useEffect(() => {
		dropUnknownFilters();
	}, [apiKeys, projects, filters.project, filters.source]);

	/** Shows the first page of a list, unless what is shown is newer. */
	const showFirstPage = useEffectEvent(
		(
			result: DocumentsResponse,
			{ requestId, list }: { requestId: number; list: number },
		) => {
			if (askedListRef.current !== list || requestId < answeredIdRef.current) {
				return false;
			}
			answeredIdRef.current = requestId;
			setSearchError(null);
			if (shownListRef.current !== list) {
				shownListRef.current = list;
				setDocuments(result.documents);
				setNextCursor(result.nextCursor);
				setActiveQuery(searchQuery);
				setSearching(false);
			} else if (isSearching) {
				// The matches keep their places while the person looks at them.
				setDocuments((prev) => result.documents.reduce(replaceDocument, prev));
			} else {
				applyNewestDocuments(result);
			}
			if (!isSearching && !isFiltered) onLoaded(result);
			return true;
		},
	);

	const buildDocumentsRequestData = ({
		cursor,
		limit,
		query,
	}: {
		cursor?: string;
		limit?: number;
		query?: string;
	}) => ({
		organizationId: organization.id,
		...(cursor ? { cursor } : {}),
		...(limit ? { limit } : {}),
		...(query?.trim() ? { query: query.trim() } : {}),
		...toListFilters(filters),
	});

	const fetchFirstPage = () =>
		fetchDocuments({
			data: buildDocumentsRequestData({
				query: searchQuery,
				limit: isSearching ? SEARCH_LIMIT : undefined,
			}),
		});

	// Loads the first page for the current search and filters.
	const loadFirstPage = useEffectEvent(async () => {
		const requestId = ++requestIdRef.current;
		const list = requestId;
		askedListRef.current = list;
		setSearching(true);
		setSearchError(null);
		// A refresh in the meantime can have shown the list already.
		const isWaiting = () =>
			askedListRef.current === list && shownListRef.current !== list;
		try {
			const result = await fetchFirstPage();
			if (result) {
				showFirstPage(result, { requestId, list });
				return;
			}
			// The page shows the active organization after this.
			if (isMounted()) await router.invalidate();
		} catch {
			// Said below.
		}
		if (!isWaiting()) return;
		setSearchError(isSearching ? "Search failed." : LOAD_FAILED);
		setSearching(false);
	});

	const refreshDocumentById = useEffectEvent(async (documentId: string) => {
		try {
			const nextDocument = await fetchDocument({ data: { documentId } });
			setDocuments((prev) => replaceDocument(prev, nextDocument));
			return nextDocument;
		} catch {
			return null;
		}
	});

	const refreshImageLink = async (documentId: string) => {
		try {
			const { thumbnailUrl } = await fetchDocument({ data: { documentId } });
			setDocuments((prev) =>
				prev.map((document) =>
					document.id === documentId ? { ...document, thumbnailUrl } : document,
				),
			);
		} catch {
			// The card already says that the image did not load.
		}
	};

	const refreshRecentDocuments = useEffectEvent(async () => {
		const requestId = ++requestIdRef.current;
		const list = askedListRef.current;
		try {
			const result = await fetchFirstPage();
			if (!result) {
				if (isMounted()) await router.invalidate();
				return null;
			}
			return showFirstPage(result, { requestId, list })
				? result.documents.map((document) => document.id)
				: null;
		} catch {
			// The next event or the next visit asks again.
			return null;
		}
	});
	const addPictures = useAddPictures({
		projects,
		workflows: dashboard.workflows,
		workflowTemplates: dashboard.workflowTemplates,
		onAdded: () => {
			// A new picture is on top only without a search or a filter.
			if (isSearching || isFiltered) {
				onSearchChange({ q: undefined, project: undefined, source: undefined });
			} else {
				void refreshRecentDocuments();
			}
		},
	});

	// The gallery waits while a picture is open over it.
	const isShown = openPicture === null;
	const refreshSoon = useGathered<string>((items) => {
		void refreshChanged(
			documents.map(({ id }) => id).filter((id) => items.has(id)),
			{
				isPageAsked: items.has(NEWEST),
				loadPage: isSearching ? null : refreshRecentDocuments,
				loadOne: refreshDocumentById,
				askAgain: refreshSoon,
				isMounted,
			},
		);
	}, isShown);

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.documents, (event) => {
		if (event.documentId) refreshSoon(event.documentId);
		if (event.reason === DASHBOARD_REALTIME_REASON.documentCreated) {
			refreshSoon(NEWEST);
		}
	});

	// An event without a document is of a run on several, or comes from a service
	// that does not name it yet. The answer is under the first picture of the run.
	const findPictureSoon = useGathered<string>((runIds) => {
		if (runIds.size > MAX_RUN_LOOKUPS) {
			void refreshRecentDocuments();
			return;
		}
		for (const runId of runIds) {
			void fetchRun({ data: { runId } })
				.then((run) => run?.document && refreshSoon(run.document.id))
				.catch(() => {});
		}
	}, isShown);

	// A run changes the answer under its picture.
	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, (event) => {
		if (event.reason === DASHBOARD_REALTIME_REASON.runStepChanged) return;
		if (event.documentId) refreshSoon(event.documentId);
		else if (event.runId) findPictureSoon(event.runId);
	});

	useDashboardRealtimeReconnect(() => refreshSoon(NEWEST));

	const loadMore = async () => {
		if (!nextCursor || loadingMore || isSearching) return;
		setLoadingMore(true);
		try {
			const result = await fetchDocuments({
				data: buildDocumentsRequestData({ cursor: nextCursor }),
			});
			if (!result) {
				if (isMounted()) await router.invalidate();
				return;
			}
			setDocuments((prev) => mergeDocuments(prev, result.documents));
			setNextCursor(result.nextCursor);
		} catch {
			toast.error("More pictures could not be loaded.");
		} finally {
			setLoadingMore(false);
		}
	};

	// The pictures of the last visit stay in sight while the newest ones load.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a changed filter and a repeated search load again
	useEffect(() => {
		const isFirst = !hasLoadedRef.current;
		hasLoadedRef.current = true;
		if (isFirst && initialData && !searchQuery && !isFiltered) {
			void refreshRecentDocuments();
		} else {
			void loadFirstPage();
		}
	}, [
		searchQuery,
		searchRun,
		selectedProjectFilterId,
		selectedSourceFilterValue,
	]);

	const isEmptyOrganization =
		documents.length === 0 &&
		!searching &&
		!searchError &&
		!isSearching &&
		!isFiltered;

	return (
		<GalleryDocumentsContext
			value={{ documents, isSearchResult: isSearching && !searching }}
		>
			{openPicture}
			<div hidden={openPicture !== null}>
				<PageHead title="Pictures">
					<ArchivedButton showArchived={showArchived} />
					{isEmptyOrganization ? null : addPictures.addButton}
				</PageHead>
				{addPictures.addDialog}

				{isEmptyOrganization ? null : (
					<div className="mb-6 flex flex-wrap items-center gap-2">
						<Select
							value={selectedProjectFilterId}
							onValueChange={(value) =>
								changeProject(value === ALL_PROJECTS_FILTER ? undefined : value)
							}
						>
							<SelectTrigger aria-label="Project" className={filterClassName}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL_PROJECTS_FILTER}>
									All projects
								</SelectItem>
								{projects.map((project) => (
									<SelectItem key={project.id} value={project.id}>
										{project.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select
							value={selectedSourceFilterValue}
							onValueChange={(value) =>
								onSearchChange({
									source: value === ALL_SOURCES_FILTER ? undefined : value,
								})
							}
						>
							<SelectTrigger aria-label="Source" className={filterClassName}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL_SOURCES_FILTER}>All sources</SelectItem>
								<SelectItem value={DASHBOARD_UPLOADS}>
									Dashboard uploads
								</SelectItem>
								{filteredApiKeys.map((apiKey) => (
									<SelectItem key={apiKey.id} value={apiKey.id}>
										{selectedProjectFilterId === ALL_PROJECTS_FILTER
											? `${getDocumentSourceLabel(apiKey)} · ${projectNameById.get(apiKey.projectId) ?? "Unknown project"}`
											: getDocumentSourceLabel(apiKey)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{activeQuery && !searching ? (
							<div className="flex w-full min-w-0 items-center gap-2 text-sm sm:ml-2 sm:w-auto sm:flex-1">
								<p className="min-w-0 truncate text-secondary-foreground">
									Closest to{" "}
									<span className="font-medium text-foreground">
										"{activeQuery}"
									</span>
								</p>
								<Button
									variant="ghost"
									onClick={() => onSearchChange({ q: undefined })}
								>
									Clear search
								</Button>
							</div>
						) : null}
					</div>
				)}

				{searchError ? (
					<FailedNotice
						className="mb-6"
						onTryAgain={async () => loadFirstPage()}
					>
						{searchError}
					</FailedNotice>
				) : null}

				{searching ? (
					<PictureGridLoading />
				) : documents.length > 0 ? (
					<>
						<PictureGrid>
							{documents.map((picture) => (
								<PictureTile
									key={picture.id}
									picture={picture}
									name={picture.name ?? "Picture"}
									result={picture.latestResult}
									time={picture.createdAt}
									onImageError={() => void refreshImageLink(picture.id)}
								/>
							))}
						</PictureGrid>
						{nextCursor && !isSearching ? (
							<div className="mt-8 flex justify-center">
								<Button
									variant="outline"
									onClick={loadMore}
									disabled={loadingMore}
								>
									{loadingMore ? "Loading..." : "Load more"}
								</Button>
							</div>
						) : null}
					</>
				) : searchError ? null : isEmptyOrganization ? (
					addPictures.firstPicture
				) : activeQuery ? (
					<Empty title="No picture matches">Try other words.</Empty>
				) : (
					<Empty title="No pictures here">
						<Button
							variant="outline"
							className="mt-2"
							onClick={() =>
								onSearchChange({ project: undefined, source: undefined })
							}
						>
							Show all pictures
						</Button>
					</Empty>
				)}

				{isEmptyOrganization ? null : (
					<DocumentCollectionChat
						organizationId={organization.id}
						organizationName={organization.name}
					/>
				)}
			</div>
		</GalleryDocumentsContext>
	);
}
