export type {
	DashboardData,
	GeneratedAPIKey,
	ServiceAPIKey,
	WorkflowAPIKey,
	WorkflowDraft,
	WorkflowModelOption,
	WorkflowNodeConfig,
	WorkflowTemplateDraft,
	WorkflowTemplateVisibility,
	WorkflowToolOption,
} from "@arcnem-vision/shared";

export type StatusMessage = {
	tone: "success" | "error";
	text: string;
};
