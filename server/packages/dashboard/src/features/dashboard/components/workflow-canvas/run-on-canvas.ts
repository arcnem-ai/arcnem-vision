import type { RunItem, RunStepsResponse } from "@/features/runs/types";

export type NodeRunState = "running" | "failed" | "done";

function hasError(delta: unknown) {
	return (
		typeof delta === "object" &&
		delta !== null &&
		"error" in delta &&
		"state" in delta &&
		delta.state === null
	);
}

/** Where a run is: the state of every node it reached, by the node's last step. */
export function readNodeRunStates(
	run: Pick<RunItem, "status">,
	steps: RunStepsResponse["steps"],
) {
	const states = new Map<string, NodeRunState>();
	for (const step of [...steps].sort((a, b) => a.stepOrder - b.stepOrder)) {
		// A step that never ended in a run that did was cut off.
		const open = run.status === "running" ? "running" : "failed";
		states.set(
			step.nodeKey,
			!step.finishedAt ? open : hasError(step.stateDelta) ? "failed" : "done",
		);
	}
	return states;
}
