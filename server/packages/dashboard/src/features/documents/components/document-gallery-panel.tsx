import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
} from "@arcnem-vision/shared";
import { Link, useHydrated } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Plus } from "lucide-react";
import {
	type ChangeEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { PageHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ArchivedButton } from "@/features/dashboard/components/archived-button";
import type { PicturesSearch } from "@/features/dashboard/dashboard-navigation";
import type { DashboardData, StatusMessage } from "@/features/dashboard/types";
import {
	PictureImage,
	pictureGridClassName,
} from "@/features/documents/components/picture-image";
import {
	formatBytes,
	formatFileType,
	formatShortDate,
	getDocumentSourceLabel,
} from "@/features/documents/document-facts";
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
	DocumentItem,
	DocumentsResponse,
} from "@/features/documents/types";
import {
	PICTURE_TYPES,
	useUploadPicture,
} from "@/features/documents/use-upload-picture";
import { DocumentCollectionChat } from "@/features/documents-chat/components/document-collection-chat";
import {
	useDashboardRealtime,
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { cn } from "@/lib/utils";

const ALL_PROJECTS_FILTER = "all-projects";
const ALL_SOURCES_FILTER = "all-sources";
function formatSemanticMatch(distance: number): string {
	const similarity = Math.max(0, Math.min(1, 1 - distance));
	return `${Math.round(similarity * 100)}% match`;
}

function mergeDocuments(
	primary: DocumentItem[],
	secondary: DocumentItem[],
): DocumentItem[] {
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
	items: DocumentItem[],
	nextDocument: DocumentItem,
): DocumentItem[] {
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

function DocumentCard({
	doc,
	onImageError,
	projectName,
	sourceLabel,
}: {
	doc: DocumentItem;
	onImageError: () => void;
	projectName: string;
	sourceLabel: string;
}) {
	const isHydrated = useHydrated();

	return (
		<Link
			to="/pictures/$pictureId"
			params={{ pictureId: doc.id }}
			search={(previous) => previous}
			className="block min-w-0 self-start rounded-lg"
		>
			<div className="relative aspect-322/190 overflow-hidden rounded-lg bg-muted">
				<PictureImage
					url={doc.thumbnailUrl}
					alt={doc.description ?? "Document image"}
					onError={onImageError}
				/>
				{doc.distance != null ? (
					<Badge className="absolute top-2 right-2 bg-background text-foreground">
						{formatSemanticMatch(doc.distance)}
					</Badge>
				) : null}
			</div>
			<p
				className={cn(
					"mt-2.5 line-clamp-2",
					!doc.description && "text-muted-foreground",
				)}
			>
				{doc.description ?? "No description yet"}
			</p>
			<p className="mt-0.5 truncate text-sm text-muted-foreground">
				{projectName} · {sourceLabel}
			</p>
			<p className="flex justify-between gap-2 text-sm text-muted-foreground tabular-nums">
				<span>
					{formatFileType(doc.contentType)} · {formatBytes(doc.sizeBytes)}
				</span>
				{/* The server does not know the time zone of the reader. */}
				<span>{isHydrated ? formatShortDate(doc.createdAt) : null}</span>
			</p>
		</Link>
	);
}

function LoadingSkeleton() {
	return (
		<div className={pictureGridClassName}>
			{["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => (
				<div key={key}>
					<Skeleton className="aspect-322/190 w-full rounded-lg" />
					<Skeleton className="mt-3 h-4 w-full" />
					<Skeleton className="mt-2 h-4 w-2/3" />
				</div>
			))}
		</div>
	);
}

type Filters = Pick<PicturesSearch, "project" | "source">;

export function DocumentGalleryPanel({
	initialData,
	organizationId,
	organizationName,
	projects,
	workflowApiKeys,
	serviceApiKeys,
	showArchived,
	searchQuery,
	searchRun,
	onClearSearch,
	filters,
	onFiltersChange,
	onAdded,
	openPicture,
}: {
	initialData: DocumentsResponse;
	organizationId: string;
	organizationName: string;
	projects: DashboardData["projects"];
	workflowApiKeys: DashboardData["workflowApiKeys"];
	serviceApiKeys: DashboardData["serviceApiKeys"];
	showArchived: boolean;
	/** What the address searches for, or an empty text. */
	searchQuery: string;
	searchRun: number;
	onClearSearch: () => void;
	/** The filters of the address. */
	filters: Filters;
	onFiltersChange: (filters: Filters) => void;
	/** Opens a picture that was added, in the list of the uploads. */
	onAdded: (documentId: string, filters: Filters) => void;
	/** The page of a picture. The gallery waits behind it as it was. */
	openPicture: ReactNode;
}) {
	const { lastEvent, reconnectCount } = useDashboardRealtime();
	const fetchDocuments = useServerFn(getDocuments);
	const fetchDocument = useServerFn(getDocument);
	const uploadPicture = useUploadPicture();
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const documentsRequestIdRef = useRef(0);
	const hasAppliedInitialScopeRef = useRef(false);
	const appliedInitialDataRef = useRef(initialData);

	const [documents, setDocuments] = useState<DocumentItem[]>(
		initialData.documents,
	);
	const [nextCursor, setNextCursor] = useState<string | null>(
		initialData.nextCursor,
	);
	const [loadingMore, setLoadingMore] = useState(false);
	// The search that the shown documents answer.
	const [activeQuery, setActiveQuery] = useState("");
	const [searchError, setSearchError] = useState<string | null>(null);
	const [searching, setSearching] = useState(
		Boolean(searchQuery || filters.project || filters.source),
	);
	const [uploadProjectId, setUploadProjectId] = useState(projects[0]?.id ?? "");
	const [uploadStatusMessage, setUploadStatusMessage] =
		useState<StatusMessage | null>(null);
	const [uploading, setUploading] = useState(false);
	const isSearching = searchQuery.length > 0;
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
	const apiKeysById = useMemo(
		() => new Map(apiKeys.map((apiKey) => [apiKey.id, apiKey])),
		[apiKeys],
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
		if (
			!isSearching &&
			selectedProjectFilterId === ALL_PROJECTS_FILTER &&
			selectedSourceFilterValue === ALL_SOURCES_FILTER
		) {
			applyNewestDocuments(newest);
		}
	});

	useEffect(() => {
		if (appliedInitialDataRef.current === initialData) return;
		appliedInitialDataRef.current = initialData;
		applyLoaderData(initialData);
	}, [initialData]);

	useEffect(() => {
		if (!projects.some((project) => project.id === uploadProjectId)) {
			setUploadProjectId(projects[0]?.id ?? "");
		}
	}, [projects, uploadProjectId]);

	// A key belongs to one project, so another project ends the filter on the key.
	const changeProject = (project: string | undefined) =>
		onFiltersChange({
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
			onFiltersChange({ project, source });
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
		inFilters = filters,
	}: {
		cursor?: string;
		limit?: number;
		query?: string;
		inFilters?: Filters;
	}) => ({
		...(cursor ? { cursor } : {}),
		...(limit ? { limit } : {}),
		...(query?.trim() ? { query: query.trim() } : {}),
		...toListFilters(inFilters),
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
			setSearchError(
				nextQuery ? "Search failed." : "Unable to refresh pictures.",
			);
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
			return result;
		} catch {
			return null;
		}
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
			// silently fail, user can retry
		} finally {
			setLoadingMore(false);
		}
	};

	const onUploadRequested = () => {
		fileInputRef.current?.click();
	};

	const onFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;

		if (!uploadProjectId) {
			setUploadStatusMessage({
				tone: "error",
				text: "Choose a project first.",
			});
			return;
		}

		setUploading(true);
		setUploadStatusMessage(null);
		try {
			const document = await uploadPicture(file, uploadProjectId);
			const uploadFilters = {
				project: document.projectId,
				source: DASHBOARD_UPLOADS,
			};
			let refreshedDocuments = mergeDocuments([document], documents);
			let refreshedCursor = nextCursor;
			try {
				const latest = await fetchDocuments({
					data: buildDocumentsRequestData({
						inFilters: uploadFilters,
					}),
				});
				refreshedDocuments = mergeDocuments([document], latest.documents);
				refreshedCursor = latest.nextCursor;
			} catch {
				// Keep the optimistic document list when refresh fails.
			}

			setDocuments(refreshedDocuments);
			setNextCursor(refreshedCursor);
			setSearchError(null);
			onAdded(document.id, uploadFilters);
		} catch (error) {
			setUploadStatusMessage({
				tone: "error",
				text: error instanceof Error ? error.message : "Image upload failed.",
			});
		} finally {
			setUploading(false);
		}
	};

	// The first page comes with the loader, unless the address has a search
	// or a filter.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a changed filter and a repeated search load again
	useEffect(() => {
		const isFirst = !hasAppliedInitialScopeRef.current;
		hasAppliedInitialScopeRef.current = true;
		if (isFirst && !searchQuery && !filters.project && !filters.source) return;
		void loadFirstPage();
	}, [
		searchQuery,
		searchRun,
		selectedProjectFilterId,
		selectedSourceFilterValue,
	]);

	return (
		<GalleryDocumentsContext
			value={{ documents, isSearchResult: isSearching && !searching }}
		>
			{openPicture}
			<div hidden={openPicture !== null}>
				<PageHead title="Pictures">
					<ArchivedButton showArchived={showArchived} />
					<input
						ref={fileInputRef}
						type="file"
						accept={PICTURE_TYPES.join(",")}
						className="hidden"
						onChange={onFileSelected}
					/>
					<Button
						title="JPG, PNG or WebP, up to 10 MB"
						onClick={onUploadRequested}
						disabled={!uploadProjectId || uploading}
					>
						{uploading ? <Loader2 className="animate-spin" /> : <Plus />}
						{uploading ? "Uploading..." : "Add picture"}
					</Button>
				</PageHead>

				<div className="mb-6 flex flex-wrap items-end gap-x-4 gap-y-3">
					<div className="w-full sm:w-48">
						<Label htmlFor="pictures-project">Project</Label>
						<Select
							value={selectedProjectFilterId}
							onValueChange={(value) =>
								changeProject(value === ALL_PROJECTS_FILTER ? undefined : value)
							}
						>
							<SelectTrigger id="pictures-project">
								<SelectValue placeholder="All projects" />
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
					</div>
					<div className="w-full sm:w-64">
						<Label htmlFor="pictures-source">Source</Label>
						<Select
							value={selectedSourceFilterValue}
							onValueChange={(value) =>
								onFiltersChange({
									...filters,
									source: value === ALL_SOURCES_FILTER ? undefined : value,
								})
							}
						>
							<SelectTrigger id="pictures-source">
								<SelectValue placeholder="All sources" />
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
					</div>
					<div className="w-full sm:ml-auto sm:w-48">
						<Label htmlFor="pictures-destination">Add pictures to</Label>
						<Select
							value={uploadProjectId}
							onValueChange={setUploadProjectId}
							disabled={projects.length === 0}
						>
							<SelectTrigger id="pictures-destination">
								<SelectValue placeholder="Choose a project" />
							</SelectTrigger>
							<SelectContent>
								{projects.map((project) => (
									<SelectItem key={project.id} value={project.id}>
										{project.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</div>

				{uploadStatusMessage ? (
					<Notice tone={uploadStatusMessage.tone} className="mb-6">
						{uploadStatusMessage.text}
					</Notice>
				) : null}
				{searchError ? (
					<Notice tone="error" className="mb-6">
						{searchError}{" "}
						<button
							type="button"
							className="rounded-sm font-medium underline underline-offset-4"
							onClick={() => void loadFirstPage()}
						>
							Try again
						</button>
					</Notice>
				) : null}
				{activeQuery && !searching ? (
					<div className="mb-4 flex min-h-8 flex-wrap items-center gap-2 text-sm">
						<p className="min-w-0 wrap-anywhere text-secondary-foreground">
							Closest matches for{" "}
							<span className="font-medium text-foreground">
								"{activeQuery}"
							</span>
						</p>
						<Button variant="outline" size="sm" onClick={onClearSearch}>
							Clear search
						</Button>
					</div>
				) : null}

				{searching ? (
					<LoadingSkeleton />
				) : documents.length === 0 ? (
					activeQuery ? (
						<Empty title="No matches">
							Try other words or clear the search.
						</Empty>
					) : (
						<Empty title="No pictures yet">
							{projects.length === 0
								? "Create a project under Keys first."
								: "Add one here (JPG, PNG or WebP, up to 10 MB), or send one with a workflow key."}
						</Empty>
					)
				) : (
					<>
						<div className={pictureGridClassName}>
							{documents.map((doc) => (
								<DocumentCard
									key={doc.id}
									doc={doc}
									onImageError={() => void refreshImageLink(doc.id)}
									projectName={
										projectNameById.get(doc.projectId) ?? "Unknown project"
									}
									sourceLabel={getDocumentSourceLabel(
										doc.apiKeyId ? apiKeysById.get(doc.apiKeyId) : null,
									)}
								/>
							))}
						</div>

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
				)}

				<DocumentCollectionChat
					organizationId={organizationId}
					organizationName={organizationName}
				/>
			</div>
		</GalleryDocumentsContext>
	);
}
