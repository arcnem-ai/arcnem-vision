import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
} from "@arcnem-vision/shared";
import { useHydrated } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ImageIcon, Loader2, Play, Plus } from "lucide-react";
import {
	type ChangeEvent,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { PageHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody } from "@/components/ui/dialog";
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
import type { DashboardData, StatusMessage } from "@/features/dashboard/types";
import { chunkOCRText } from "@/features/documents/ocr-text";
import {
	acknowledgeDocumentUpload,
	createDocumentUpload,
	runDocumentWorkflow,
} from "@/features/documents/server/document-mutations";
import {
	getDocument,
	getDocumentOCRResults,
	getDocumentSegmentations,
	getDocuments,
} from "@/features/documents/server/documents-data";
import type {
	DocumentItem,
	DocumentsResponse,
	OCRResultItem,
	SegmentedResultItem,
} from "@/features/documents/types";
import { DocumentCollectionChat } from "@/features/documents-chat/components/document-collection-chat";
import {
	useDashboardRealtime,
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { cn } from "@/lib/utils";

const ALL_PROJECTS_FILTER = "all-projects";
const ALL_SOURCES_FILTER = "all-sources";
const DASHBOARD_UPLOADS_FILTER = "dashboard-uploads";
const API_KEY_SOURCE_FILTER_PREFIX = "api-key:";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSemanticMatch(distance: number): string {
	const similarity = Math.max(0, Math.min(1, 1 - distance));
	return `${Math.round(similarity * 100)}% match`;
}

function formatShortDate(value: string): string {
	return new Date(value).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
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

type SourceAPIKey =
	| DashboardData["workflowApiKeys"][number]
	| DashboardData["serviceApiKeys"][number];

function isWorkflowAPIKey(
	apiKey: SourceAPIKey | null | undefined,
): apiKey is DashboardData["workflowApiKeys"][number] {
	return apiKey?.kind === "workflow";
}

function getDocumentSourceLabel(apiKey: SourceAPIKey | null | undefined) {
	if (!apiKey) {
		return "Dashboard upload";
	}

	if (apiKey.name?.trim()) {
		return apiKey.name;
	}

	return apiKey.kind === "workflow" ? "Workflow key" : "Service key";
}

function getAPIKeySourceFilterValue(apiKeyId: string) {
	return `${API_KEY_SOURCE_FILTER_PREFIX}${apiKeyId}`;
}

function getAPIKeyIdFromSourceFilterValue(value: string) {
	return value.startsWith(API_KEY_SOURCE_FILTER_PREFIX)
		? value.slice(API_KEY_SOURCE_FILTER_PREFIX.length)
		: null;
}

function formatFileType(contentType: string) {
	return contentType.split("/").pop()?.toUpperCase() ?? "FILE";
}

function MissingImage() {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-1 text-sm text-muted-foreground">
			<ImageIcon />
			Unable to load
		</div>
	);
}

function DocumentCard({
	doc,
	onImageError,
	onSelect,
	projectName,
	sourceLabel,
}: {
	doc: DocumentItem;
	onImageError: () => void;
	onSelect: () => void;
	projectName: string;
	sourceLabel: string;
}) {
	// The link can end before a lazy image scrolls into view. The gallery then
	// asks for the current link, and the image is missing only if that fails too.
	const isHydrated = useHydrated();
	const [failedUrl, setFailedUrl] = useState<string | null>(null);
	// A tall picture, such as a receipt, is shown whole.
	const [isTall, setIsTall] = useState(false);

	return (
		<button
			type="button"
			className="w-full min-w-0 self-start rounded-lg text-left"
			onClick={onSelect}
		>
			<div className="relative aspect-322/190 overflow-hidden rounded-lg bg-muted">
				{failedUrl === doc.thumbnailUrl ? (
					<MissingImage />
				) : (
					<img
						loading="lazy"
						src={doc.thumbnailUrl}
						alt={doc.description ?? "Document image"}
						className={cn(
							"h-full w-full",
							isTall ? "object-contain py-3" : "object-cover",
						)}
						onLoad={(event) => {
							const { naturalHeight, naturalWidth } = event.currentTarget;
							setIsTall(naturalHeight > naturalWidth);
						}}
						onError={() => {
							setFailedUrl(doc.thumbnailUrl);
							onImageError();
						}}
					/>
				)}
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
		</button>
	);
}

const gridClassName =
	"grid grid-cols-1 gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

function LoadingSkeleton() {
	return (
		<div className={gridClassName}>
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

function SegmentedResultCard({ result }: { result: SegmentedResultItem }) {
	const [imgError, setImgError] = useState(false);

	return (
		<div className="w-60 shrink-0">
			<div className="aspect-322/190 overflow-hidden rounded-lg bg-muted">
				{imgError ? (
					<MissingImage />
				) : (
					<img
						src={result.document.thumbnailUrl}
						alt={result.document.description ?? "Segmented result"}
						className="h-full w-full object-contain"
						onError={() => setImgError(true)}
					/>
				)}
			</div>
			<div className="mt-2 flex items-center gap-2 text-sm">
				<span className="min-w-0 truncate" title={result.modelLabel}>
					{result.modelLabel}
				</span>
				<span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
					{formatShortDate(result.segmentationCreatedAt)}
				</span>
			</div>
			{result.prompt ? (
				<p className="truncate text-sm" title={result.prompt}>
					{result.prompt}
				</p>
			) : null}
			<p className="line-clamp-2 text-sm text-muted-foreground">
				{result.document.description ?? "No description yet"}
			</p>
		</div>
	);
}

function OCRResultCard({ result }: { result: OCRResultItem }) {
	const chunks = useMemo(() => chunkOCRText(result.text), [result.text]);
	const [chunkIndex, setChunkIndex] = useState(0);

	const currentChunk = chunks[chunkIndex] ?? "";
	const hasMultipleChunks = chunks.length > 1;

	return (
		<Card className="space-y-3">
			<div className="flex items-center gap-2 text-sm">
				<span className="min-w-0 truncate" title={result.modelLabel}>
					{result.modelLabel}
				</span>
				{result.avgConfidence != null ? (
					<Badge>Confidence {result.avgConfidence}%</Badge>
				) : null}
				<span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
					{formatShortDate(result.ocrCreatedAt)}
				</span>
			</div>

			<p className="wrap-anywhere whitespace-pre-wrap text-secondary-foreground">
				{currentChunk}
			</p>

			{hasMultipleChunks ? (
				<div className="flex items-center justify-between gap-3">
					<Button
						variant="outline"
						size="sm"
						onClick={() => setChunkIndex((index) => Math.max(0, index - 1))}
						disabled={chunkIndex === 0}
					>
						Previous
					</Button>
					<p className="text-sm text-muted-foreground tabular-nums">
						Part {chunkIndex + 1} of {chunks.length}
					</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() =>
							setChunkIndex((index) => Math.min(chunks.length - 1, index + 1))
						}
						disabled={chunkIndex >= chunks.length - 1}
					>
						Next
					</Button>
				</div>
			) : null}

			<details>
				<summary className="w-fit rounded-sm text-sm text-muted-foreground hover:text-foreground">
					Raw JSON
				</summary>
				<pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
					{JSON.stringify(result.result ?? {}, null, 2)}
				</pre>
			</details>
		</Card>
	);
}

function DocumentDetailModal({
	selectedDocument,
	selectedDocumentProjectName,
	selectedDocumentSourceLabel,
	selectedDocumentAPIKey,
	selectedWorkflowId,
	workflows,
	runningDocumentId,
	selectedDocumentOCRResults,
	selectedDocumentOCRResultsError,
	isLoadingSelectedDocumentOCRResults,
	selectedDocumentSegmentedResults,
	selectedDocumentSegmentedResultsError,
	isLoadingSelectedDocumentSegmentedResults,
	statusMessage,
	onWorkflowChange,
	onRunSelectedWorkflow,
	onClose,
}: {
	selectedDocument: DocumentItem;
	selectedDocumentProjectName: string;
	selectedDocumentSourceLabel: string;
	selectedDocumentAPIKey: SourceAPIKey | null;
	selectedWorkflowId: string;
	workflows: DashboardData["workflows"];
	runningDocumentId: string | null;
	selectedDocumentOCRResults: OCRResultItem[];
	selectedDocumentOCRResultsError: string | null;
	isLoadingSelectedDocumentOCRResults: boolean;
	selectedDocumentSegmentedResults: SegmentedResultItem[];
	selectedDocumentSegmentedResultsError: string | null;
	isLoadingSelectedDocumentSegmentedResults: boolean;
	statusMessage: StatusMessage | null;
	onWorkflowChange: (workflowId: string) => void;
	onRunSelectedWorkflow: () => void;
	onClose: () => void;
}) {
	const isRunning = runningDocumentId === selectedDocument.id;
	const facts = [
		["Project", selectedDocumentProjectName],
		["Source", selectedDocumentSourceLabel],
		...(isWorkflowAPIKey(selectedDocumentAPIKey)
			? [["Bound workflow", selectedDocumentAPIKey.workflowName ?? "None"]]
			: selectedDocumentAPIKey
				? [["Source key", "Service key"]]
				: []),
		["Created", new Date(selectedDocument.createdAt).toLocaleString()],
		[
			"File",
			`${formatFileType(selectedDocument.contentType)} · ${formatBytes(selectedDocument.sizeBytes)}`,
		],
		["ID", selectedDocument.id.slice(0, 8)],
	];

	return (
		<Dialog
			open
			onClose={onClose}
			title="Picture"
			closeLabel="Close picture"
			className="max-w-300"
		>
			<DialogBody className="grid items-start gap-x-6 gap-y-8 lg:grid-cols-[minmax(0,1fr)_320px]">
				<div className="min-w-0 space-y-8">
					<div>
						<img
							src={selectedDocument.thumbnailUrl}
							alt={selectedDocument.description ?? "Selected document"}
							className="max-h-130 min-h-40 w-full rounded-lg bg-muted object-contain"
						/>
						<h3 className="mt-5 text-sm font-semibold">Description</h3>
						<p className="mt-2 max-w-180 text-secondary-foreground">
							{selectedDocument.description ?? "No description yet."}
						</p>
					</div>

					<section className="border-t pt-5">
						<h3 className="mb-3 text-sm font-semibold">Text read</h3>
						{isLoadingSelectedDocumentOCRResults ? (
							<div className="space-y-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-4 w-full" />
								<Skeleton className="h-4 w-2/3" />
							</div>
						) : selectedDocumentOCRResultsError ? (
							<Notice tone="error">{selectedDocumentOCRResultsError}</Notice>
						) : selectedDocumentOCRResults.length > 0 ? (
							<div className="space-y-3">
								{selectedDocumentOCRResults.map((result) => (
									<OCRResultCard key={result.ocrResultId} result={result} />
								))}
							</div>
						) : (
							<p className="text-sm text-muted-foreground">
								No text read from this picture yet.
							</p>
						)}
					</section>

					<section className="border-t pt-5">
						<h3 className="mb-3 text-sm font-semibold">Segments</h3>
						{isLoadingSelectedDocumentSegmentedResults ? (
							<div className="flex gap-4 overflow-hidden">
								{["a", "b", "c"].map((key) => (
									<Skeleton
										key={key}
										className="aspect-322/190 w-60 shrink-0 rounded-lg"
									/>
								))}
							</div>
						) : selectedDocumentSegmentedResultsError ? (
							<Notice tone="error">
								{selectedDocumentSegmentedResultsError}
							</Notice>
						) : selectedDocumentSegmentedResults.length > 0 ? (
							<div className="flex gap-4 overflow-x-auto pb-2">
								{selectedDocumentSegmentedResults.map((result) => (
									<SegmentedResultCard
										key={result.segmentationId}
										result={result}
									/>
								))}
							</div>
						) : (
							<p className="text-sm text-muted-foreground">
								No segments of this picture yet.
							</p>
						)}
					</section>
				</div>

				<div className="min-w-0 space-y-5">
					<div className="space-y-2">
						<Label htmlFor="picture-workflow">Workflow</Label>
						<Select
							value={selectedWorkflowId}
							onValueChange={onWorkflowChange}
							disabled={workflows.length === 0}
						>
							<SelectTrigger id="picture-workflow">
								<SelectValue placeholder="Choose a workflow" />
							</SelectTrigger>
							<SelectContent>
								{workflows.map((workflow) => (
									<SelectItem key={workflow.id} value={workflow.id}>
										{workflow.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							onClick={onRunSelectedWorkflow}
							disabled={
								workflows.length === 0 || !selectedWorkflowId || isRunning
							}
							className="w-full"
						>
							{isRunning ? <Loader2 className="animate-spin" /> : <Play />}
							{isRunning ? "Queueing workflow..." : "Run workflow"}
						</Button>
						{workflows.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								Create a workflow under Workflows first.
							</p>
						) : null}
						{statusMessage ? (
							<Notice tone={statusMessage.tone}>{statusMessage.text}</Notice>
						) : null}
					</div>

					<dl className="space-y-1.5 border-t pt-5 text-sm">
						{facts.map(([name, value]) => (
							<div key={name} className="flex justify-between gap-4">
								<dt className="shrink-0 text-muted-foreground">{name}</dt>
								<dd className="min-w-0 text-right wrap-anywhere tabular-nums">
									{value}
								</dd>
							</div>
						))}
					</dl>
				</div>
			</DialogBody>
		</Dialog>
	);
}

export function DocumentGalleryPanel({
	initialData,
	organizationId,
	organizationName,
	projects,
	workflowApiKeys,
	serviceApiKeys,
	workflows,
	showArchived,
	searchQuery,
	searchRun,
	onClearSearch,
}: {
	initialData: DocumentsResponse;
	organizationId: string;
	organizationName: string;
	projects: DashboardData["projects"];
	workflowApiKeys: DashboardData["workflowApiKeys"];
	serviceApiKeys: DashboardData["serviceApiKeys"];
	workflows: DashboardData["workflows"];
	showArchived: boolean;
	/** What the address searches for, or an empty text. */
	searchQuery: string;
	searchRun: number;
	onClearSearch: () => void;
}) {
	const { lastEvent, reconnectCount } = useDashboardRealtime();
	const fetchDocuments = useServerFn(getDocuments);
	const fetchDocument = useServerFn(getDocument);
	const fetchDocumentOCRResults = useServerFn(getDocumentOCRResults);
	const fetchDocumentSegmentations = useServerFn(getDocumentSegmentations);
	const requestUpload = useServerFn(createDocumentUpload);
	const finalizeUpload = useServerFn(acknowledgeDocumentUpload);
	const queueWorkflowRun = useServerFn(runDocumentWorkflow);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const ocrRequestIdRef = useRef(0);
	const segmentationRequestIdRef = useRef(0);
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
	const [searching, setSearching] = useState(searchQuery.length > 0);
	const [uploadProjectId, setUploadProjectId] = useState(projects[0]?.id ?? "");
	const [selectedProjectFilterId, setSelectedProjectFilterId] =
		useState(ALL_PROJECTS_FILTER);
	const [selectedSourceFilterValue, setSelectedSourceFilterValue] =
		useState(ALL_SOURCES_FILTER);
	const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(
		null,
	);
	const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
	const [ocrResults, setOCRResults] = useState<OCRResultItem[]>([]);
	const [ocrResultsDocumentId, setOCRResultsDocumentId] = useState<
		string | null
	>(null);
	const [ocrResultsError, setOCRResultsError] = useState<string | null>(null);
	const [loadingOCRResults, setLoadingOCRResults] = useState(false);
	const [segmentedResults, setSegmentedResults] = useState<
		SegmentedResultItem[]
	>([]);
	const [segmentedResultsDocumentId, setSegmentedResultsDocumentId] = useState<
		string | null
	>(null);
	const [segmentedResultsError, setSegmentedResultsError] = useState<
		string | null
	>(null);
	const [loadingSegmentedResults, setLoadingSegmentedResults] = useState(false);
	const [uploadStatusMessage, setUploadStatusMessage] =
		useState<StatusMessage | null>(null);
	const [workflowStatusMessage, setWorkflowStatusMessage] =
		useState<StatusMessage | null>(null);
	const [uploading, setUploading] = useState(false);
	const [runningDocumentId, setRunningDocumentId] = useState<string | null>(
		null,
	);

	const isSearching = searchQuery.length > 0;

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
	const workflowNameById = useMemo(
		() => new Map(workflows.map((workflow) => [workflow.id, workflow.name])),
		[workflows],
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

	useEffect(() => {
		if (
			selectedProjectFilterId !== ALL_PROJECTS_FILTER &&
			!projects.some((project) => project.id === selectedProjectFilterId)
		) {
			setSelectedProjectFilterId(ALL_PROJECTS_FILTER);
		}
	}, [projects, selectedProjectFilterId]);

	useEffect(() => {
		const selectedAPIKeyId = getAPIKeyIdFromSourceFilterValue(
			selectedSourceFilterValue,
		);
		if (
			selectedAPIKeyId &&
			!filteredApiKeys.some((apiKey) => apiKey.id === selectedAPIKeyId)
		) {
			setSelectedSourceFilterValue(ALL_SOURCES_FILTER);
		}
	}, [filteredApiKeys, selectedSourceFilterValue]);

	const onProjectFilterChange = (projectFilterId: string) => {
		setSelectedProjectFilterId(projectFilterId);

		const selectedAPIKeyId = getAPIKeyIdFromSourceFilterValue(
			selectedSourceFilterValue,
		);
		if (!selectedAPIKeyId) {
			return;
		}

		const apiKeyStillAvailable = apiKeys.some(
			(apiKey) =>
				apiKey.id === selectedAPIKeyId &&
				(projectFilterId === ALL_PROJECTS_FILTER ||
					apiKey.projectId === projectFilterId),
		);
		if (!apiKeyStillAvailable) {
			setSelectedSourceFilterValue(ALL_SOURCES_FILTER);
		}
	};

	const buildDocumentsRequestData = ({
		cursor,
		limit,
		projectFilterId = selectedProjectFilterId,
		query: nextQuery,
		sourceFilterValue = selectedSourceFilterValue,
	}: {
		cursor?: string;
		limit?: number;
		projectFilterId?: string;
		query?: string;
		sourceFilterValue?: string;
	}) => {
		const apiKeyId = getAPIKeyIdFromSourceFilterValue(sourceFilterValue);

		return {
			...(cursor ? { cursor } : {}),
			...(limit ? { limit } : {}),
			...(nextQuery?.trim() ? { query: nextQuery.trim() } : {}),
			...(projectFilterId !== ALL_PROJECTS_FILTER
				? { projectId: projectFilterId }
				: {}),
			...(apiKeyId ? { apiKeyId } : {}),
			...(sourceFilterValue === DASHBOARD_UPLOADS_FILTER
				? { dashboardUploadsOnly: true }
				: {}),
		};
	};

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
			if (
				selectedDocumentId &&
				!result.documents.some((document) => document.id === selectedDocumentId)
			) {
				closeSelectedDocument();
			}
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

	const defaultWorkflowIdForDocument = (document: DocumentItem) => {
		const sourceApiKey = document.apiKeyId
			? (apiKeysById.get(document.apiKeyId) ?? null)
			: null;
		const assignedWorkflowId = isWorkflowAPIKey(sourceApiKey)
			? sourceApiKey.agentGraphId
			: "";
		if (assignedWorkflowId && workflowNameById.has(assignedWorkflowId)) {
			return assignedWorkflowId;
		}
		return workflows[0]?.id ?? "";
	};

	const loadSegmentedResults = useEffectEvent(async (documentId: string) => {
		const requestId = ++segmentationRequestIdRef.current;
		setSegmentedResultsDocumentId(documentId);
		setSegmentedResults([]);
		setSegmentedResultsError(null);
		setLoadingSegmentedResults(true);

		try {
			const result = await fetchDocumentSegmentations({
				data: { documentId },
			});
			if (segmentationRequestIdRef.current !== requestId) {
				return;
			}
			setSegmentedResults(result.segmentedResults);
		} catch {
			if (segmentationRequestIdRef.current !== requestId) {
				return;
			}
			setSegmentedResultsError("Unable to load segmented results.");
		} finally {
			if (segmentationRequestIdRef.current === requestId) {
				setLoadingSegmentedResults(false);
			}
		}
	});

	const loadOCRResults = useEffectEvent(async (documentId: string) => {
		const requestId = ++ocrRequestIdRef.current;
		setOCRResultsDocumentId(documentId);
		setOCRResults([]);
		setOCRResultsError(null);
		setLoadingOCRResults(true);

		try {
			const result = await fetchDocumentOCRResults({
				data: { documentId },
			});
			if (ocrRequestIdRef.current !== requestId) {
				return;
			}
			setOCRResults(result.ocrResults);
		} catch {
			if (ocrRequestIdRef.current !== requestId) {
				return;
			}
			setOCRResultsError("Unable to load OCR results.");
		} finally {
			if (ocrRequestIdRef.current === requestId) {
				setLoadingOCRResults(false);
			}
		}
	});

	const selectDocument = (document: DocumentItem) => {
		setSelectedDocumentId(document.id);
		setSelectedWorkflowId(defaultWorkflowIdForDocument(document));
		setWorkflowStatusMessage(null);
		void loadOCRResults(document.id);
		void loadSegmentedResults(document.id);
	};

	const selectedDocument = selectedDocumentId
		? (documents.find((document) => document.id === selectedDocumentId) ?? null)
		: null;
	const selectedDocumentAPIKey = selectedDocument
		? selectedDocument.apiKeyId
			? (apiKeysById.get(selectedDocument.apiKeyId) ?? null)
			: null
		: null;
	const selectedDocumentProjectName = selectedDocument
		? (projectNameById.get(selectedDocument.projectId) ?? "Unknown project")
		: null;
	const selectedDocumentSourceLabel = getDocumentSourceLabel(
		selectedDocumentAPIKey,
	);
	const selectedDocumentSegmentedResults =
		selectedDocument && segmentedResultsDocumentId === selectedDocument.id
			? segmentedResults
			: [];
	const selectedDocumentOCRResults =
		selectedDocument && ocrResultsDocumentId === selectedDocument.id
			? ocrResults
			: [];
	const selectedDocumentOCRResultsError =
		selectedDocument && ocrResultsDocumentId === selectedDocument.id
			? ocrResultsError
			: null;
	const isLoadingSelectedDocumentOCRResults =
		Boolean(selectedDocument) &&
		ocrResultsDocumentId === selectedDocument?.id &&
		loadingOCRResults;
	const selectedDocumentSegmentedResultsError =
		selectedDocument && segmentedResultsDocumentId === selectedDocument.id
			? segmentedResultsError
			: null;
	const isLoadingSelectedDocumentSegmentedResults =
		Boolean(selectedDocument) &&
		segmentedResultsDocumentId === selectedDocument?.id &&
		loadingSegmentedResults;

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

			if (!selectedDocumentId) {
				return;
			}

			const selectedDocumentWasUpdated =
				event.documentId === selectedDocumentId;
			const selectedDocumentSourceWasUpdated =
				event.sourceDocumentId === selectedDocumentId;
			const shouldRefreshSegmentedResults =
				(event.reason === DASHBOARD_REALTIME_REASON.segmentationCreated &&
					selectedDocumentSourceWasUpdated) ||
				(event.reason === DASHBOARD_REALTIME_REASON.descriptionUpserted &&
					selectedDocumentSourceWasUpdated &&
					event.documentId !== selectedDocumentId);
			const shouldRefreshOCRResults =
				event.reason === DASHBOARD_REALTIME_REASON.ocrCreated &&
				event.documentId === selectedDocumentId;

			if (selectedDocumentWasUpdated || shouldRefreshSegmentedResults) {
				await loadSegmentedResults(selectedDocumentId);
			}
			if (selectedDocumentWasUpdated || shouldRefreshOCRResults) {
				await loadOCRResults(selectedDocumentId);
			}
		})();
	});

	useDashboardRealtimeReconnect(() => {
		void (async () => {
			if (!isSearching) {
				await refreshRecentDocuments();
			}

			if (selectedDocumentId) {
				await refreshDocumentById(selectedDocumentId);
				await loadOCRResults(selectedDocumentId);
				await loadSegmentedResults(selectedDocumentId);
			}
		})();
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
			const presignedUpload = await requestUpload({
				data: {
					projectId: uploadProjectId,
					contentType: file.type,
					size: file.size,
				},
			});
			const uploadResponse = await fetch(presignedUpload.uploadUrl, {
				method: "PUT",
				headers: {
					"Content-Type": presignedUpload.contentType,
				},
				body: file,
			});
			if (!(uploadResponse.status === 200 || uploadResponse.status === 201)) {
				throw new Error(
					`Image upload failed with status ${uploadResponse.status}.`,
				);
			}

			const acknowledgedUpload = await finalizeUpload({
				data: { objectKey: presignedUpload.objectKey },
			});

			let refreshedDocuments = mergeDocuments(
				[acknowledgedUpload.document],
				documents,
			);
			let refreshedCursor = nextCursor;
			try {
				const latest = await fetchDocuments({
					data: buildDocumentsRequestData({
						projectFilterId: acknowledgedUpload.document.projectId,
						sourceFilterValue: DASHBOARD_UPLOADS_FILTER,
					}),
				});
				refreshedDocuments = mergeDocuments(
					[acknowledgedUpload.document],
					latest.documents,
				);
				refreshedCursor = latest.nextCursor;
			} catch {
				// Keep the optimistic document list when refresh fails.
			}

			setSelectedProjectFilterId(acknowledgedUpload.document.projectId);
			setSelectedSourceFilterValue(DASHBOARD_UPLOADS_FILTER);
			setDocuments(refreshedDocuments);
			setNextCursor(refreshedCursor);
			setSearchError(null);
			if (isSearching) onClearSearch();
			selectDocument(acknowledgedUpload.document);
			setWorkflowStatusMessage({
				tone: "success",
				text: "Picture added. Choose a workflow to run on it.",
			});
		} catch (error) {
			setUploadStatusMessage({
				tone: "error",
				text: error instanceof Error ? error.message : "Image upload failed.",
			});
		} finally {
			setUploading(false);
		}
	};

	const onRunSelectedWorkflow = async () => {
		if (!selectedDocument) {
			setWorkflowStatusMessage({
				tone: "error",
				text: "Select a document first.",
			});
			return;
		}
		if (!selectedWorkflowId) {
			setWorkflowStatusMessage({
				tone: "error",
				text: "Choose a workflow before running.",
			});
			return;
		}

		setRunningDocumentId(selectedDocument.id);
		setWorkflowStatusMessage(null);
		try {
			const result = await queueWorkflowRun({
				data: {
					documentId: selectedDocument.id,
					workflowId: selectedWorkflowId,
				},
			});
			setWorkflowStatusMessage({
				tone: "success",
				text: `${result.workflowName} queued. See Runs for its progress.`,
			});
		} catch (error) {
			setWorkflowStatusMessage({
				tone: "error",
				text:
					error instanceof Error
						? error.message
						: "Failed to enqueue workflow.",
			});
		} finally {
			setRunningDocumentId(null);
		}
	};

	const closeSelectedDocument = () => {
		setSelectedDocumentId(null);
		setSelectedWorkflowId("");
		setWorkflowStatusMessage(null);
	};

	useEffect(() => {
		if (
			selectedDocumentId &&
			!documents.some((doc) => doc.id === selectedDocumentId)
		) {
			setSelectedDocumentId(null);
			setSelectedWorkflowId("");
			setWorkflowStatusMessage(null);
		}
	}, [documents, selectedDocumentId]);

	// The first page comes with the loader, unless the address has a search.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a changed filter and a repeated search load again
	useEffect(() => {
		const isFirst = !hasAppliedInitialScopeRef.current;
		hasAppliedInitialScopeRef.current = true;
		if (isFirst && !searchQuery) return;
		void loadFirstPage();
	}, [
		searchQuery,
		searchRun,
		selectedProjectFilterId,
		selectedSourceFilterValue,
	]);

	return (
		<>
			<PageHead title="Pictures">
				<ArchivedButton showArchived={showArchived} />
				<input
					ref={fileInputRef}
					type="file"
					accept="image/jpeg,image/png,image/webp"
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
						onValueChange={onProjectFilterChange}
					>
						<SelectTrigger id="pictures-project">
							<SelectValue placeholder="All projects" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL_PROJECTS_FILTER}>All projects</SelectItem>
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
						onValueChange={setSelectedSourceFilterValue}
					>
						<SelectTrigger id="pictures-source">
							<SelectValue placeholder="All sources" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL_SOURCES_FILTER}>All sources</SelectItem>
							<SelectItem value={DASHBOARD_UPLOADS_FILTER}>
								Dashboard uploads
							</SelectItem>
							{filteredApiKeys.map((apiKey) => (
								<SelectItem
									key={apiKey.id}
									value={getAPIKeySourceFilterValue(apiKey.id)}
								>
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
						<span className="font-medium text-foreground">"{activeQuery}"</span>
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
					<Empty title="No matches">Try other words or clear the search.</Empty>
				) : (
					<Empty title="No pictures yet">
						{projects.length === 0
							? "Create a project under Keys first."
							: "Add one here (JPG, PNG or WebP, up to 10 MB), or send one with a workflow key."}
					</Empty>
				)
			) : (
				<>
					<div className={gridClassName}>
						{documents.map((doc) => (
							<DocumentCard
								key={doc.id}
								doc={doc}
								onImageError={() => void refreshImageLink(doc.id)}
								onSelect={() => selectDocument(doc)}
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

			{selectedDocument && selectedDocumentProjectName ? (
				<DocumentDetailModal
					selectedDocument={selectedDocument}
					selectedDocumentProjectName={selectedDocumentProjectName}
					selectedDocumentSourceLabel={selectedDocumentSourceLabel}
					selectedDocumentAPIKey={selectedDocumentAPIKey}
					selectedWorkflowId={selectedWorkflowId}
					workflows={workflows}
					runningDocumentId={runningDocumentId}
					selectedDocumentOCRResults={selectedDocumentOCRResults}
					selectedDocumentOCRResultsError={selectedDocumentOCRResultsError}
					isLoadingSelectedDocumentOCRResults={
						isLoadingSelectedDocumentOCRResults
					}
					selectedDocumentSegmentedResults={selectedDocumentSegmentedResults}
					selectedDocumentSegmentedResultsError={
						selectedDocumentSegmentedResultsError
					}
					isLoadingSelectedDocumentSegmentedResults={
						isLoadingSelectedDocumentSegmentedResults
					}
					statusMessage={workflowStatusMessage}
					onWorkflowChange={(workflowId) => {
						setSelectedWorkflowId(workflowId);
						setWorkflowStatusMessage(null);
					}}
					onRunSelectedWorkflow={onRunSelectedWorkflow}
					onClose={closeSelectedDocument}
				/>
			) : null}

			<DocumentCollectionChat
				organizationId={organizationId}
				organizationName={organizationName}
				isLauncherHidden={Boolean(selectedDocument)}
			/>
		</>
	);
}
