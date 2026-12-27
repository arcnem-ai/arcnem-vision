import { DASHBOARD_REALTIME_SCOPE } from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import { useGathered } from "@/features/realtime/use-gathered";
import {
	getAgentGraphRunSteps,
	getAgentGraphRuns,
} from "@/features/runs/server/runs-data";
import type { RunItem } from "@/features/runs/types";
import { type NodeRunState, readNodeRunStates } from "./run-on-canvas";

export type LatestRun = {
	run: RunItem;
	nodeStates: ReadonlyMap<string, NodeRunState>;
};

/** The latest run of a workflow, kept current. Null without a run. */
export function useLatestRun(
	organizationId: string | null,
	workflowId: string | null,
) {
	const fetchRuns = useServerFn(getAgentGraphRuns);
	const fetchSteps = useServerFn(getAgentGraphRunSteps);
	const [latest, setLatest] = useState<
		(LatestRun & { workflowId: string }) | null
	>(null);
	const requestIdRef = useRef(0);

	const refresh = useEffectEvent(async () => {
		if (!organizationId || !workflowId) return;
		const requestId = ++requestIdRef.current;
		try {
			const answer = await fetchRuns({
				data: { organizationId, workflowId, limit: 1 },
			});
			// Null when another organization is active. Loading the page again would
			// drop what the person changed here.
			const run = answer?.runs[0];
			if (!run) return;
			const { steps } = await fetchSteps({ data: { runId: run.id } });
			if (requestId !== requestIdRef.current) return;
			setLatest({ workflowId, run, nodeStates: readNodeRunStates(run, steps) });
		} catch {
			// The editor works without it, and the next event tries again.
		}
	});

	useEffect(() => {
		if (workflowId) void refresh();
		return () => {
			requestIdRef.current += 1;
		};
	}, [workflowId]);

	// One run sends many events, and the last one must not be missed.
	const refreshSoon = useGathered(() => void refresh());
	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, (event) => {
		if (!workflowId) return;
		// A service from before the field does not name the workflow: look then.
		if (event.workflowId && event.workflowId !== workflowId) return;
		refreshSoon(workflowId);
	});
	useDashboardRealtimeReconnect(() => {
		if (workflowId) refreshSoon(workflowId);
	});

	return latest?.workflowId === workflowId ? latest : null;
}
