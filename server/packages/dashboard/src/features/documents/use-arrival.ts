import { useEffect, useLayoutEffect, useState } from "react";

/** The longest that a loaded answer waits for what comes before it. */
const LONGEST_WAIT_MS = 400;
/** After this every part is there, so nothing is drawn a second time. */
const ARRIVAL_MS = 700;

// The runs whose answer the person has seen since the dashboard was opened.
const seenRunIds = new Set<string>();

/**
 * A new answer arrives in the order of the steps: first what was found, then the
 * answer. One that was seen before is just there.
 */
export function useArrival(
	/** Null while there is no answer. */
	runId: string | null,
	/** Everything about the picture is loaded, or failed to. */
	isSettled: boolean,
): "waiting" | "arriving" | "there" {
	const [arrivingRunId, setArrivingRunId] = useState<string | null>(null);

	useLayoutEffect(() => {
		if (!runId || seenRunIds.has(runId)) return;
		const arrive = () => {
			seenRunIds.add(runId);
			setArrivingRunId(runId);
		};
		if (isSettled) return arrive();
		const timer = setTimeout(arrive, LONGEST_WAIT_MS);
		return () => clearTimeout(timer);
	}, [runId, isSettled]);

	useEffect(() => {
		if (!arrivingRunId) return;
		const timer = setTimeout(() => setArrivingRunId(null), ARRIVAL_MS);
		return () => clearTimeout(timer);
	}, [arrivingRunId]);

	if (!runId) return "there";
	if (arrivingRunId === runId) return "arriving";
	return seenRunIds.has(runId) ? "there" : "waiting";
}
