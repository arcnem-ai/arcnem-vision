import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
	type DashboardRealtimeReason,
} from "@arcnem-vision/shared";
import { Link, useHydrated } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
	ArrowLeft,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	CircleMinus,
} from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { Toggle } from "@/components/ui/toggle";
import type { PicturesSearch } from "@/features/dashboard/dashboard-navigation";
import type { DashboardData, StatusMessage } from "@/features/dashboard/types";
import {
	formatBytes,
	formatFileType,
	getDocumentSourceLabel,
	isWorkflowAPIKey,
} from "@/features/documents/document-facts";
import { useGalleryDocuments } from "@/features/documents/gallery-documents";
import { toListFilters } from "@/features/documents/list-filters";
import { findOpened } from "@/features/documents/opened-picture";
import {
	describeSureness,
	listRows,
	type PictureRow,
	pickResult,
} from "@/features/documents/picture-findings";
import {
	publishDocument,
	runDocumentWorkflow,
} from "@/features/documents/server/document-mutations";
import {
	getDocument,
	getDocumentFindings,
	getDocumentNeighbors,
	getDocumentOCRResults,
	getDocumentPublication,
	getDocumentResults,
	getDocumentSegmentations,
} from "@/features/documents/server/documents-data";
import type {
	DocumentNeighbors,
	DocumentResult,
} from "@/features/documents/types";
import { useArrival } from "@/features/documents/use-arrival";
import { useLoaded } from "@/features/documents/use-loaded";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { useGathered } from "@/features/realtime/use-gathered";
import { RunState } from "@/features/runs/components/run-result";
import { canReview, RunReview } from "@/features/runs/components/run-review";
import { dayAndTime, duration, fullTime } from "@/lib/time";
import { cn, errorMessage } from "@/lib/utils";
import { PublishAction, RunActions } from "./picture-actions";
import { ModelResults, Part } from "./picture-details";
import { moveBetweenRows, PictureRows } from "./picture-rows";
import { arrivalOf, PictureStage } from "./picture-stage";

const pageGridClassName =
	"grid items-start gap-x-6 lg:grid-cols-[minmax(0,906fr)_minmax(0,430fr)]";

type PartOfPage =
	| "document"
	| "results"
	| "findings"
	| "ocr"
	| "segments"
	| "publication";

/** What an event about the picture, or about a run on it, can have changed. */
const CHANGED_BY: Partial<Record<DashboardRealtimeReason, PartOfPage[]>> = {
	[DASHBOARD_REALTIME_REASON.documentCreated]: ["document"],
	[DASHBOARD_REALTIME_REASON.descriptionUpserted]: ["document"],
	[DASHBOARD_REALTIME_REASON.ocrCreated]: ["ocr", "findings"],
	[DASHBOARD_REALTIME_REASON.segmentationCreated]: ["segments", "findings"],
	[DASHBOARD_REALTIME_REASON.runCreated]: ["results"],
	[DASHBOARD_REALTIME_REASON.runStepChanged]: ["results"],
	[DASHBOARD_REALTIME_REASON.runFinished]: ["results", "findings"],
	[DASHBOARD_REALTIME_REASON.runReviewed]: ["results"],
	[DASHBOARD_REALTIME_REASON.runReviewUndone]: ["results"],
};

