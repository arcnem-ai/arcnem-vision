import { Status } from "@/components/ui/status";
import type { LatestResult } from "@/features/runs/types";

const stateWords = {
	failed: { kind: "failed", word: "Failed" },
	needs_review: { kind: "review", word: "Needs review" },
	running: { kind: "running", word: "Reading" },
	done: { kind: "done", word: "Done" },
} as const;

/** The state of a run, in the same words in every section. */
export function RunState({
	state,
	isQueued,
	className,
}: {
	state: LatestResult["state"];
	isQueued?: boolean;
	className?: string;
}) {
	const { kind, word } = stateWords[state];
	return (
		<Status kind={isQueued ? "waiting" : kind} className={className}>
			{isQueued ? "Queued" : word}
		</Status>
	);
}

/** What a run answered, and to which question. */
export function RunAnswer({
	answer,
	question,
}: Pick<LatestResult, "answer" | "question">) {
	return answer ? (
		<>
			<span className="font-semibold text-foreground tabular-nums">
				{answer}
			</span>
			{question ? (
				<span className="ml-2 text-secondary-foreground">{question}</span>
			) : null}
		</>
	) : null;
}
