import {
	DASHBOARD_REALTIME_SCOPE,
	type EqualFailures,
} from "@arcnem-vision/shared";
import { useHydrated } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown } from "lucide-react";
import {
	type ComponentProps,
	useEffect,
	useEffectEvent,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { RunStepsDetail } from "@/features/runs/components/run-steps-detail";
import {
	getAgentGraphRun,
	getAgentGraphRuns,
} from "@/features/runs/server/runs-data";
import type { RunItem, RunsResponse } from "@/features/runs/types";
import { cn } from "@/lib/utils";

const runStatus: Record<
	string,
	{ kind: ComponentProps<typeof Status>["kind"]; label: string }
> = {
	completed: { kind: "done", label: "Completed" },
	running: { kind: "running", label: "Running" },
	failed: { kind: "failed", label: "Failed" },
	queued: { kind: "waiting", label: "Queued" },
};

function formatDuration(
	status: string,
	start: string,
	end: string | null,
): string {
	// A queued run waits for its organization's concurrency budget.
	if (!end) return status === "queued" ? "queued" : "running";
	const ms = new Date(end).getTime() - new Date(start).getTime();
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function formatTimestamp(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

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

function RunRow({
	run,
	isExpanded,
	onToggle,
	refreshToken,
}: {
	run: RunItem;
	isExpanded: boolean;
	onToggle: () => void;
	refreshToken: number;
}) {
	const status = runStatus[run.status] ?? { kind: "other", label: run.status };
	// The server does not know the time zone of the reader.
	const startedAt = useHydrated() ? formatTimestamp(run.startedAt) : null;
	return (
		<li className="border-b">
			<button
				type="button"
				aria-expanded={isExpanded}
				className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 rounded-sm py-2.5 text-left transition-colors hover:bg-muted sm:grid-cols-[8rem_minmax(0,1fr)_auto_5rem_auto]"
				onClick={onToggle}
			>
				<Status kind={status.kind}>{status.label}</Status>
				<span className="order-last col-span-full min-w-0 sm:order-none sm:col-span-1">
					<span className="block truncate font-medium">{run.workflowName}</span>
					{run.error ? (
						<span className="block truncate text-sm text-muted-foreground">
							{run.error}
						</span>
					) : null}
				</span>
				<span className="hidden text-sm text-muted-foreground tabular-nums sm:block">
					{startedAt}
				</span>
				<span className="hidden text-right text-sm text-muted-foreground tabular-nums sm:block">
					{formatDuration(run.status, run.startedAt, run.finishedAt)}
				</span>
				<span className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
					<span className="sm:hidden">
						{startedAt} ·{" "}
						{formatDuration(run.status, run.startedAt, run.finishedAt)}
					</span>
					<ChevronDown
						className={cn("transition-transform", isExpanded && "rotate-180")}
					/>
				</span>
			</button>
			{isExpanded ? (
				<RunStepsDetail runId={run.id} refreshToken={refreshToken} />
			) : null}
		</li>
	);
}

/** Every run, or with `failures` only the runs of one line on the overview. */
export function RunsPanel({
	initialData,
	organizationId,
	failures,
}: {
	/** Null while nothing is loaded for `failures`. */
	initialData: RunsResponse | null;
	organizationId: string;
	failures?: EqualFailures;
}) {
	const fetchRun = useServerFn(getAgentGraphRun);
	const fetchRuns = useServerFn(getAgentGraphRuns);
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

	useEffect(() => {
		if (!initialData) return;
		setRuns(initialData.runs);
		setNextCursor(initialData.nextCursor);
	}, [initialData]);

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
				data: { organizationId, failures },
			});
			setLoadState("loaded");
			setRuns((prev) => mergeRuns(result.runs, prev));
			setNextCursor(result.nextCursor);
			return result;
		} catch {
			setLoadState((state) => (state === "loaded" ? state : "failed"));
			return null;
		}
	});

	useEffect(() => {
		void refreshRecentRuns();
	}, []);

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, ({ runId }) => {
		if (!runId || (failures && !runs.some((run) => run.id === runId))) {
			return;
		}

		void (async () => {
			await refreshRunById(runId);
			if (expandedRunId === runId) {
				setExpandedRunRefreshToken((token) => token + 1);
			}
		})();
	});

	useDashboardRealtimeReconnect(() => {
		void (async () => {
			await refreshRecentRuns();
			if (expandedRunId) {
				await refreshRunById(expandedRunId);
				setExpandedRunRefreshToken((token) => token + 1);
			}
		})();
	});

	const loadMore = async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const result = await fetchRuns({
				data: { organizationId, cursor: nextCursor, failures },
			});
			setRuns((prev) => mergeRuns(prev, result.runs));
			setNextCursor(result.nextCursor);
		} catch {
			// silently fail, user can retry
		} finally {
			setLoadingMore(false);
		}
	};

	if (loadState === "loading") {
		return (
			<div aria-busy="true" className="space-y-3">
				{["a", "b", "c"].map((key) => (
					<Skeleton key={key} className="h-10 w-full" />
				))}
			</div>
		);
	}
	if (loadState === "failed") {
		return (
			<Notice tone="error">
				The runs could not be loaded.{" "}
				<button
					type="button"
					className="rounded-sm font-medium underline underline-offset-4"
					onClick={() => void refreshRecentRuns()}
				>
					Try again
				</button>
			</Notice>
		);
	}
	if (runs.length === 0) {
		return failures ? (
			<Empty title="None of these runs needs you any more">
				They were run again, or are older than 14 days.
			</Empty>
		) : (
			<Empty title="No runs yet">
				A run appears here each time a workflow reads a picture.
			</Empty>
		);
	}

	return (
		<>
			<ul className="border-t">
				{runs.map((run) => (
					<RunRow
						key={run.id}
						run={run}
						isExpanded={expandedRunId === run.id}
						refreshToken={expandedRunRefreshToken}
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