/** The page of one picture: what was asked, what the answer is, and where. */
export function PicturePage({
	pictureId,
	filters,
	dashboard,
}: {
	pictureId: string;
	/** The filters of the list, for the way to the previous and next picture. */
	filters: PicturesSearch;
	dashboard: Pick<
		DashboardData,
		"projects" | "workflowApiKeys" | "serviceApiKeys" | "workflows"
	>;
}) {
	const { documents, isSearchResult } = useGalleryDocuments();
	const fetchDocument = useServerFn(getDocument);
	const fetchResults = useServerFn(getDocumentResults);
	const fetchFindings = useServerFn(getDocumentFindings);
	const fetchOCRResults = useServerFn(getDocumentOCRResults);
	const fetchSegmentations = useServerFn(getDocumentSegmentations);
	const fetchPublication = useServerFn(getDocumentPublication);
	const queueRun = useServerFn(runDocumentWorkflow);
	const publish = useServerFn(publishDocument);
	const data = { documentId: pictureId };

	const loaded = {
		document: useLoaded(
			() => fetchDocument({ data }),
			"This picture could not be loaded",
		),
		results: useLoaded(
			() => fetchResults({ data }),
			"Unable to load the answer.",
		),
		findings: useLoaded(
			() => fetchFindings({ data }),
			"Unable to load what was found.",
		),
		ocr: useLoaded(
			() => fetchOCRResults({ data }),
			"Unable to load the text that was read.",
		),
		segments: useLoaded(
			() => fetchSegmentations({ data }),
			"Unable to load the segments.",
		),
		publication: useLoaded(
			() => fetchPublication({ data }),
			"Unable to load who can see the picture.",
		),
	};
	const reloadSoon = useGathered<PartOfPage>((parts) => {
		for (const part of parts) loaded[part].reload();
	});
	const reloadChanged = (reason: DashboardRealtimeReason) => {
		for (const part of CHANGED_BY[reason] ?? []) reloadSoon(part);
	};
	const reloadAll = () => {
		for (const { reload } of Object.values(loaded)) reload();
	};

	const [message, setMessage] = useState<StatusMessage | null>(null);
	const [isQueueing, setIsQueueing] = useState(false);
	const [chosenRunId, setChosenRunId] = useState<string | null>(null);
	const [pointedId, setPointedId] = useState<string | null>(null);
	const [pickedId, setPickedId] = useState<string | null>(null);
	// Null follows what the answer was decided from.
	const [chosenKinds, setChosenKinds] = useState<PictureRow["kind"][] | null>(
		null,
	);
	const [opened, setOpened] = useState(() => findOpened(pictureId));
	const listsRef = useRef<HTMLDivElement | null>(null);

	const results = loaded.results.data?.results ?? [];
	const result = pickResult(results, chosenRunId);
	const running = results.find((item) => item.state === "running") ?? null;
	const { texts, things } = listRows({
		found: loaded.findings.data?.results ?? [],
		ocrResults: loaded.ocr.data?.ocrResults ?? [],
		result,
		results,
	});
	const rows = [...texts, ...things];
	const active =
		rows.find((row) => row.id === pointedId) ??
		rows.find((row) => row.id === pickedId) ??
		null;
	const outlinedKinds = chosenKinds ?? result?.decidedFrom ?? [];
	const outlined = rows.filter((row) => outlinedKinds.includes(row.kind));
	const arrival = useArrival(
		result && result.state !== "running" ? result.runId : null,
		!loaded.document.isLoading &&
			!loaded.results.isLoading &&
			!loaded.findings.isLoading,
	);
	const drawnCount = outlined.filter((row) => row.box).length;

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.documents, (event) => {
		if (event.documentId === pictureId) reloadChanged(event.reason);
		else if (event.sourceDocumentId === pictureId) {
			// The card of a segment shows the description of the segment.
			if (event.reason === DASHBOARD_REALTIME_REASON.descriptionUpserted) {
				reloadSoon("segments");
			} else reloadChanged(event.reason);
		}
	});
	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, (event) => {
		// An event without a document is of a run on several, or comes from a
		// service that does not name it yet. Then only a step of a run that is
		// not known here is left out.
		const isHere = event.documentId
			? event.documentId === pictureId
			: event.reason !== DASHBOARD_REALTIME_REASON.runStepChanged ||
				results.some((item) => item.runId === event.runId);
		if (isHere) reloadChanged(event.reason);
	});
	useDashboardRealtimeReconnect(reloadAll);

	// The list moves to the row of an area, and never the page: the picture would
	// move away under the pointer.
	const activeId = active?.id ?? null;
	useEffect(() => {
		const lists = listsRef.current;
		if (!lists || !activeId) return;
		const row = lists.querySelector<HTMLElement>(
			`[data-row="${CSS.escape(activeId)}"]`,
		);
		if (!row) return;
		const frame = lists.getBoundingClientRect();
		const place = row.getBoundingClientRect();
		if (place.top < frame.top) lists.scrollTop += place.top - frame.top - 8;
		else if (place.bottom > frame.bottom) {
			lists.scrollTop += place.bottom - frame.bottom + 8;
		}
	}, [activeId]);

	const document =
		loaded.document.data ??
		documents.find((item) => item.id === pictureId) ??
		null;
	// A search result has the matching passage in place of the description.
	const description = loaded.document.data?.description ?? null;
	if (!document) {
		return (
			<>
				<div className="flex min-h-10 items-center">
					<BackLink />
				</div>
				<div className="mt-6">
					{loaded.document.error ? (
						<Empty title={loaded.document.error}>
							It may be gone, or it belongs to another organization.
						</Empty>
					) : (
						<div className={pageGridClassName}>
							{opened ? (
								<PictureStage
									src={opened.src}
									alt="The picture"
									rows={[]}
									outlined={[]}
									active={null}
									opened={opened}
									onPoint={() => {}}
									onPick={() => {}}
									onImageError={() => setOpened(null)}
								/>
							) : (
								<Skeleton className="aspect-3/2 w-full rounded-lg" />
							)}
						</div>
					)}
				</div>
			</>
		);
	}

	const apiKey =
		[...dashboard.workflowApiKeys, ...dashboard.serviceApiKeys].find(
			(key) => key.id === document.apiKeyId,
		) ?? null;
	const findWorkflow = (id: string | null | undefined) =>
		dashboard.workflows.find((workflow) => workflow.id === id) ?? null;
	const workflowOfResult = findWorkflow(result?.workflowId);
	const workflow =
		workflowOfResult ??
		findWorkflow(isWorkflowAPIKey(apiKey) ? apiKey.agentGraphId : null) ??
		dashboard.workflows[0] ??
		null;

	const run = async (workflowId: string) => {
		setIsQueueing(true);
		setMessage(null);
		try {
			const { workflowName } = await queueRun({
				data: { documentId: pictureId, workflowId },
			});
			// The answer of the new run is shown when it is there.
			setChosenRunId(null);
			setMessage({
				tone: "success",
				text: `${workflowName} queued. The answer appears here.`,
			});
		} catch (error) {
			setMessage({
				tone: "error",
				text: errorMessage(error, "The workflow could not be started."),
			});
		} finally {
			setIsQueueing(false);
		}
	};

	const hasEnded = result !== null && result.state !== "running";
	// Without an answer there is nothing to publish, so to run is the main action.
	const hasNoAnswer =
		loaded.results.data !== null && (!result || result.state === "failed");
	const hasOutlines = rows.some((row) => row.box);
	const pickId = (id: string | null) => {
		setPickedId(id);
		// The last thing the person did counts, also with the pointer at rest elsewhere.
		setPointedId(null);
	};
	const pick = (row: PictureRow | null) => pickId(row?.id ?? null);
	const point = (row: PictureRow | null) => setPointedId(row?.id ?? null);
	const rowsProps = {
		active,
		tabStopId:
			(active?.box ? active : rows.find((row) => row.box !== null))?.id ?? null,
		onPoint: point,
		onPick: pick,
	};

	return (
		<>
			<div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 lg:min-h-10">
				<div className="flex min-w-0 flex-1 items-center gap-3 sm:basis-80">
					<BackLink />
					<div className="flex min-w-0 flex-col lg:flex-row lg:items-baseline lg:gap-4">
						<h1 className="truncate text-lg font-semibold">
							{document.name ?? "Picture"}
						</h1>
						<p className="truncate text-sm text-muted-foreground tabular-nums">
							{result ? `${result.workflowName} · ` : null}
							<span className="max-sm:hidden">
								{getDocumentSourceLabel(apiKey)} ·{" "}
							</span>
							<Moment value={result?.startedAt ?? document.createdAt} />
						</p>
					</div>
				</div>
				<Neighbors
					pictureId={pictureId}
					filters={filters}
					searchResult={
						isSearchResult ? documents.map((item) => item.id) : null
					}
				/>
				<div
					className={cn(
						"flex items-center gap-2 max-sm:basis-full",
						// Whether it is the first run or another one is not known yet.
						loaded.results.data === null &&
							loaded.results.error === null &&
							"invisible",
					)}
				>
					<RunActions
						workflows={dashboard.workflows}
						workflow={workflow}
						isAgain={workflowOfResult !== null}
						isMain={hasNoAnswer}
						isQueueing={isQueueing}
						onRun={(workflowId) => void run(workflowId)}
					/>
					{loaded.publication.data &&
					(loaded.publication.data.isPublished ||
						(hasEnded && !hasNoAnswer)) ? (
						<PublishAction
							publication={loaded.publication.data}
							onPublish={async (isPublished) =>
								loaded.publication.setData(
									await publish({
										data: { documentId: pictureId, isPublished },
									}),
								)
							}
						/>
					) : null}
				</div>
			</div>

			{message ? (
				<Notice tone={message.tone} className="mb-6">
					{message.text}
				</Notice>
			) : null}

			<div className={cn(pageGridClassName, "lg:grid-rows-[auto_1fr]")}>
				<div className="sticky top-0 z-10 -mx-4 bg-background px-4 pb-3 sm:-mx-6 sm:px-6 lg:static lg:m-0 lg:p-0">
					<PictureStage
						src={opened?.src ?? document.thumbnailUrl}
						alt={description ?? "The picture"}
						rows={rows}
						outlined={arrival === "waiting" ? [] : outlined}
						active={active}
						opened={opened}
						isArriving={arrival === "arriving"}
						onPoint={point}
						onPick={pick}
						onImageError={() => {
							// The link of the list has ended. The page has a newer one.
							if (opened) setOpened(null);
							else loaded.document.reload();
						}}
					/>
				</div>

				{/* biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the rows inside */}
				<div
					ref={listsRef}
					className="-mx-2 px-2 pt-2 lg:sticky lg:top-4 lg:row-span-2 lg:max-h-[max(520px,calc(100dvh-172px))] lg:overflow-y-auto lg:pt-0"
					onKeyDown={(event) => {
						if (event.key === "Escape") setPickedId(null);
						moveBetweenRows(event, pickId);
					}}
					onBlur={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget)) {
							setPickedId(null);
						}
					}}
				>
					<section className="pb-5">
						{loaded.results.error ? (
							<Notice tone="error">{loaded.results.error}</Notice>
						) : loaded.results.data === null || arrival === "waiting" ? (
							<div className="space-y-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-6 w-24" />
								<Skeleton className="h-4 w-full" />
							</div>
						) : (
							<div
								key={`${result?.runId} ${result?.state}`}
								className={arrival === "arriving" ? "arrive" : undefined}
								style={
									{
										"--arrive": `${arrivalOf(drawnCount, drawnCount || 1)}ms`,
									} as CSSProperties
								}
							>
								<Answer
									result={result}
									isRunningAgain={running !== null && running !== result}
									hasWorkflows={dashboard.workflows.length > 0}
									onReviewed={loaded.results.reload}
								/>
							</div>
						)}
					</section>
					{loaded.findings.error ? (
						<Notice tone="error">{loaded.findings.error}</Notice>
					) : (
						<>
							<PictureRows title="Text read" rows={texts} {...rowsProps} />
							<PictureRows title="Things found" rows={things} {...rowsProps} />
						</>
					)}
				</div>

				<div className="min-w-0 lg:mt-4">
					{hasOutlines || result?.steps.length ? (
						<div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-5 text-sm">
							<OutlineChoice
								texts={texts}
								things={things}
								kinds={outlinedKinds}
								onChange={setChosenKinds}
							/>
							{result ? <Steps steps={result.steps} /> : null}
						</div>
					) : null}
					<Part title="Description">
						{loaded.document.data ? (
							<p
								key={description}
								className="arrive max-w-180 wrap-anywhere text-secondary-foreground"
							>
								{description ?? "No description yet."}
							</p>
						) : (
							<Skeleton className="h-4 w-2/3" />
						)}
					</Part>
					{results.length > 1 ? (
						<Part title="Answers">
							<ul className="-mx-2">
								{results.map((item) => (
									<li key={item.runId}>
										<button
											type="button"
											aria-pressed={item === result}
											className="flex min-h-8 w-full items-center gap-4 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted aria-pressed:bg-muted aria-pressed:font-medium"
											onClick={() => {
												setChosenRunId(item.runId);
												setChosenKinds(null);
											}}
										>
											<span className="min-w-0 truncate">
												{describeResult(item)}
											</span>
											<span className="ml-auto truncate text-muted-foreground tabular-nums">
												{item.workflowName} · <Moment value={item.startedAt} />
											</span>
										</button>
									</li>
								))}
							</ul>
						</Part>
					) : null}
					<ModelResults
						ocrResults={loaded.ocr.data?.ocrResults ?? null}
						ocrError={loaded.ocr.error}
						segmentedResults={loaded.segments.data?.segmentedResults ?? null}
						segmentedError={loaded.segments.error}
					/>
					<Part title="Details">
						<dl className="max-w-180 space-y-1.5 text-sm">
							{[
								[
									"Project",
									dashboard.projects.find(
										(project) => project.id === document.projectId,
									)?.name ?? "Unknown project",
								],
								["Source", getDocumentSourceLabel(apiKey)],
								...(isWorkflowAPIKey(apiKey)
									? [["Workflow of the key", apiKey.workflowName ?? "None"]]
									: apiKey
										? [["Kind of key", "Service key"]]
										: []),
								[
									"Added",
									<Moment key="added" value={document.createdAt} isLong />,
								],
								[
									"File",
									`${formatFileType(document.contentType)} · ${formatBytes(document.sizeBytes)}`,
								],
								["ID", document.id],
							].map(([name, value]) => (
								<div key={String(name)} className="flex gap-4">
									<dt className="w-36 shrink-0 text-muted-foreground">
										{name}
									</dt>
									<dd className="min-w-0 wrap-anywhere tabular-nums">
										{value}
									</dd>
								</div>
							))}
						</dl>
					</Part>
				</div>
			</div>
		</>
	);
}

