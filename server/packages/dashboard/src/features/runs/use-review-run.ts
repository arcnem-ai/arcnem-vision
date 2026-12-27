import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { reviewRun } from "@/features/runs/server/runs-data";
import type { ReviewRunInput } from "@/features/runs/types";
import { errorMessage } from "@/lib/utils";

/**
 * Says whether the answer of a run is right, or takes that back with null. False
 * when it failed.
 */
export function useReviewRun() {
	const save = useServerFn(reviewRun);
	return async (runId: string, review: ReviewRunInput | null) => {
		try {
			await save({ data: { runId, review } });
			return true;
		} catch (error) {
			toast.error(errorMessage(error, "The review could not be saved."));
			return false;
		}
	};
}
