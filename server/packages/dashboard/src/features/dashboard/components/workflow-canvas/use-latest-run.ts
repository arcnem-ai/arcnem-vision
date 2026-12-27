import { DASHBOARD_REALTIME_SCOPE } from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
	useDashboardRealtimeEvent,
	useDashboardRealtimeReconnect,
} from "@/features/realtime/dashboard-realtime-provider";
import {
	getAgentGraphRunSteps,
	getAgentGraphRuns,
} from "@/features/runs/server/runs-data";
import type { RunItem } from "@/features/runs/types";
import { type NodeRunState, readNodeRunStates } from "./run-on-canvas";

const REFRESH_EVERY_MS = 1000;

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
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const refresh = useEffectEvent(async () => {
		if (!organizationId || !workflowId) return;
		const requestId = ++requestIdRef.current;
		try {
			const [run] = (
				await fetchRuns({ data: { organizationId, workflowId, limit: 1 } })
			).runs;
			if (!run) return;
			const { steps } = await fetchSteps({ data: { runId: run.id } });
			if (requestId !== requestIdRef.current) return;
			setLatest({ workflowId, run, nodeStates: readNodeRunStates(run, steps) });
		} catch {
			// The editor works without it, and the next event tries again.
		}
	});

	// One run sends many events, and the last one must not be missed.
	const refreshSoon = useEffectEvent(() => {
		if (!workflowId || timerRef.current) return;
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			void refresh();
		}, REFRESH_EVERY_MS);
	});

	useEffect(() => {
		if (workflowId) void refresh();
		return () => {
			requestIdRef.current += 1;
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = null;
		};
	}, [workflowId]);

	useDashboardRealtimeEvent(DASHBOARD_REALTIME_SCOPE.runs, () => refreshSoon());
	useDashboardRealtimeReconnect(() => refreshSoon());

	return latest?.workflowId === workflowId ? latest : null;
}
