import {
	DASHBOARD_REALTIME_REASON,
	DASHBOARD_REALTIME_SCOPE,
	type EqualFailures,
} from "@arcnem-vision/shared";
import { Link, useHydrated, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { FailedNotice, Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Thumbnail } from "@/features/documents/components/picture-image";
import { rememberOpened } from "@/features/documents/opened-picture";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { refreshChanged, useGathered } from "@/features/realtime/use-gathered";
import { RunAnswer, RunState } from "@/features/runs/components/run-result";
import { canReview, RunReview } from "@/features/runs/components/run-review";
import { RunStepsDetail } from "@/features/runs/components/run-steps-detail";
import {
	getAgentGraphRun,
	getAgentGraphRuns,
} from "@/features/runs/server/runs-data";
import type { RunItem, RunsResponse } from "@/features/runs/types";
import { useRunAgain } from "@/features/runs/use-run-again";
import { duration, exactTime } from "@/lib/time";
import { useIsMounted } from "@/lib/use-is-mounted";
import { cn } from "@/lib/utils";

function mergeRuns(primary: RunItem[], secondary: RunItem[]): RunItem[] {
	const runsById = new Map<string, RunItem>();
	for (const run of secondary) {
		runsById.set(run.id, run);
	}
	for (const run of primary) {
		runsById.set(run.id, run);
	}
	return [...runsById.values()].sort(
		(a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
	);
}

const columnsClassName =
	"lg:grid-cols-[13rem_minmax(0,1fr)_minmax(0,16rem)_7rem_5rem_6.5rem_1rem]";

function RunRow({
	run,
	isOpen,
	isAskedAgain,
	onToggle,
	onRunAgain,
	onReviewed,
	onImageError,
	refreshToken,
}: {
	run: RunItem;
	isOpen: boolean;
	isAskedAgain: boolean;
	onToggle: () => void;
	onRunAgain: (documentId: string) => void;
	onReviewed: () => void;
	onImageError: () => void;
	refreshToken: number;
}) {
	const toggleRef = useRef<HTMLButtonElement | null>(null);
	const { document, documentCount } = run;
	// The server does not know the time zone of the reader.
	const startedAt = useHydrated() ? exactTime(run.startedAt) : null;
	const took = run.finishedAt ? duration(run.startedAt, run.finishedAt) : null;
	const name = document ? (document.name ?? "Picture") : "No picture";
	const result = run.reason ?? (run.answer ? <RunAnswer {...run} /> : null);
	return (
		<li className="border-b">
			<div className="relative">
				<button
					ref={toggleRef}
					type="button"
					aria-expanded={isOpen}
					className={cn(
						"grid w-full grid-cols-[minmax(0,1fr)_1rem] items-center gap-x-4 gap-y-2 rounded-sm py-2.5 text-left transition-colors hover:bg-muted lg:min-h-14.5 lg:py-1.5",
						columnsClassName,
					)}
					onClick={onToggle}
				>
					<span className="flex min-w-0 items-center gap-4">
						<Thumbnail
							url={document?.thumbnailUrl ?? null}
							onError={onImageError}
						/>
						<RunState
							state={run.state}
							review={run.review}
							isQueued={run.status === "queued"}
							className="gap-2 text-base"
						/>
					</span>
					<span className="order-last col-span-full min-w-0 lg:order-none lg:col-span-1">
						<span className="block truncate">
							{documentCount > 1
								? `${name} and ${documentCount - 1} more`
								: name}
						</span>
						{result ? (
							<span className="mt-0.5 block text-sm text-muted-foreground lg:truncate">
								{result}
							</span>
						) : null}
						<span className="mt-0.5 block text-sm text-muted-foreground tabular-nums lg:hidden">
							{[run.workflowName, startedAt, took].filter(Boolean).join(" · ")}
						</span>
					</span>
					<span className="hidden truncate text-sm text-secondary-foreground lg:block">
						{run.workflowName}
					</span>
					<span className="hidden text-sm text-muted-foreground tabular-nums lg:block">
						{startedAt}
					</span>
					<span className="hidden text-sm text-muted-foreground tabular-nums lg:block">
						{took}
					</span>
					<ChevronDown
						aria-hidden="true"
						className={cn(
							"text-muted-foreground transition-transform lg:col-start-7",
							isOpen && "rotate-180",
						)}
					/>
				</button>
				{run.state === "failed" &&
				document &&
				documentCount === 1 &&
				!isAskedAgain ? (
					<Button
						variant="outline"
						className="absolute top-3 right-8 lg:top-1/2 lg:-translate-y-1/2"
						onClick={() => {
							// The button goes away. The focus stays in its row.
							toggleRef.current?.focus({ preventScroll: true });
							onRunAgain(document.id);
						}}
					>
						Run again
					</Button>
				) : null}
			</div>
			{isOpen ? (
				<div className="space-y-5 pt-2 pb-8 lg:pl-56">
					{document ? (
						<Link
							to="/pictures/$pictureId"
							params={{ pictureId: document.id }}
							search={(previous) => ({ showArchived: previous.showArchived })}
							className={buttonVariants({ variant: "outline" })}
							onClick={(event) =>
								rememberOpened(
									event,
									document.id,
									event.currentTarget.closest("li"),
								)
							}
						>
							Open picture
						</Link>
					) : null}
					{canReview(run.state) ? (
						<RunReview
							runId={run.id}
							review={run.review}
							answer={run.answer}
							question={run.question}
							onChanged={onReviewed}
						/>
					) : null}
					{run.advice ? (
						<Notice tone="info">
							<p className="font-medium">{run.reason}</p>
							<p className="text-secondary-foreground">{run.advice}</p>
						</Notice>
					) : null}
					<RunStepsDetail runId={run.id} refreshToken={refreshToken} />
				</div>
			) : null}
		</li>
	);
}

export function RunsLoading() {
	return (
		<div aria-busy="true" className="border-t">
			<span className="sr-only" role="status">
				Loading
			</span>
			{["a", "b", "c", "d", "e", "f"].map((key) => (
				<div key={key} className="flex h-14.5 items-center gap-4 border-b">
					<Skeleton className="h-9 w-13.5" />
					<Skeleton className="h-4 w-20" />
					<Skeleton className="h-4 flex-1 lg:ml-12" />
				</div>
			))}
		</div>
	);
}

/**
 * Every run, or only those behind one line (`failures`) or one notice
 * (`failingWorkflowId`) of the overview.
 */
export function RunsPanel({
	initialData,
	onLoaded,
	organizationId,
	failures,
	failingWorkflowId,
}: {
	/** The newest runs of the last visit, shown until they are loaded again. */
	initialData: RunsResponse | null;
	onLoaded?: (newest: RunsResponse) => void;
	organizationId: string;
	failures?: EqualFailures;
	failingWorkflowId?: string;
}) {
	const fetchRun = useServerFn(getAgentGraphRun);
	const fetchRuns = useServerFn(getAgentGraphRuns);
	const router = useRouter();
	const isMounted = useIsMounted();
	const { askedRunIds, runAgain } = useRunAgain();
	const [runs, setRuns] = useState<RunItem[]>(initialData?.runs ?? []);
	const [nextCursor, setNextCursor] = useState<string | null>(
		initialData?.nextCursor ?? null,
	);
	const [loadState, setLoadState] = useState<"loading" | "failed" | "loaded">(
		initialData ? "loaded" : "loading",
	);
	const [loadingMore, setLoadingMore] = useState(false);
	const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
	const [expandedRunRefreshToken, setExpandedRunRefreshToken] = useState(0);

	const refreshRunById = useEffectEvent(async (runId: string) => {
		try {
			const run = await fetchRun({ data: { runId } });
			if (!run) {
				return null;
			}
			setRuns((prev) => mergeRuns([run], prev));
			return run;
		} catch {
			return null;
		}
	});

	const refreshRecentRuns = useEffectEvent(async () => {
		try {
			const result = await fetchRuns({
				data: { organizationId, failures, failingWorkflowId },
			});
			if (!result) {
				// The page shows the active organization after this.
				if (isMounted()) await router.invalidate();
				setLoadState((state) => (state === "loaded" ? state : "failed"));
				return null;
			}
			setLoadState("loaded");
			setRuns((prev) => mergeRuns(result.runs, prev));
			// The older pages that are loaded stay below, and loading goes on there.
			if (!result.runs.some((run) => runs.some(({ id }) => id === run.id))) {
				setNextCursor((prev) => result.nextCursor ?? prev);
			}
			onLoaded?.(result);
			return result.runs.map((run) => run.id);
		} catch {
			setLoadState((state) => (state === "loaded" ? state : "failed"));
			return null;
		}
	});

	useEffect(() => {
		void refreshRecentRuns();
	}, []);

	const refreshSoon = useGathered<string>((runIds) => {
		void refreshChanged([...runIds], {
			isPageAsked: false,
			loadPage: refreshRecentRuns,
			loadOne: refreshRunById,
			askAgain: refreshSoon,
			isMounted,
		});
	});
	const refreshStepsSoon = useGathered<string>((runIds) => {
		if (expandedRunId && runIds.has(expandedRunId)) {
			setExpandedRunRefreshToken((token) => token + 1);
		}
	});

	useDashboardRealtimeEvent(
		DASHBOARD_REALTIME_SCOPE.runs,
		({ runId, reason }) => {
			if (!runId) return;
			const shown = runs.find((run) => run.id === runId);
			if (!shown && (failures || failingWorkflowId)) return;
			if (runId === expandedRunId) refreshStepsSoon(runId);
			// A step changes nothing in the row of a run that is known to work.
			if (
				reason !== DASHBOARD_REALTIME_REASON.runStepChanged ||
				shown?.status !== "running"
			) {
				refreshSoon(runId);
			}
		},
	);

	useDashboardRealtimeReconnect(() => {
		void refreshRecentRuns();
		if (expandedRunId) {
			refreshSoon(expandedRunId);
			refreshStepsSoon(expandedRunId);
		}
	});

	const loadMore = async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const result = await fetchRuns({
				data: {
					organizationId,
					cursor: nextCursor,
					failures,
					failingWorkflowId,
				},
			});
			if (!result) {
				if (isMounted()) await router.invalidate();
				return;
			}
			setRuns((prev) => mergeRuns(prev, result.runs));
			setNextCursor(result.nextCursor);
		} catch {
			toast.error("More runs could not be loaded.");
		} finally {
			setLoadingMore(false);
		}
	};

	if (loadState === "loading") return <RunsLoading />;
	if (loadState === "failed") {
		return (
			<FailedNotice onTryAgain={async () => refreshRecentRuns()}>
				The runs could not be loaded.
			</FailedNotice>
		);
	}
	if (runs.length === 0) {
		if (failingWorkflowId) {
			return (
				<Empty title="This workflow works again">
					Its latest run did not fail.
				</Empty>
			);
		}
		return failures ? (
			<Empty title="None of these runs needs you any more">
				They were run again, or are older than 14 days.
			</Empty>
		) : (
			<Empty title="No runs yet">
				Open a picture under{" "}
				<Link to="/pictures" className="rounded-sm underline">
					Pictures
				</Link>{" "}
				and run a workflow on it.
			</Empty>
		);
	}

	return (
		<>
			<div
				aria-hidden="true"
				className={cn(
					"hidden gap-x-4 pb-2 text-sm text-muted-foreground lg:grid",
					columnsClassName,
				)}
			>
				<span>State</span>
				<span>Picture</span>
				<span>Workflow</span>
				<span>Started</span>
				<span>Took</span>
			</div>
			<ul className="border-t">
				{runs.map((run) => (
					<RunRow
						key={run.id}
						run={run}
						isOpen={expandedRunId === run.id}
						isAskedAgain={askedRunIds.has(run.id)}
						refreshToken={expandedRunRefreshToken}
						onImageError={() => void refreshRunById(run.id)}
						onReviewed={() => void refreshRunById(run.id)}
						onRunAgain={(documentId) =>
							void runAgain({
								runId: run.id,
								workflowId: run.agentGraphId,
								documentId,
							}).then((hasStarted) => {
								if (hasStarted) toast.success("The workflow runs again");
							})
						}
						onToggle={() =>
							setExpandedRunId((prev) => (prev === run.id ? null : run.id))
						}
					/>
				))}
			</ul>
			{nextCursor ? (
				<div className="mt-6 flex justify-center">
					<Button variant="outline" onClick={loadMore} disabled={loadingMore}>
						{loadingMore ? "Loading..." : "Load more"}
					</Button>
				</div>
			) : null}
		</>
	);
}
