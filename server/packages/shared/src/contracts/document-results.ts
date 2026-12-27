import { z } from "zod";
import { findingSchema } from "./findings";
import { resultLineSchema } from "./results";

/** One run on a document, with all that the page of the picture says about it. */
export const documentResultSchema = resultLineSchema
	.omit({ document: true, documentCount: true, runCount: true })
	.extend({
		/** Why the answer is what it is, in the words of the model that gave it. */
		explanation: z.string().nullable(),
		/**
		 * What the answer was decided from: text that was read, areas that were found,
		 * or neither when the model looked at the whole picture.
		 */
		decidedFrom: z.array(findingSchema.shape.kind),
		steps: z.array(
			z.object({
				nodeKey: z.string().min(1),
				/** Such as "Extract ocr". */
				label: z.string(),
				startedAt: z.string().min(1),
				finishedAt: z.string().nullable(),
			}),
		),
	});

export type DocumentResult = z.infer<typeof documentResultSchema>;

export const documentResultsResponseSchema = z.object({
	/** Newest first. */
	results: z.array(documentResultSchema),
});

export type DocumentResultsResponse = z.infer<
	typeof documentResultsResponseSchema
>;

/** The documents beside one, in the order of the list: newest first. */
export const documentNeighborsSchema = z.object({
	previousId: z.string().nullable(),
	nextId: z.string().nullable(),
	/** From 1; null when the filters leave the document out. */
	position: z.number().int().min(1).nullable(),
	total: z.number().int().min(0),
});

export type DocumentNeighbors = z.infer<typeof documentNeighborsSchema>;

export const documentPublicationSchema = z.object({
	isPublished: z.boolean(),
	/** Where everybody can open the picture while it is published. */
	publicUrl: z.string().nullable(),
});

export type DocumentPublication = z.infer<typeof documentPublicationSchema>;

export const documentPublicationInputSchema = documentPublicationSchema.pick({
	isPublished: true,
});
