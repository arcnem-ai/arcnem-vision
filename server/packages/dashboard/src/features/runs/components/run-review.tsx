import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { RunReview as Review } from "@/features/runs/types";
import { useReviewRun } from "@/features/runs/use-review-run";
import { dayAndTime } from "@/lib/time";

/** The one button that ends a review, and then who pressed it and when. */
export function RunReview({
	runId,
	review,
	onChanged,
}: {
	runId: string;
	review: Review | null;
	onChanged: () => void;
}) {
	const save = useReviewRun();
	const [isSaving, setIsSaving] = useState(false);
	// The server does not know the time zone of the reader.
	const isHydrated = useHydrated();

	const change = async (looksRight: boolean) => {
		if (isSaving) return;
		setIsSaving(true);
		if (await save(runId, looksRight)) onChanged();
		setIsSaving(false);
	};

	// One button in both states and never disabled, so it keeps the focus.
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
			{review ? (
				<p className="text-sm text-muted-foreground">
					Looks right, says {review.by ?? "somebody who left"}
					{isHydrated ? (
						<>
							{" · "}
							<time dateTime={review.at} className="tabular-nums">
								{dayAndTime(review.at)}
							</time>
						</>
					) : null}
				</p>
			) : null}
			<Button
				variant="outline"
				aria-busy={isSaving}
				onClick={() => void change(!review)}
			>
				{review ? "Take back" : "Looks right"}
			</Button>
		</div>
	);
}
