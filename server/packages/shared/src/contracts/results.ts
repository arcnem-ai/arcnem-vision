import { z } from "zod";

export const resultStateSchema = z.enum([
	"running",
	"failed",
	"needs_review",
	"done",
]);

export type ResultState = z.infer<typeof resultStateSchema>;

// A decision gives a number from 0 to 1. A worker says low, medium or high.
export const resultConfidenceSchema = z.union([
	z.number().min(0).max(1),
	z.enum(["low", "medium", "high"]),
]);

export type ResultConfidence = z.infer<typeof resultConfidenceSchema>;

export const resultLineSchema = z.object({
	runId: z.string().min(1),
	workflowId: z.string().min(1),
	workflowName: z.string().min(1),
	state: resultStateSchema,
	// Failed or needs review, and not run again since.
	needsPerson: z.boolean(),
	// Such as "Yes", "Billing" or "3"; null while there is none.
	answer: z.string().nullable(),
	// What was asked, such as "Prices readable".
	question: z.string().nullable(),
	confidence: resultConfidenceSchema.nullable(),
	// One plain sentence for a failed run and for one that needs review.
	reason: z.string().nullable(),
	// The node where a failed run stopped, if one is known.
	failedNodeKey: z.string().nullable(),
	startedAt: z.string().min(1),
	finishedAt: z.string().nullable(),
	// The first document of the run; null when it was deleted.
	document: z
		.object({
			id: z.string().min(1),
			objectKey: z.string().min(1),
			contentType: z.string().min(1),
			projectId: z.string().min(1),
			thumbnailUrl: z.string().min(1),
		})
		.nullable(),
	documentCount: z.number().int().min(0),
});

export type ResultLine = z.infer<typeof resultLineSchema>;

export const resultsResponseSchema = z.object({
	results: z.array(resultLineSchema),
	// All that need a person, not only those on this page.
	needsPersonCount: z.number().int().min(0),
	nextCursor: z.string().nullable(),
});

export type ResultsResponse = z.infer<typeof resultsResponseSchema>;

const RESULTS_CURSOR = /^([01])\.([0-9a-f-]{36})$/i;

// A cursor holds the part of the list that its run was in, because a run can
// change its part while a person reads the list.
export const resultsCursorSchema = z
	.string()
	.refine((value) => {
		const id = RESULTS_CURSOR.exec(value)?.[2];
		return id !== undefined && z.guid().safeParse(id).success;
	}, "cursor must be the nextCursor of an earlier answer")
	.transform((value) => {
		const [part, runId] = value.split(".") as [string, string];
		return { needsPerson: part === "1", runId };
	});

export type ResultsCursor = z.infer<typeof resultsCursorSchema>;

export function formatResultsCursor(cursor: ResultsCursor) {
	return `${cursor.needsPerson ? 1 : 0}.${cursor.runId}`;
}

export const getResultsQuerySchema = z.object({
	cursor: resultsCursorSchema.optional(),
	limit: z.number().int().min(1).max(100).optional(),
});
