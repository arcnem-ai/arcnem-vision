import { expect, test } from "bun:test";
import type { RunStepsResponse } from "@/features/runs/types";
import { readNodeRunStates } from "./run-on-canvas";

const AT = "2026-12-01T00:00:00.000Z";

function step(
	stepOrder: number,
	nodeKey: string,
	change: Partial<RunStepsResponse["steps"][number]> = {},
): RunStepsResponse["steps"][number] {
	return {
		id: `step-${stepOrder}`,
		nodeKey,
		stepOrder,
		stateDelta: { text: "read" },
		startedAt: AT,
		finishedAt: AT,
		...change,
	};
}

test("an open step is where the run is", () => {
	const states = readNodeRunStates({ status: "running" }, [
		step(1, "read"),
		step(2, "decide", { finishedAt: null, stateDelta: null }),
	]);
	expect([...states]).toEqual([
		["read", "done"],
		["decide", "running"],
	]);
});

test("a step with an error, or cut off by the end of the run, failed", () => {
	const states = readNodeRunStates({ status: "failed" }, [
		step(1, "read", { stateDelta: { error: "no answer", state: null } }),
		step(2, "decide", { finishedAt: null, stateDelta: null }),
	]);
	expect([...states.values()]).toEqual(["failed", "failed"]);
});

test("a node that ran more than once shows its last step", () => {
	const states = readNodeRunStates({ status: "running" }, [
		step(3, "supervisor", { finishedAt: null, stateDelta: null }),
		step(1, "supervisor"),
		step(2, "worker"),
	]);
	expect(states.get("supervisor")).toBe("running");
	expect(states.get("worker")).toBe("done");
});