/** The server does not know the time zone of the reader. */
function Moment({ value, isLong }: { value: string; isLong?: boolean }) {
	if (!useHydrated()) return null;
	return (
		<time dateTime={value}>{isLong ? fullTime(value) : dayAndTime(value)}</time>
	);
}

const iconLink = buttonVariants({ variant: "outline", size: "icon" });

function BackLink() {
	return (
		<Link
			to="/pictures"
			search={(previous) => previous}
			aria-label="Back to the pictures"
			className={iconLink}
		>
			<ArrowLeft />
		</Link>
	);
}

function Neighbors({
	pictureId,
	filters,
	searchResult,
}: {
	pictureId: string;
	filters: PicturesSearch;
	/** The order of a search, which only the gallery knows. */
	searchResult: string[] | null;
}) {
	const fetchNeighbors = useServerFn(getDocumentNeighbors);
	const { data, reload } = useLoaded<DocumentNeighbors | null>(
		async () =>
			filters.q
				? null
				: fetchNeighbors({
						data: { documentId: pictureId, ...toListFilters(filters) },
					}),
		"Unable to load the next pictures.",
	);
	const reloadSoon = useGathered(reload);
	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.documents, (event) => {
		if (event.reason === DASHBOARD_REALTIME_REASON.documentCreated) {
			reloadSoon("list");
		}
	});

	const index = searchResult?.indexOf(pictureId) ?? -1;
	const place: DocumentNeighbors | null =
		searchResult && index >= 0
			? {
					previousId: searchResult[index - 1] ?? null,
					nextId: searchResult[index + 1] ?? null,
					position: index + 1,
					total: searchResult.length,
				}
			: data;

	return (
		<div className="flex items-center gap-2">
			{place?.position ? (
				<span className="mr-1 text-sm whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden">
					{place.position} of {place.total}
				</span>
			) : null}
			<NeighborLink id={place?.previousId} label="Previous picture">
				<ChevronUp />
			</NeighborLink>
			<NeighborLink id={place?.nextId} label="Next picture">
				<ChevronDown />
			</NeighborLink>
		</div>
	);
}

