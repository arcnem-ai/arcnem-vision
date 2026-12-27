import {
	reviewRunInputSchema,
	runReviewResponseSchema,
} from "@arcnem-vision/shared";
import { z } from "zod";
import { fetchDashboardAPI } from "@/lib/api-server";

const requestSchema = z.object({
	runId: z.string().min(1),
	review: reviewRunInputSchema.nullable(),
});

/**
 * Sends a review to the API, or takes it back with null. A page that was opened
 * before a release can send another shape, which must not take a review back.
 */
export async function saveReview(input: unknown) {
	const request = requestSchema.safeParse(input);
	if (!request.success) {
		throw new Error(
			"The review could not be read. Reload the page and try again.",
		);
	}
	const { runId, review } = request.data;
	return fetchDashboardAPI(
		`/dashboard/runs/${encodeURIComponent(runId)}/review`,
		{
			...(review === null
				? { method: "DELETE" }
				: { method: "PUT", body: review }),
			fallbackErrorMessage: "The review could not be saved.",
		},
		runReviewResponseSchema,
	);
}
