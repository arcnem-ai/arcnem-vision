export const DOCUMENT_PROCESS_UPLOAD_EVENT = "document/process.upload";

export type DocumentProcessUploadEventData = {
	document_id: string;
	organization_id: string;
	agent_graph_id?: string;
};

// Builds the data of a document/process.upload event. The agents use
// organization_id to share one concurrency budget per organization.
export function buildDocumentProcessUploadEventData(input: {
	documentId: string;
	organizationId: string;
	agentGraphId?: string | null;
}): DocumentProcessUploadEventData {
	return {
		document_id: input.documentId,
		organization_id: input.organizationId,
		...(input.agentGraphId ? { agent_graph_id: input.agentGraphId } : {}),
	};
}
