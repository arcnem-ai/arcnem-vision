import {
	documentFindingsResponseSchema,
	documentNeighborsSchema,
	documentPublicationSchema,
	documentResultsResponseSchema,
} from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import type {
	DocumentOCRResultsResponse,
	DocumentSegmentationsResponse,
	DocumentsResponse,
	PictureItem,
} from "@/features/documents/types";
import { fetchDashboardAPI, fetchOfOrganization } from "@/lib/api-server";

type ListFilters = {
	projectId?: string;
	apiKeyId?: string;
	dashboardUploadsOnly?: boolean;
};

function filterParams(filters: ListFilters) {
	const params = new URLSearchParams();
	if (filters.projectId?.trim())
		params.set("projectId", filters.projectId.trim());
	if (filters.apiKeyId?.trim()) params.set("apiKeyId", filters.apiKeyId.trim());
	if (filters.dashboardUploadsOnly) params.set("dashboardUploadsOnly", "true");
	return params;
}

/** Null when the session has another organization than the page. */
export const getDocuments = createServerFn({ method: "GET" })
	.validator(
		(
			input: ListFilters & {
				organizationId: string;
				cursor?: string;
				limit?: number;
				query?: string;
			},
		) => input,
	)
	.handler(async ({ data }): Promise<DocumentsResponse | null> => {
		const params = filterParams(data);
		if (data.limit) params.set("limit", String(data.limit));
		if (data.cursor) params.set("cursor", data.cursor);
		if (data.query?.trim()) params.set("query", data.query.trim());

		return fetchOfOrganization<DocumentsResponse>(
			data.organizationId,
			"/dashboard/documents",
			params,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch documents.",
			},
		);
	});

export const getDocumentSegmentations = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }): Promise<DocumentSegmentationsResponse> => {
		return fetchDashboardAPI<DocumentSegmentationsResponse>(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/segmentations`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch segmented results.",
			},
		);
	});

export const getDocumentOCRResults = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }): Promise<DocumentOCRResultsResponse> => {
		return fetchDashboardAPI<DocumentOCRResultsResponse>(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/ocr`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch OCR results.",
			},
		);
	});

export const getDocument = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }): Promise<PictureItem> => {
		return fetchDashboardAPI<PictureItem>(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch document.",
			},
		);
	});

export const getDocumentResults = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/results`,
			{ method: "GET", fallbackErrorMessage: "Failed to fetch results." },
			documentResultsResponseSchema,
		),
	);

export const getDocumentFindings = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/findings`,
			{ method: "GET", fallbackErrorMessage: "Failed to fetch findings." },
			documentFindingsResponseSchema,
		),
	);

export const getDocumentPublication = createServerFn({ method: "GET" })
	.validator((input: { documentId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/publication`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch the publication.",
			},
			documentPublicationSchema,
		),
	);

export const getDocumentNeighbors = createServerFn({ method: "GET" })
	.validator((input: ListFilters & { documentId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			`/dashboard/documents/${encodeURIComponent(data.documentId)}/neighbors?${filterParams(data)}`,
			{
				method: "GET",
				fallbackErrorMessage: "Failed to fetch the next pictures.",
			},
			documentNeighborsSchema,
		),
	);