function NeighborLink({
	id,
	label,
	children,
}: {
	id: string | null | undefined;
	label: string;
	children: React.ReactNode;
}) {
	return id ? (
		<Link
			to="/pictures/$pictureId"
			params={{ pictureId: id }}
			search={(previous) => previous}
			// Going on does not fill the way back to the list.
			replace
			aria-label={label}
			className={iconLink}
		>
			{children}
		</Link>
	) : (
		<button type="button" disabled aria-label={label} className={iconLink}>
			{children}
		</button>
	);
}

function describeResult({ state, answer }: DocumentResult) {
	if (state === "running") return "Running";
	if (state === "failed") return "Failed";
	return answer ?? "No answer";
}

function Answer({
	result,
	isRunningAgain,
	hasWorkflows,
	onReviewed,
}: {
	result: DocumentResult | null;
	isRunningAgain: boolean;
	hasWorkflows: boolean;
	onReviewed: () => void;
}) {
	if (!result) {
		return (
			<>
				<p className="font-medium">Nothing has read this picture yet</p>
				<p className="mt-1 text-secondary-foreground">
					{hasWorkflows
						? "Run a workflow to get an answer."
						: "Create a workflow under Workflows first."}
				</p>
			</>
		);
	}
	if (result.state === "running") {
		return <Status kind="running">Reading the picture</Status>;
	}

	const { answer, question } = result;
	const sureness = describeSureness(result.confidence);
	const isYesOrNo = answer === "Yes" || answer === "No";
	const needsReview = result.state === "needs_review";
	const Icon = answer === "No" ? CircleMinus : CircleCheck;
	return (
		<>
			{isRunningAgain ? (
				<Status kind="running" className="mb-3">
					Reading the picture again
				</Status>
			) : null}
			{needsReview || result.review ? (
				<RunState
					state={result.state}
					review={result.review}
					className="mb-3"
				/>
			) : null}
			{result.state === "failed" ? (
				<Status kind="failed" className="text-lg font-semibold">
					Failed
				</Status>
			) : (
				<>
					{question ? (
						<p className="text-sm text-muted-foreground">
							{question}
							{isYesOrNo ? "?" : null}
						</p>
					) : null}
					<p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-lg font-semibold">
						{needsReview || result.review ? null : <Icon aria-hidden="true" />}
						<span className="min-w-0 wrap-anywhere">
							{answer ?? "No answer"}
						</span>
						{sureness ? (
							<span className="ml-1 text-sm font-normal text-muted-foreground tabular-nums">
								{sureness}
							</span>
						) : null}
					</p>
				</>
			)}
			{[result.explanation, result.reason].map((text) =>
				text ? (
					<p
						key={text}
						className="mt-1.5 wrap-anywhere text-secondary-foreground"
					>
						{text}
					</p>
				) : null,
			)}
			{canReview(result.state) ? (
				<div className="mt-3">
					<RunReview
						runId={result.runId}
						review={result.review}
						answer={answer}
						question={question}
						onChanged={onReviewed}
					/>
				</div>
			) : null}
		</>
	);
}

