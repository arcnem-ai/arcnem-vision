import {
	addOpenRouterModelInputSchema,
	canAddModels,
} from "@arcnem-vision/shared";
import { Hono } from "hono";
import { requireDashboardOrganizationContext } from "@/lib/dashboard-auth";
import { addOpenRouterModel } from "@/lib/openrouter-models";
import { readValidatedBody } from "@/lib/request-validation";
import type { HonoServerContext } from "@/types/serverContext";
import { handleDashboardWorkflowError } from "./errors";

export const dashboardModelsRouter = new Hono<HonoServerContext>({
	strict: false,
});

dashboardModelsRouter.onError(handleDashboardWorkflowError);

dashboardModelsRouter.post("/dashboard/models/openrouter", async (c) => {
	const access = await requireDashboardOrganizationContext(c);
	if (!access.ok) return access.response;
	const { organizationId, organizations } = access.context;
	const membership = organizations.find(
		(organization) => organization.organizationId === organizationId,
	);
	if (!canAddModels(membership?.role)) {
		return c.json(
			{
				message: "Only an owner or admin of your organization can add a model.",
			},
			403,
		);
	}
	const parsed = await readValidatedBody(c, addOpenRouterModelInputSchema);
	if (!parsed.ok) return parsed.response;
	return c.json(
		await addOpenRouterModel(c.get("dbClient"), parsed.data.modelId),
	);
});
