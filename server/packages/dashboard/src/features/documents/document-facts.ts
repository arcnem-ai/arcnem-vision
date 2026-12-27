import type { DashboardData } from "@/features/dashboard/types";
import type { DocumentItem } from "@/features/documents/types";

export type SourceAPIKey =
	| DashboardData["workflowApiKeys"][number]
	| DashboardData["serviceApiKeys"][number];

export function isWorkflowAPIKey(
	apiKey: SourceAPIKey | null | undefined,
): apiKey is DashboardData["workflowApiKeys"][number] {
	return apiKey?.kind === "workflow";
}

export function getDocumentSourceLabel(
	apiKey: SourceAPIKey | null | undefined,
) {
	if (!apiKey) return "Dashboard upload";
	if (apiKey.name?.trim()) return apiKey.name;
	return apiKey.kind === "workflow" ? "Workflow key" : "Service key";
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatFileType(contentType: string) {
	return contentType.split("/").pop()?.toUpperCase() ?? "FILE";
}

export function formatShortDate(value: string): string {
	return new Date(value).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

/** An upload gets a random name in the storage, which would say nothing. */
export function getPictureName({
	objectKey,
}: Pick<DocumentItem, "objectKey">): string {
	const file = objectKey.split("/").pop() ?? objectKey;
	const random = /^([0-9a-f]{8})-[0-9a-f-]{27}\./i.exec(file);
	return random ? `Picture ${random[1]}` : file;
}
