import {
	type FailingWorkflowsResponse,
	isOwnerOrAdmin,
	type RunFailedAgainResponse,
	runFailedAgainInputSchema,
} from "@arcnem-vision/shared";
import { Hono } from "hono";
import { requireDashboardOrganizationContext } from "@/lib/dashboard-auth";
import { readId, readValidatedBody } from "@/lib/request-validation";
import {
	listFailingWorkflows,
	runFailedAgain,
} from "@/lib/run-results/failing-workflows";
import { findActiveWorkflowById } from "@/lib/workflow-run-availability";
import type { HonoServerContext } from "@/types/serverContext";

export const dashboardFailingWorkflowsRouter = new Hono<HonoServerContext>({
	strict: false,
});

// The notice of the overview: the workflows that fail every time.
dashboardFailingWorkflowsRouter.get(
	"/dashboard/failing-workflows",
	async (c) => {
		const access = await requireDashboardOrganizationContext(c);
		if (!access.ok) return access.response;
		return c.json({
			workflows: await listFailingWorkflows(
				c.get("dbClient"),
				access.context.organizationId,
			),
		} satisfies FailingWorkflowsResponse);
	},
);

dashboardFailingWorkflowsRouter.post(
	"/dashboard/failing-workflows/:id/run-again",
	async (c) => {
		const access = await requireDashboardOrganizationContext(c);
		if (!access.ok) return access.response;
		const { organizationId, organizations } = access.context;
		const role = organizations.find(
			(organization) => organization.organizationId === organizationId,
		)?.role;
		if (!isOwnerOrAdmin(role)) {
			return c.json(
				{
					message:
						"Only an owner or admin of your organization can run the failed runs again.",
				},
				403,
			);
		}
		const requested = readId(c, "workflowId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const parsed = await readValidatedBody(c, runFailedAgainInputSchema);
		if (!parsed.ok) return parsed.response;

		const db = c.get("dbClient");
		const workflow = await findActiveWorkflowById(
			db,
			organizationId,
			requested.id,
		);
		if (!workflow) return c.json({ message: "Workflow not found" }, 404);

		return c.json({
			queued: await runFailedAgain(db, c.get("inngestClient"), {
				organizationId,
				workflowId: workflow.id,
				count: parsed.data.count,
			}),
		} satisfies RunFailedAgainResponse);
	},
);
