import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { getAgentGraphRunSteps } from "@/features/runs/server/runs-data";
import type { RunStepsResponse } from "@/features/runs/types";
import { DecisionAnswers, extractDecisionSummary } from "./decision-answers";
import { extractModelAnswers, ModelAnswers } from "./model-answers";

function formatDuration(start: string, end: string | null): string {
	if (!end) return "in progress";
	const ms = new Date(end).getTime() - new Date(start).getTime();
	if (ms < 1000) return `${ms}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function JsonBlock({ title, data }: { title: string; data: unknown }) {
	return (
		<div>
			<p className="mb-1 text-sm text-muted-foreground">{title}</p>
			<pre className="max-h-48 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">
				{JSON.stringify(data, null, 2)}
			</pre>
		</div>
	);
}

export function RunStepsDetail({
	runId,
	refreshToken = 0,
}: {
	runId: string;
	refreshToken?: number;
}) {
	const fetchSteps = useServerFn(getAgentGraphRunSteps);
	const [data, setData] = useState<RunStepsResponse | null>(null);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		const refreshSequence = refreshToken;
		let cancelled = false;
		setLoading(true);
		fetchSteps({ data: { runId } })
			.then((result: RunStepsResponse) => {
				if (!cancelled && refreshSequence === refreshToken) setData(result);
			})
			.catch(() => {
				if (!cancelled && refreshSequence === refreshToken) setData(null);
			})
			.finally(() => {
				if (!cancelled && refreshSequence === refreshToken) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [fetchSteps, refreshToken, runId]);

	if (loading) {
		return (
			<div className="space-y-2 pt-2 pb-6">
				<Skeleton className="h-4 w-32" />
				<Skeleton className="h-16 w-full" />
				<Skeleton className="h-16 w-full" />
			</div>
		);
	}

	return <RunStepsView data={data} />;
}

export function RunStepsView({ data }: { data: RunStepsResponse | null }) {
	// A run that failed before its first step still has an error to show in full.
	if (!data || (data.steps.length === 0 && !data.error)) {
		return (
			<p className="pt-2 pb-6 text-sm text-muted-foreground">
				No steps recorded for this run.
			</p>
		);
	}

	return (
		<div className="min-w-0 space-y-6 pt-2 pb-8 sm:pl-36">
			{data.error ? <Notice tone="error">{data.error}</Notice> : null}

			{data.initialState !== null && data.initialState !== undefined ? (
				<JsonBlock title="Initial state" data={data.initialState} />
			) : null}

			{data.steps.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					No steps recorded for this run.
				</p>
			) : (
				<ol className="space-y-6">
					{data.steps.map((step) => {
						const decisionSummary = extractDecisionSummary(step.stateDelta);
						const modelAnswers = extractModelAnswers(
							step.stateDelta,
							step.nodeKey,
						);
						return (
							<li key={step.id} className="min-w-0 space-y-3">
								<div className="flex items-baseline gap-2 border-b pb-1.5 tabular-nums">
									<span className="text-sm text-muted-foreground">
										{step.stepOrder}
									</span>
									<span className="min-w-0 font-medium wrap-anywhere">
										{step.nodeKey}
									</span>
									<span className="ml-auto shrink-0 text-sm text-muted-foreground">
										{formatDuration(step.startedAt, step.finishedAt)}
									</span>
								</div>
								{decisionSummary ? (
									<DecisionAnswers summary={decisionSummary} />
								) : null}
								{modelAnswers ? <ModelAnswers summary={modelAnswers} /> : null}
								{step.stateDelta !== null && step.stateDelta !== undefined ? (
									<JsonBlock title="State delta" data={step.stateDelta} />
								) : null}
							</li>
						);
					})}
				</ol>
			)}

			{data.finalState !== null && data.finalState !== undefined ? (
				<JsonBlock title="Final state" data={data.finalState} />
			) : null}
		</div>
	);
}
