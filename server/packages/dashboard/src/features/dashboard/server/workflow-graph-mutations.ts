import {
	addOpenRouterModelResponseSchema,
	archiveStateResponseSchema,
	createWorkflowFromTemplateInputSchema,
	createWorkflowInputSchema,
	createWorkflowTemplateFromWorkflowInputSchema,
	generatedWorkflowDraftResponseSchema,
	generateWorkflowDraftInputSchema,
	idResponseSchema,
	setWorkflowArchivedInputSchema,
	setWorkflowTemplateArchivedInputSchema,
	updateWorkflowInputSchema,
	updateWorkflowTemplateInputSchema,
	workflowFromTemplateResponseSchema,
	workflowTemplateCreatedResponseSchema,
	workflowTemplateUpdatedResponseSchema,
} from "@arcnem-vision/shared";
import { createServerFn } from "@tanstack/react-start";
import { fetchDashboardAPI } from "@/lib/api-server";

export const createWorkflow = createServerFn({ method: "POST" })
	.validator((input: unknown) => createWorkflowInputSchema.parse(input))
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflows",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to create workflow.",
			},
			idResponseSchema,
		),
	);

export const generateWorkflowDraft = createServerFn({ method: "POST" })
	.validator((input: unknown) => generateWorkflowDraftInputSchema.parse(input))
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflows/generate-draft",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to generate workflow draft.",
			},
			generatedWorkflowDraftResponseSchema,
		),
	);

export const addOpenRouterModel = createServerFn({ method: "POST" })
	// The API checks the ID, so the editor can show the sentence that it returns.
	// A schema error thrown here would reach the editor as JSON.
	.validator((input: { modelId: string }) => input)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/models/openrouter",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to add the model.",
			},
			addOpenRouterModelResponseSchema,
		),
	);

export const updateWorkflow = createServerFn({ method: "POST" })
	.validator((input: unknown) => updateWorkflowInputSchema.parse(input))
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflows/update",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to update workflow.",
			},
			idResponseSchema,
		),
	);

export const setWorkflowArchived = createServerFn({ method: "POST" })
	.validator((input: unknown) => setWorkflowArchivedInputSchema.parse(input))
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflows/archive",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to update workflow archive state.",
			},
			archiveStateResponseSchema,
		),
	);

export const createWorkflowFromTemplate = createServerFn({ method: "POST" })
	.validator((input: unknown) =>
		createWorkflowFromTemplateInputSchema.parse(input),
	)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflows/from-template",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to create workflow from template.",
			},
			workflowFromTemplateResponseSchema,
		),
	);

export const createWorkflowTemplateFromWorkflow = createServerFn({
	method: "POST",
})
	.validator((input: unknown) =>
		createWorkflowTemplateFromWorkflowInputSchema.parse(input),
	)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflow-templates/from-workflow",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to create workflow template.",
			},
			workflowTemplateCreatedResponseSchema,
		),
	);

export const updateWorkflowTemplate = createServerFn({ method: "POST" })
	.validator((input: unknown) => updateWorkflowTemplateInputSchema.parse(input))
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflow-templates/update",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to update workflow template.",
			},
			workflowTemplateUpdatedResponseSchema,
		),
	);

export const setWorkflowTemplateArchived = createServerFn({ method: "POST" })
	.validator((input: unknown) =>
		setWorkflowTemplateArchivedInputSchema.parse(input),
	)
	.handler(async ({ data }) =>
		fetchDashboardAPI(
			"/dashboard/workflow-templates/archive",
			{
				method: "POST",
				body: data,
				fallbackErrorMessage: "Failed to update template archive state.",
			},
			archiveStateResponseSchema,
		),
	);
