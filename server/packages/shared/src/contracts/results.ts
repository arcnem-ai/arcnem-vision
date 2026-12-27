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

export const runVerdictSchema = z.enum(["right", "wrong"], {
	error: "verdict must be right or wrong",
});

export type RunVerdict = z.infer<typeof runVerdictSchema>;

// What a person said about the answer of a run that finished.
export const runReviewSchema = z.object({
	verdict: runVerdictSchema,
	// Only for wrong: what is wrong, and what the answer should have been.
	note: z.string().nullable(),
	correctAnswer: z.string().nullable(),
	// The name of the person, or null when the account is gone.
	by: z.string().nullable(),
	at: z.string().min(1),
});

export type RunReview = z.infer<typeof runReviewSchema>;

export const runReviewResponseSchema = z.object({
	review: runReviewSchema.nullable(),
});

export type RunReviewResponse = z.infer<typeof runReviewResponseSchema>;

export const MAX_REVIEW_NOTE = 500;
export const MAX_CORRECT_ANSWER = 200;

const optionalText = (name: string, max: number) =>
	z
		.string({ error: `${name} must be a text` })
		.trim()
		.max(max, `${name} must be ${max} characters or fewer`)
		.nullish()
		.transform((text) => text || null);

export const reviewRunInputSchema = z.discriminatedUnion(
	"verdict",
	[
		z.object({ verdict: z.literal("right") }),
		z.object({
			verdict: z.literal("wrong"),
			note: optionalText("note", MAX_REVIEW_NOTE),
			correctAnswer: optionalText("correctAnswer", MAX_CORRECT_ANSWER),
		}),
	],
	{ error: "verdict must be right or wrong" },
);

export type ReviewRunInput = z.input<typeof reviewRunInputSchema>;

// How often people agreed with one step of one version of a workflow, with one
// model. A review that was taken back does not count.
export const workflowAgreementSchema = z.object({
	workflowId: z.string().min(1),
	// The hash of the workflow as it ran, and when it first ran. Null for runs
	// from before the hash was stored.
	version: z.string().nullable(),
	versionSince: z.string().min(1),
	// Null in reviews from before the step was stored, and without an answer.
	step: z.string().nullable(),
	model: z.string().nullable(),
	right: z.number().int().min(0),
	wrong: z.number().int().min(0),
});

export type WorkflowAgreement = z.infer<typeof workflowAgreementSchema>;

export const workflowAgreementsResponseSchema = z.object({
	// The latest version of each workflow first.
	agreements: z.array(workflowAgreementSchema),
});

export type WorkflowAgreementsResponse = z.infer<
	typeof workflowAgreementsResponseSchema
>;

export const resultLineSchema = z.object({
	// The latest run of the line.
	runId: z.string().min(1),
	// More than one only for equal failures: same workflow, same reason.
	runCount: z.number().int().min(1),
	workflowId: z.string().min(1),
	workflowName: z.string().min(1),
	state: resultStateSchema,
	// Only for a run that is done or needs review. It does not change the state.
	review: runReviewSchema.nullable(),
	// Such as "Yes", "Billing" or "3"; null while there is none.
	answer: z.string().nullable(),
	// What was asked, such as "Prices readable".
	question: z.string().nullable(),
	confidence: resultConfidenceSchema.nullable(),
	// One plain sentence for a failed run and for one that needs review.
	reason: z.string().nullable(),
	// What to do about a provider that did not do its work.
	advice: z.string().nullable(),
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
export type LatestResult = Pick<
	ResultLine,
	"state" | "review" | "answer" | "question"
>;

export const resultsResponseSchema = z.object({
	results: z.array(resultLineSchema),
	// All lines of the list, not only those on this page.
	count: z.number().int().min(0),
	nextCursor: z.string().nullable(),
});

export type ResultsResponse = z.infer<typeof resultsResponseSchema>;

// needs_person: what failed or needs review, with equal failures as one line.
// read: the pictures that were read or are being read, also those whose review
// a person finished.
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

// A workflow whose latest runs all failed, or whose provider refuses the key. Or
// one that works again and still has failed runs that can run again.
export const failingWorkflowSchema = z.object({
	workflowId: z.string().min(1),
	workflowName: z.string().min(1),
	// Whether its latest runs all failed. A run that works ends that.
	isFailing: z.boolean(),
	// How many runs failed since the last one that worked, or, when it works
	// again, how many failed runs are left.
	runCount: z.number().int().min(1),
	// The latest of them. Another one says that something happened since.
	latestRunId: z.string().min(1),
	// When the first of them started.
	since: z.string().min(1),
	// Of the latest one, without the step where it stopped.
	reason: z.string().min(1),
	advice: z.string().nullable(),
	// How many pictures can be read again: every one whose latest run failed.
	canRunAgainCount: z.number().int().min(0),
	// Whether one run must first show that a new key or new credit works.
	tryOneFirst: z.boolean(),
});

export type FailingWorkflow = z.infer<typeof failingWorkflowSchema>;

export const failingWorkflowsResponseSchema = z.object({
	workflows: z.array(failingWorkflowSchema),
});

export type FailingWorkflowsResponse = z.infer<
	typeof failingWorkflowsResponseSchema
>;

export const MAX_RUNS_AGAIN = 500;

// The newest failed runs of a failing workflow, to run again.
export const runFailedAgainInputSchema = z.object({
	count: z
		.number({ error: "count must be a number" })
		.int("count must be a whole number")
		.min(1, "count must be 1 or more")
		.max(MAX_RUNS_AGAIN, `count must be ${MAX_RUNS_AGAIN} or less`),
});

export const runFailedAgainResponseSchema = z.object({
	// How many runs were asked for.
	queued: z.number().int().min(0),
});

export type RunFailedAgainResponse = z.infer<
	typeof runFailedAgainResponseSchema
>;

// The runs behind one line of equal failures.
export const equalFailuresSchema = z.object({
	workflowId: idInput("workflowId"),
	reason: z.string().min(1),
});

export type EqualFailures = z.infer<typeof equalFailuresSchema>;

export const getOverviewQuerySchema = z.object({
	// The start of the day of the person, who can be in any time zone.
	startOfToday: z.iso.datetime({
		error: "startOfToday must be a UTC time such as 2026-12-24T00:00:00Z",
	}),
	needsLimit: z.number().int().min(1).max(100).optional(),
});

// Everything that the overview shows, in one answer.
export const overviewSchema = z.object({
	// The workflows that fail every time.
	failing: z.array(failingWorkflowSchema),
	needsPerson: resultsResponseSchema,
	read: resultsResponseSchema,
	// False when nothing was read today: `read` then has the latest before it.
	isReadToday: z.boolean(),
	hasPictures: z.boolean(),
});

export type Overview = z.infer<typeof overviewSchema>;
