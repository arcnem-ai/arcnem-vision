import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
} from "@arcnem-vision/shared";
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
	useDashboardRealtime,
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { getAgentGraphRun } from "@/features/runs/server/runs-data";

const ALL_PROJECTS_FILTER = "all-projects";
const ALL_SOURCES_FILTER = "all-sources";
const LOAD_FAILED = "The pictures could not be loaded.";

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
	organization,
	dashboard,
	showArchived,
	searchQuery,
	searchRun,
	filters,
	onSearchChange,
	openPicture,
}: {
	/** Null when the pictures could not be loaded. */
	initialData: DocumentsResponse | null;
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
	const { lastEvent, reconnectCount } = useDashboardRealtime();
	const fetchDocuments = useServerFn(getDocuments);
	const fetchDocument = useServerFn(getDocument);
	const fetchRun = useServerFn(getAgentGraphRun);
	const documentsRequestIdRef = useRef(0);
	const hasAppliedInitialScopeRef = useRef(false);
	const appliedInitialDataRef = useRef(initialData);

	const [documents, setDocuments] = useState<PictureItem[]>(
		initialData?.documents ?? [],
	);
	const [nextCursor, setNextCursor] = useState<string | null>(
		initialData?.nextCursor ?? null,
	);
	const [loadingMore, setLoadingMore] = useState(false);
	// The search that the shown documents answer.
	const [activeQuery, setActiveQuery] = useState("");
	const [searchError, setSearchError] = useState<string | null>(
		initialData ? null : LOAD_FAILED,
	);
	const [searching, setSearching] = useState(
		Boolean(searchQuery || filters.project || filters.source),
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

	// The loader reads recent documents without a search or a filter.
	const applyLoaderData = useEffectEvent((newest: DocumentsResponse) => {
		if (!isSearching && !isFiltered) {
			applyNewestDocuments(newest);
			setSearchError(null);
		}
	});

	useEffect(() => {
		if (appliedInitialDataRef.current === initialData) return;
		appliedInitialDataRef.current = initialData;
		if (initialData) applyLoaderData(initialData);
	}, [initialData]);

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

	const buildDocumentsRequestData = ({
		cursor,
		limit,
		query,
	}: {
		cursor?: string;
		limit?: number;
		query?: string;
	}) => ({
		...(cursor ? { cursor } : {}),
		...(limit ? { limit } : {}),
		...(query?.trim() ? { query: query.trim() } : {}),
		...toListFilters(filters),
	});

	// Loads the first page for the current search and filters.
	const loadFirstPage = useEffectEvent(async () => {
		const nextQuery = searchQuery;
		const requestId = ++documentsRequestIdRef.current;
		setSearching(true);
		setSearchError(null);
		try {
			const result = await fetchDocuments({
				data: buildDocumentsRequestData({
					query: nextQuery,
					limit: nextQuery ? 36 : undefined,
				}),
			});
			if (documentsRequestIdRef.current !== requestId) return;
			setDocuments(result.documents);
			setNextCursor(result.nextCursor);
			setActiveQuery(nextQuery);
		} catch {
			if (documentsRequestIdRef.current !== requestId) return;
			setSearchError(nextQuery ? "Search failed." : LOAD_FAILED);
		} finally {
			if (documentsRequestIdRef.current === requestId) setSearching(false);
		}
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
		try {
			const result = await fetchDocuments({
				data: buildDocumentsRequestData({}),
			});
			applyNewestDocuments(result);
		} catch {
			// The next event or the next visit asks again.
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

	// Changing the tab does not run the loader, so the data can be older than the
	// events that came while another tab was open.
	const catchUpAfterOpening = useEffectEvent(() => {
		if (!isSearching && (lastEvent || reconnectCount > 0)) {
			void refreshRecentDocuments();
		}
	});

	useEffect(() => {
		catchUpAfterOpening();
	}, []);

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.documents, (event) => {
		void (async () => {
			if (event.documentId) {
				await refreshDocumentById(event.documentId);
			}

			if (
				!isSearching &&
				event.reason === DASHBOARD_REALTIME_REASON.documentCreated
			) {
				await refreshRecentDocuments();
			}
		})();
	});

	// A run changes the answer under its picture. Its event names only the run.
	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, (event) => {
		const { runId, reason } = event;
		if (!runId || reason === DASHBOARD_REALTIME_REASON.runStepChanged) return;
		void (async () => {
			const run = await fetchRun({ data: { runId } }).catch(() => null);
			const documentId = run?.document?.id;
			if (documents.some((document) => document.id === documentId)) {
				await refreshDocumentById(documentId as string);
			}
		})();
	});

	useDashboardRealtimeReconnect(() => {
		if (!isSearching) void refreshRecentDocuments();
	});

	const loadMore = async () => {
		if (!nextCursor || loadingMore || isSearching) return;
		setLoadingMore(true);
		try {
			const result = await fetchDocuments({
				data: buildDocumentsRequestData({ cursor: nextCursor }),
			});
			setDocuments((prev) => mergeDocuments(prev, result.documents));
			setNextCursor(result.nextCursor);
		} catch {
			toast.error("More pictures could not be loaded.");
		} finally {
			setLoadingMore(false);
		}
	};

	// The first page comes with the loader, unless the address has a search
	// or a filter.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a changed filter and a repeated search load again
	useEffect(() => {
		const isFirst = !hasAppliedInitialScopeRef.current;
		hasAppliedInitialScopeRef.current = true;
		if (isFirst && !searchQuery && !isFiltered) return;
		void loadFirstPage();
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
