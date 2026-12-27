import { documentPublicationSchema } from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import type {
	DocumentUploadAckResponse,
	DocumentUploadTarget,
	DocumentWorkflowRunResponse,
} from "@/features/documents/types";
import { fetchDashboardAPI } from "@/lib/api-server";

export const createDocumentUpload = createServerFn({ method: "POST" })
	.validator(
		(input: {
			projectId: string;
			contentType: string;
			size: number;
			fileName: string;
		}) => input,
	)
	.handler(async ({ data }): Promise<DocumentUploadTarget> => {
		return fetchDashboardAPI<DocumentUploadTarget>(
			"/dashboard/documents/uploads/presign",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to create document upload target.",
			},
		);
	});

export const acknowledgeDocumentUpload = createServerFn({ method: "POST" })
	.validator((input: { objectKey: string }) => input)
	.handler(async ({ data }): Promise<DocumentUploadAckResponse> => {
		return fetchDashboardAPI<DocumentUploadAckResponse>(
			"/dashboard/documents/uploads/ack",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to acknowledge document upload.",
			},
		);
	});

export const runDocumentWorkflow = createServerFn({ method: "POST" })
	.validator((input: { documentId: string; workflowId: string }) => input)
	.handler(async ({ data }): Promise<DocumentWorkflowRunResponse> => {
		return fetchDashboardAPI<DocumentWorkflowRunResponse>(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/run`,
			{
				method: "POST",
				body: { workflowId: data.workflowId },
				fallbackErrorMessage: "Failed to queue document workflow run.",
			},
		);
	});

export const publishDocument = createServerFn({ method: "POST" })
	.validator((input: { documentId: string; isPublished: boolean }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/publication`,
			{
				method: "PUT",
				body: { isPublished: data.isPublished },
				fallbackErrorMessage: "Failed to change who can see the picture.",
			},
			documentPublicationSchema,
		),
	);
