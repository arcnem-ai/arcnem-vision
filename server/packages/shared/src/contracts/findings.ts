import { z } from "zod";

const fraction = z.number().min(0).max(1);

/**
 * An area that a model found, or a text that it read, with its place in the picture.
 * It has one shape for every model. The MCP service stores it with `Finding` in
 * models/mcp/inference/findings.go.
 */
export const findingSchema = z.object({
	kind: z.enum(["area", "text"]),
	/** The name of the thing, or the kind of a text block, such as `title`. */
	label: z.string(),
	/** What was read; null for an area. */
	text: z.string().nullable(),
	/** Null when the model gives none. */
	confidence: fraction.nullable(),
	/**
	 * `[xMin, yMin, xMax, yMax]` as fractions of the upright picture, from its top left
	 * corner. Null when the place is not known.
	 */
	box: z.tuple([fraction, fraction, fraction, fraction]).nullable(),
});

export type Finding = z.infer<typeof findingSchema>;

export const documentFindingsSchema = z.object({
	source: z.enum(["segmentation", "ocr"]),
	/** The segmentation or the OCR result. */
	id: z.string().min(1),
	/** Null when no workflow made the result, or when it is older than this link. */
	runId: z.string().nullable(),
	/** Null when the result does not name its model. */
	modelLabel: z.string().nullable(),
	createdAt: z.string().min(1),
	/** Null when the places are not known; empty when nothing was found. */
	findings: z.array(findingSchema).nullable(),
});

export type DocumentFindings = z.infer<typeof documentFindingsSchema>;

export const documentFindingsResponseSchema = z.object({
	results: z.array(documentFindingsSchema),
});

export type DocumentFindingsResponse = z.infer<
	typeof documentFindingsResponseSchema
>;
