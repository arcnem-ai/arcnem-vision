import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { reviewRun } from "@/features/runs/server/runs-data";
import { errorMessage } from "@/lib/utils";

/** Says that a run looks right, or takes that back. False when it failed. */
export function useReviewRun() {
	const save = useServerFn(reviewRun);
	return async (runId: string, looksRight: boolean) => {
		try {
			await save({ data: { runId, looksRight } });
			return true;
		} catch (error) {
			toast.error(errorMessage(error, "The review could not be saved."));
			return false;
		}
	};
}
