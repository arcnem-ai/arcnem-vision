import { z } from "zod";
import { idInput } from "./ids";
import { jsonValueSchema } from "./json";
import { equalFailuresSchema, resultLineSchema } from "./results";

export const runItemSchema = z.object({
	id: z.string().min(1),
	agentGraphId: z.string().min(1),
	workflowName: z.string().min(1),
	status: z.string().min(1),
	error: z.string().nullable(),
	startedAt: z.string().min(1),
	finishedAt: z.string().nullable(),
	// The same facts as the line of the run on the overview.
	...resultLineSchema.pick({
		state: true,
		review: true,
		answer: true,
		question: true,
		reason: true,
		advice: true,
		document: true,
		documentCount: true,
	}).shape,
});

export type RunItem = z.infer<typeof runItemSchema>;

export const runStepSchema = z.object({
	id: z.string().min(1),
	nodeKey: z.string().min(1),
	stepOrder: z.number().int(),
	stateDelta: jsonValueSchema,
	startedAt: z.string().min(1),
	finishedAt: z.string().nullable(),
});

export type RunStep = z.infer<typeof runStepSchema>;

export const runsResponseSchema = z.object({
	runs: z.array(runItemSchema),
	nextCursor: z.string().nullable(),
});

export type RunsResponse = z.infer<typeof runsResponseSchema>;

export const runStepsResponseSchema = z.object({
	steps: z.array(runStepSchema),
	initialState: jsonValueSchema.nullable(),
	finalState: jsonValueSchema.nullable(),
	error: z.string().nullable(),
});

export type RunStepsResponse = z.infer<typeof runStepsResponseSchema>;

export const getRunsQuerySchema = z.object({
	organizationId: z.string().optional(),
	cursor: idInput("cursor").optional(),
	limit: z.number().int().min(1).max(100).optional(),
	workflowId: idInput("workflowId").optional(),
	failures: equalFailuresSchema.optional(),
	// Only the runs that a failing workflow's notice counts.
	failingWorkflowId: idInput("failingWorkflow").optional(),
});

export type GetRunsQuery = z.infer<typeof getRunsQuerySchema>;
