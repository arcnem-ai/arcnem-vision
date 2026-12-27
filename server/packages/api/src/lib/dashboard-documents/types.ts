export type DocumentRow = {
	id: string;
	objectKey: string;
	fileName: string | null;
	contentType: string;
	sizeBytes: number | string;
	createdAt: Date | string;
	description: string | null;
	projectId: string;
	apiKeyId: string | null;
};

export type DocumentSegmentationRow = DocumentRow & {
	segmentationId: string;
	segmentationCreatedAt: Date | string;
	modelLabel: string;
	prompt: string | null;
};

export type DocumentOCRRow = {
	ocrResultId: string;
	ocrCreatedAt: Date | string;
	modelLabel: string;
	text: string;
	avgConfidence: number | string | null;
	result: unknown;
};

export type DashboardDocumentItem = {
	id: string;
	objectKey: string;
	// The file name, or the start of the description when the upload kept none.
	name: string | null;
	contentType: string;
	sizeBytes: number;
	createdAt: string;
	description: string | null;
	projectId: string;
	apiKeyId: string | null;
	thumbnailUrl: string;
};

export type DashboardSegmentedResultItem = {
	segmentationId: string;
	segmentationCreatedAt: string;
	modelLabel: string;
	prompt: string | null;
	document: DashboardDocumentItem;
};

export type DashboardOCRResultItem = {
	ocrResultId: string;
	ocrCreatedAt: string;
	modelLabel: string;
	text: string;
	avgConfidence: number | null;
	result: unknown;
};

export type DashboardDocumentSearchMatch = {
	documentId: string;
	objectKey: string;
	fileName: string | null;
	contentType: string;
	sizeBytes: number;
	createdAt: string;
	projectId: string;
	apiKeyId: string | null;
	snippet: string;
};

export type DashboardDocumentSearchFilters = {
	projectId?: string;
	apiKeyId?: string;
	dashboardUploadsOnly?: boolean;
};

export type DashboardDocumentFilters = DashboardDocumentSearchFilters & {
	organizationId: string;
};

export type DashboardDocumentPageFilters = DashboardDocumentFilters & {
	cursor?: string;
	limit: number;
};

export type DashboardDocumentPage = {
	rows: DocumentRow[];
	nextCursor: string | null;
};

export type DashboardOrganizationResolution =
	| {
			organizationId: string;
	  }
	| {
			status: 400 | 401;
			message: string;
	  };

export type DashboardDocumentOrganization = {
	id: string;
	organizationId: string;
	visibility: string;
};

export type DashboardProjectUploadTarget = {
	organizationId: string;
	organizationSlug: string;
	projectId: string;
	projectSlug: string;
};

export type DashboardIssuedUpload = {
	id: string;
	bucket: string;
	objectKey: string;
	organizationId: string;
	projectId: string;
	apiKeyId: string | null;
	fileName: string | null;
	visibility: string;
};

export type DashboardDocumentRefusal = {
	status: 403 | 404;
	message: string;
};

export type DashboardDocumentAccessResolution =
	| {
			document: DashboardDocumentOrganization;
	  }
	| DashboardDocumentRefusal;
