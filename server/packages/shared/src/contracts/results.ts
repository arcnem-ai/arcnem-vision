import { z } from "zod";
import { idInput } from "./ids";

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

// The first document of a run.
const resultDocumentSchema = z.object({
	id: z.string().min(1),
	// The file name, or the start of the description when the upload kept none.
	name: z.string().min(1).nullable(),
	description: z.string().nullable(),
	thumbnailUrl: z.string().min(1),
});

export const resultLineSchema = z.object({
	// The latest run of the line.
	runId: z.string().min(1),
	// More than one only for equal failures: same workflow, same reason.
	runCount: z.number().int().min(1),
	workflowId: z.string().min(1),
	workflowName: z.string().min(1),
	state: resultStateSchema,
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
	// Null when it was deleted, or when the run had none.
	document: resultDocumentSchema.nullable(),
	documentCount: z.number().int().min(0),
});

export type ResultLine = z.infer<typeof resultLineSchema>;

// What a picture shows of the latest run that read it.
export type LatestResult = Pick<ResultLine, "state" | "answer" | "question">;

export const resultsResponseSchema = z.object({
	results: z.array(resultLineSchema),
	// All lines of the list, not only those on this page.
	count: z.number().int().min(0),
	nextCursor: z.string().nullable(),
});

export type ResultsResponse = z.infer<typeof resultsResponseSchema>;

// needs_person: what failed or needs review, with equal failures as one line.
// read: the pictures that were read or are being read.
export const resultListSchema = z.enum(["needs_person", "read"], {
	error: "list must be needs_person or read",
});

export type ResultList = z.infer<typeof resultListSchema>;

// The place of a line in its list. It holds the time itself, so a page goes on
// from there also when the run of the last line has changed or is gone.
export const resultsCursorSchema = z
	.string()
	.transform((value) => {
		const [startedAt = "", runId = "", ...rest] = value.split("_");
		return { startedAt, runId, rest: rest.length };
	})
	.refine(
		({ startedAt, runId, rest }) =>
			rest === 0 &&
			z.iso.datetime().safeParse(startedAt).success &&
			z.guid().safeParse(runId).success,
		"cursor must be the nextCursor of an earlier answer",
	)
	.transform(({ startedAt, runId }) => ({ startedAt, runId }));

export type ResultsCursor = z.infer<typeof resultsCursorSchema>;

export function formatResultsCursor(cursor: ResultsCursor) {
	return `${cursor.startedAt}_${cursor.runId}`;
}

export const getResultsQuerySchema = z.object({
	list: resultListSchema,
	// Only for `read`: runs that started at this time or later.
	since: z.iso
		.datetime({
			error: "since must be a UTC time such as 2026-12-24T00:00:00Z",
		})
		.optional(),
	cursor: resultsCursorSchema.optional(),
	limit: z.number().int().min(1).max(100).optional(),
});

export type GetResultsQuery = z.infer<typeof getResultsQuerySchema>;

// The runs behind one line of equal failures.
export const equalFailuresSchema = z.object({
	workflowId: idInput("workflowId"),
	reason: z.string().min(1),
});

export type EqualFailures = z.infer<typeof equalFailuresSchema>;
