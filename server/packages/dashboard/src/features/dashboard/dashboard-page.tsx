import { canAddModels } from "@arcnem-vision/shared";
import { Outlet } from "@tanstack/react-router";
import { useState } from "react";
import { AccountMenu } from "@/features/dashboard/components/account-menu";
import { DashboardAuthCard } from "@/features/dashboard/components/dashboard-auth-card";
import { DashboardCreateOrganizationCard } from "@/features/dashboard/components/dashboard-create-organization-card";
import { mainClassName } from "@/features/dashboard/components/dashboard-states";
import { PictureSearch } from "@/features/dashboard/components/picture-search";
import { TopBar } from "@/features/dashboard/components/top-bar";
import { WorkflowCanvasEditor } from "@/features/dashboard/components/workflow-canvas-editor";
import { DashboardContext } from "@/features/dashboard/dashboard-context";
import { useDashboardPageController } from "@/features/dashboard/dashboard-page-controller";
import type { DashboardData } from "@/features/dashboard/types";
import type { DocumentsResponse } from "@/features/documents/types";
import { DashboardRealtimeProvider } from "@/features/realtime/dashboard-realtime-provider";
import type { RunsResponse } from "@/features/runs/types";

/** The frame around every section: the top bar, live updates and the editor. */
export function DashboardPage({
	dashboard,
	documents,
	runs,
	showArchived,
}: {
	dashboard: DashboardData;
	documents: DocumentsResponse | null;
	runs: RunsResponse | null;
	showArchived: boolean;
}) {
	const controller = useDashboardPageController(dashboard);
	const [searchRun, setSearchRun] = useState(0);
	const role = dashboard.organizations.find(
		(organization) => organization.id === dashboard.organization?.id,
	)?.role;
	const isSignedIn = dashboard.auth.state !== "missing";

	return (
		<DashboardRealtimeProvider
			organizationId={dashboard.organization?.id ?? null}
		>
			<TopBar showSections={controller.showWorkspace}>
				{controller.showWorkspace ? (
					<PictureSearch onSearchAgain={() => setSearchRun((run) => run + 1)} />
				) : null}
				{isSignedIn ? (
					<AccountMenu
						auth={dashboard.auth}
						organizations={dashboard.organizations}
						currentOrganizationId={dashboard.organization?.id ?? null}
					/>
				) : null}
			</TopBar>

			<main className={mainClassName}>
				{isSignedIn ? null : (
					<DashboardAuthCard
						signUpEnabled={dashboard.auth.signUpEnabled}
						organizationCreationEnabled={
							dashboard.auth.organizationCreationEnabled
						}
						debugSessionBootstrapEnabled={
							dashboard.auth.debugSessionBootstrapEnabled
						}
					/>
				)}
				{controller.showCreateOrganization ? (
					<DashboardCreateOrganizationCard
						userEmail={dashboard.auth.userEmail}
						organizationCreationEnabled={
							dashboard.auth.organizationCreationEnabled
						}
					/>
				) : null}
				{controller.showWorkspace ? (
					<DashboardContext
						value={{
							dashboard,
							documents,
							runs,
							showArchived,
							searchRun,
							library: controller.library,
						}}
					>
						<Outlet />
					</DashboardContext>
				) : null}
			</main>

			<WorkflowCanvasEditor
				isOpen={controller.showWorkspace && controller.canvas.isOpen}
				mode={controller.canvas.mode}
				draftSeed={controller.canvas.draftSeed}
				workflow={controller.canvas.workflow}
				template={controller.canvas.template}
				modelCatalog={dashboard.modelCatalog}
				toolCatalog={dashboard.toolCatalog}
				canAddModels={canAddModels(role)}
				saveMessage={controller.canvas.saveMessage}
				creatingWorkflow={controller.canvas.creatingWorkflow}
				updatingWorkflowId={controller.canvas.updatingWorkflowId}
				updatingTemplateId={controller.canvas.updatingTemplateId}
				onClose={controller.canvas.onClose}
				onCreateWorkflow={controller.canvas.onCreateWorkflow}
				onUpdateWorkflow={controller.canvas.onUpdateWorkflow}
				onUpdateTemplate={controller.canvas.onUpdateTemplate}
			/>
		</DashboardRealtimeProvider>
	);
}
