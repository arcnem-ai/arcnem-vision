import type { ComponentProps } from "react";
import { Status } from "@/components/ui/status";
import { Toggle } from "@/components/ui/toggle";
import { dayAndTime } from "@/lib/time";
import type { LatestRun } from "./use-latest-run";

const states: Record<
	string,
	{ kind: ComponentProps<typeof Status>["kind"]; word: string }
> = {
	completed: { kind: "done", word: "Done" },
	running: { kind: "running", word: "Running" },
	failed: { kind: "failed", word: "Failed" },
	queued: { kind: "waiting", word: "Queued" },
};

/** The latest run under the canvas, in words, and whether the nodes show it. */
export function RunLine({
	latest: { run, nodeStates },
	isShown,
	onShownChange,
}: {
	latest: LatestRun;
	isShown: boolean;
	onShownChange: (isShown: boolean) => void;
}) {
	const { kind, word } = states[run.status] ?? {
		kind: "other",
		word: run.status,
	};
	const at = [...nodeStates]
		.filter(([, state]) => state === run.status)
		.map(([nodeKey]) => nodeKey);
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2 text-sm sm:px-6">
			<Toggle
				variant="quiet"
				className="-ml-2.5"
				pressed={isShown}
				onPressedChange={onShownChange}
			>
				Latest run
			</Toggle>
			<time
				dateTime={run.startedAt}
				className="text-muted-foreground tabular-nums"
			>
				{dayAndTime(run.startedAt)}
			</time>
			<div role="status" className="flex">
				<Status kind={kind} className="shrink">
					{at.length > 0 ? `${word} at ${at.join(", ")}` : word}
				</Status>
			</div>
		</div>
	);
}