function OutlineChoice({
	texts,
	things,
	kinds,
	onChange,
}: {
	texts: PictureRow[];
	things: PictureRow[];
	kinds: PictureRow["kind"][];
	onChange: (kinds: PictureRow["kind"][]) => void;
}) {
	const choices = (
		[
			["text", "Text", texts],
			["area", "Things", things],
		] as const
	).filter(([, , rows]) => rows.some((row) => row.box));
	if (choices.length === 0) return null;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be a flex row in every browser
		<div
			role="group"
			aria-label="Outlines on the picture"
			className="flex items-center gap-1"
		>
			<span className="mr-2 text-muted-foreground">On the picture</span>
			{choices.map(([kind, name, rows]) => (
				<Toggle
					key={kind}
					variant="quiet"
					pressed={kinds.includes(kind)}
					onPressedChange={(isOn) =>
						onChange(
							isOn ? [...kinds, kind] : kinds.filter((item) => item !== kind),
						)
					}
				>
					{name}
					<span className="font-normal text-muted-foreground tabular-nums">
						{rows.length}
					</span>
				</Toggle>
			))}
		</div>
	);
}

function Steps({ steps }: { steps: DocumentResult["steps"] }) {
	return (
		<ol
			aria-label="Steps"
			className="flex flex-wrap items-center gap-x-2 text-muted-foreground tabular-nums lg:ml-auto"
		>
			{steps.map((step, index) => (
				<li
					key={`${step.nodeKey}:${step.startedAt}`}
					className="flex items-center gap-2"
				>
					{index > 0 ? (
						<ChevronRight aria-hidden="true" className="size-3 opacity-60" />
					) : null}
					<span>
						<span className="text-secondary-foreground">{step.label}</span>{" "}
						{step.finishedAt ? duration(step.startedAt, step.finishedAt) : null}
					</span>
				</li>
			))}
		</ol>
	);
}
