import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef } from "react";
import { JsonDetails } from "@/components/ui/json-details";
import { FailedNotice, Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { useLoaded } from "@/features/documents/use-loaded";
import { getAgentGraphRunSteps } from "@/features/runs/server/runs-data";
import type { RunStepsResponse } from "@/features/runs/types";
import { duration } from "@/lib/time";
import { DecisionAnswers, extractDecisionSummary } from "./decision-answers";
import { extractModelAnswers, ModelAnswers } from "./model-answers";

export function RunStepsDetail({
	runId,
	refreshToken = 0,
}: {
	runId: string;
	refreshToken?: number;
}) {
	const fetchSteps = useServerFn(getAgentGraphRunSteps);
	const { data, error, reload } = useLoaded<RunStepsResponse>(
		() => fetchSteps({ data: { runId } }),
		"The steps could not be loaded.",
	);
	const loadedTokenRef = useRef(refreshToken);
	useEffect(() => {
		if (loadedTokenRef.current === refreshToken) return;
		loadedTokenRef.current = refreshToken;
		reload();
	}, [refreshToken, reload]);

	if (error && !data) {
		return (
			<FailedNotice onTryAgain={async () => reload()}>{error}</FailedNotice>
		);
	}
	if (!data) {
		return (
			<div aria-busy="true" className="space-y-2">
				<span className="sr-only" role="status">
					Loading
				</span>
				<Skeleton className="h-5 w-48" />
				<Skeleton className="h-5 w-full" />
				<Skeleton className="h-5 w-full" />
			</div>
		);
	}
	return <RunStepsView data={data} />;
}

const isStored = (state: unknown) => state !== null && state !== undefined;

export function RunStepsView({ data }: { data: RunStepsResponse }) {
	return (
		<div className="min-w-0 space-y-5">
			{/* A run that failed before its first step still has an error. */}
			{data.error ? <Notice tone="error">{data.error}</Notice> : null}

			{data.steps.length === 0 ? (
				<p className="text-sm text-muted-foreground">No steps</p>
			) : (
				<ol className="space-y-5">
					{data.steps.map((step) => {
						const decisionSummary = extractDecisionSummary(step.stateDelta);
						const modelAnswers = extractModelAnswers(
							step.stateDelta,
							step.nodeKey,
						);
						return (
							<li key={step.id} className="min-w-0 space-y-2">
								<div className="flex items-baseline gap-3 tabular-nums">
									<span className="w-4 shrink-0 text-sm text-muted-foreground">
										{step.stepOrder}
									</span>
									<span className="min-w-0 font-medium wrap-anywhere">
										{step.nodeKey}
									</span>
									<span className="ml-auto shrink-0 text-sm text-muted-foreground">
										{step.finishedAt
											? duration(step.startedAt, step.finishedAt)
											: "In progress"}
									</span>
								</div>
								<div className="space-y-2 pl-7">
									{decisionSummary ? (
										<DecisionAnswers summary={decisionSummary} />
									) : null}
									{modelAnswers ? (
										<ModelAnswers summary={modelAnswers} />
									) : null}
									{isStored(step.stateDelta) ? (
										<JsonDetails title="Output" data={step.stateDelta} />
									) : null}
								</div>
							</li>
						);
					})}
				</ol>
			)}

			{isStored(data.initialState) || isStored(data.finalState) ? (
				<div className="space-y-2 border-t pt-3">
					{isStored(data.initialState) ? (
						<JsonDetails title="First state" data={data.initialState} />
					) : null}
					{isStored(data.finalState) ? (
						<JsonDetails title="Final state" data={data.finalState} />
					) : null}
				</div>
			) : null}
		</div>
	);
}
