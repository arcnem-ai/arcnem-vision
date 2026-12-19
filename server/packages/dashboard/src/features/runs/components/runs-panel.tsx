import { DASHBOARD_REALTIME_SCOPE } from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { Activity, ChevronDown, Clock, Zap } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { useDashboardRealtime } from "@/features/realtime/dashboard-realtime-provider";
import { RunStepsDetail } from "@/features/runs/components/run-steps-detail";
import {
	getAgentGraphRun,
	getAgentGraphRuns,
} from "@/features/runs/server/runs-data";
import type { RunItem, RunsResponse } from "@/features/runs/types";
import { cn } from "@/lib/utils";

function statusBadgeVariant(status: string) {
	switch (status) {
		case "completed":
			return "bg-emerald-100 text-emerald-700 border-emerald-200";
		case "running":
			return "bg-amber-100 text-amber-700 border-amber-200";
		case "failed":
			return "bg-rose-100 text-rose-700 border-rose-200";
		case "queued":
			return "bg-slate-100 text-slate-600 border-slate-200";
		default:
			return "bg-slate-100 text-slate-600 border-slate-200";
	}
}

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

function statusIcon(status: string) {
	switch (status) {
		case "completed":
			return <Zap className="size-4 text-emerald-600" />;
		case "running":
			return <Activity className="size-4 animate-pulse text-amber-600" />;
		case "failed":
			return <Zap className="size-4 text-rose-500" />;
		case "queued":
			return <Clock className="size-4 text-slate-500" />;
		default:
			return <Clock className="size-4 text-slate-400" />;
	}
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
	return (
		<Card
			className={cn(
				"overflow-hidden border-slate-200/60 bg-white/80 shadow-sm transition-all hover:shadow-md",
				isExpanded && "ring-1 ring-slate-200",
			)}
		>
			<button
				type="button"
				className="w-full cursor-pointer text-left"
				onClick={onToggle}
			>
				<CardHeader className="px-4 pb-2 sm:px-6">
					<div className="flex items-center gap-2">
						<div
							className={cn(
								"flex size-8 shrink-0 items-center justify-center rounded-lg",
								run.status === "completed" && "bg-emerald-50",
								run.status === "running" && "bg-amber-50",
								run.status === "failed" && "bg-rose-50",
								run.status === "queued" && "bg-slate-100",
								!["completed", "running", "failed", "queued"].includes(
									run.status,
								) && "bg-slate-100",
							)}
						>
							{statusIcon(run.status)}
						</div>
						<div className="min-w-0 flex-1">
							<CardTitle className="truncate text-sm font-medium">
								{run.workflowName}
							</CardTitle>
							<CardDescription className="text-xs">
								{formatTimestamp(run.startedAt)}
								<span className="ml-2 tabular-nums text-slate-400">
									{formatDuration(run.status, run.startedAt, run.finishedAt)}
								</span>
							</CardDescription>
						</div>
						<Badge
							variant="outline"
							className={cn(
								"hidden shrink-0 rounded-full text-[11px] sm:inline-flex",
								statusBadgeVariant(run.status),
							)}
						>
							{run.status}
						</Badge>
						<ChevronDown
							className={cn(
								"size-4 shrink-0 text-slate-400 transition-transform",
								isExpanded && "rotate-180",
							)}
						/>
					</div>
					{run.error ? (
						<p className="mt-1 truncate pl-10 text-xs text-rose-500">
							{run.error.length > 100
								? `${run.error.slice(0, 100)}...`
								: run.error}
						</p>
					) : null}
				</CardHeader>
			</button>
			{isExpanded ? (
				<CardContent className="px-4 pt-0 sm:px-6">
					<RunStepsDetail runId={run.id} refreshToken={refreshToken} />
				</CardContent>
			) : null}
		</Card>
	);
}

export function RunsPanel({
	initialData,
	organizationId,
}: {
	initialData: RunsResponse;
	organizationId: string;
}) {
	const { lastEvent, reconnectCount } = useDashboardRealtime();
	const fetchRun = useServerFn(getAgentGraphRun);
	const fetchRuns = useServerFn(getAgentGraphRuns);
	const [runs, setRuns] = useState<RunItem[]>(initialData.runs);
	const [nextCursor, setNextCursor] = useState<string | null>(
		initialData.nextCursor,
	);
	const [loadingMore, setLoadingMore] = useState(false);
	const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
	const [expandedRunRefreshToken, setExpandedRunRefreshToken] = useState(0);

	useEffect(() => {
		setRuns(initialData.runs);
		setNextCursor(initialData.nextCursor);
	}, [initialData.nextCursor, initialData.runs]);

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
				data: { organizationId },
			});
			setRuns((prev) => mergeRuns(result.runs, prev));
			setNextCursor(result.nextCursor);
			return result;
		} catch {
			return null;
		}
	});

	useEffect(() => {
		void refreshRecentRuns();
	}, []);

	useEffect(() => {
		if (!lastEvent || lastEvent.scope !== DASHBOARD_REALTIME_SCOPE.runs) {
			return;
		}
		if (!lastEvent.runId) {
			return;
		}

		const runId = lastEvent.runId;

		void (async () => {
			await refreshRunById(runId);
			if (expandedRunId === runId) {
				setExpandedRunRefreshToken((token) => token + 1);
			}
		})();
	}, [expandedRunId, lastEvent]);

	useEffect(() => {
		if (reconnectCount === 0) {
			return;
		}

		void (async () => {
			await refreshRecentRuns();
			if (expandedRunId) {
				await refreshRunById(expandedRunId);
				setExpandedRunRefreshToken((token) => token + 1);
			}
		})();
	}, [expandedRunId, reconnectCount]);

	const loadMore = async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const result = await fetchRuns({
				data: { organizationId, cursor: nextCursor },
			});
			setRuns((prev) => mergeRuns(prev, result.runs));
			setNextCursor(result.nextCursor);
		} catch {
			// silently fail, user can retry
		} finally {
			setLoadingMore(false);
		}
	};

	if (runs.length === 0) {
		return (
			<Card className="border-slate-200/60 bg-white/80 py-16 text-center shadow-sm">
				<CardHeader>
					<div className="flex flex-col items-center gap-3">
						<div className="rounded-2xl bg-slate-100 p-4">
							<Activity className="size-8 text-slate-300" />
						</div>
						<div>
							<CardTitle className="text-slate-500">No runs yet</CardTitle>
							<CardDescription className="mt-1">
								Agent graph runs will appear here once workflows are executed.
							</CardDescription>
						</div>
					</div>
				</CardHeader>
			</Card>
		);
	}

	return (
		<div className="space-y-3">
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
			{nextCursor ? (
				<div className="flex justify-center pt-2">
					<Button
						type="button"
						variant="outline"
						onClick={loadMore}
						disabled={loadingMore}
						className="rounded-full border-slate-300 text-slate-600"
					>
						{loadingMore ? "Loading..." : "Load more"}
					</Button>
				</div>
			) : null}
		</div>
	);
}
