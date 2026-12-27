import { TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { WorkflowCanvasStage } from "@/features/dashboard/components/workflow-canvas/canvas-stage";
import { CanvasToolbar } from "@/features/dashboard/components/workflow-canvas/canvas-toolbar";
import { RunLine } from "@/features/dashboard/components/workflow-canvas/run-line";
import type { NodeRunState } from "@/features/dashboard/components/workflow-canvas/run-on-canvas";
import { SelectedNodePanel } from "@/features/dashboard/components/workflow-canvas/selected-node-panel";
import { useWorkflowCanvasEditorState } from "@/features/dashboard/components/workflow-canvas/use-editor-state";
import { useLatestRun } from "@/features/dashboard/components/workflow-canvas/use-latest-run";
import { WorkflowSettings } from "@/features/dashboard/components/workflow-canvas/workflow-settings";
import type {
	DashboardData,
	StatusMessage,
	WorkflowDraft,
	WorkflowTemplateDraft,
} from "@/features/dashboard/types";
import { cn } from "@/lib/utils";

const NO_RUN: ReadonlyMap<string, NodeRunState> = new Map();

export function WorkflowCanvasEditor({
	organizationId,
	isOpen,
	mode,
	draftSeed,
	workflow,
	template,
	modelCatalog: savedModelCatalog,
	toolCatalog,
	canAddModels,
	saveMessage,
	creatingWorkflow,
	updatingWorkflowId,
	updatingTemplateId,
	onClose,
	onCreateWorkflow,
	onUpdateWorkflow,
	onUpdateTemplate,
}: {
	organizationId: string | null;
	isOpen: boolean;
	mode: "workflow-create" | "workflow-edit" | "template-edit";
	draftSeed: WorkflowDraft | null;
	workflow: DashboardData["workflows"][number] | null;
	template: DashboardData["workflowTemplates"][number] | null;
	modelCatalog: DashboardData["modelCatalog"];
	toolCatalog: DashboardData["toolCatalog"];
	canAddModels: boolean;
	saveMessage: StatusMessage | null;
	creatingWorkflow: boolean;
	updatingWorkflowId: string | null;
	updatingTemplateId: string | null;
	onClose: () => void;
	onCreateWorkflow: (draft: WorkflowDraft) => Promise<void>;
	onUpdateWorkflow: (workflowId: string, draft: WorkflowDraft) => Promise<void>;
	onUpdateTemplate: (
		templateId: string,
		draft: WorkflowTemplateDraft,
	) => Promise<void>;
}) {
	const activeGraph = workflow ?? template;
	// Models added here are shown at once. Loading the dashboard's data again
	// would replace the graph and lose unsaved edits.
	const [addedModels, setAddedModels] = useState<DashboardData["modelCatalog"]>(
		[],
	);
	const modelCatalog = useMemo(
		() => [
			...new Map(
				[...savedModelCatalog, ...addedModels].map((model) => [
					model.id,
					model,
				]),
			).values(),
		],
		[addedModels, savedModelCatalog],
	);
	const {
		canvasRef,
		viewport,
		name,
		description,
		entryNode,
		nodes,
		edges,
		edgeDraft,
		edgeHoverNodeKey,
		selectedNodeId,
		selectedNode,
		problem: draftProblem,
		isSaveRefused,
		templateVisibility,
		setName,
		setDescription,
		setEntryNode,
		setTemplateVisibility,
		addNode,
		removeNode,
		updateSelectedNode,
		removeEdge,
		addEdge,
		selectNode,
		revealNode,
		moveNode,
		startNodeDrag,
		startPan,
		startEdgeDrag,
		setEdgeHoverTarget,
		onCanvasWheel,
		zoomIn,
		zoomOut,
		fitView,
		handleResize,
		saveGraph,
	} = useWorkflowCanvasEditorState({
		isOpen,
		mode,
		draftSeed,
		graph: activeGraph,
		modelCatalog,
		toolCatalog,
		onCreateWorkflow,
		onUpdateWorkflow,
		onUpdateTemplate,
		onClose,
	});

	const latestRun = useLatestRun(
		organizationId,
		isOpen ? (workflow?.id ?? null) : null,
	);
	const [isRunShown, setIsRunShown] = useState(true);

	if (!isOpen) return null;

	const isSaving =
		mode === "template-edit"
			? template !== null && updatingTemplateId === template.id
			: mode === "workflow-edit"
				? workflow !== null && updatingWorkflowId === workflow.id
				: creatingWorkflow;
	const editorLabel =
		activeGraph?.name ??
		(mode === "template-edit" ? "Edit template" : "New workflow");
	const saveLabel =
		mode === "template-edit" ? "Publish new version" : "Save workflow";
	const versioningHint =
		mode === "template-edit" && template
			? `Current version is v${template.version}. Saving publishes v${template.version + 1} as the new current version and keeps older versions intact.`
			: null;

	// Only a failed save stays open to show its message.
	const saveProblem = saveMessage?.tone === "error" ? saveMessage.text : null;
	const problem = draftProblem ?? saveProblem;
	const isRefused = isSaveRefused || (!draftProblem && saveProblem !== null);

	return (
		<Dialog
			open
			onClose={onClose}
			busy={isSaving}
			// A stray click or Escape must not lose an unsaved graph.
			keepOpen
			title={editorLabel}
			titleExtra={
				mode === "template-edit" && template ? (
					<Badge>v{template.version}</Badge>
				) : null
			}
			closeLabel="Close editor"
			className="h-[calc(100dvh-24px)] max-w-none"
		>
			<div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden">
				<div className="flex min-w-0 flex-col">
					<CanvasToolbar
						scale={viewport.scale}
						onAddNode={addNode}
						onZoomIn={zoomIn}
						onZoomOut={zoomOut}
						onFit={fitView}
					/>
					<WorkflowCanvasStage
						canvasRef={canvasRef}
						nodes={nodes}
						edges={edges}
						edgeDraft={edgeDraft}
						edgeHoverNodeKey={edgeHoverNodeKey}
						viewport={viewport}
						selectedNodeId={selectedNodeId}
						runStateByNode={
							latestRun && isRunShown ? latestRun.nodeStates : NO_RUN
						}
						onResize={handleResize}
						onSelectNode={selectNode}
						onRevealNode={revealNode}
						onMoveNode={moveNode}
						onStartNodeDrag={startNodeDrag}
						onStartEdgeDrag={startEdgeDrag}
						onSetEdgeHoverTarget={setEdgeHoverTarget}
						onStartPan={startPan}
						onCanvasWheel={onCanvasWheel}
						onRemoveNode={removeNode}
					/>
					{latestRun ? (
						<RunLine
							latest={latestRun}
							isShown={isRunShown}
							onShownChange={setIsRunShown}
						/>
					) : null}
				</div>

				<div className="border-t p-4 sm:px-6 lg:overflow-y-auto lg:border-t-0 lg:border-l">
					{selectedNode ? (
						<SelectedNodePanel
							selectedNode={selectedNode}
							nodes={nodes}
							edges={edges}
							modelCatalog={modelCatalog}
							toolCatalog={toolCatalog}
							onAddModel={
								canAddModels
									? (model) =>
											setAddedModels((previous) => [...previous, model])
									: null
							}
							onChangeSelectedNode={updateSelectedNode}
							onAddEdge={addEdge}
							onRemoveEdge={removeEdge}
							onRemoveNode={removeNode}
							onClose={() => selectNode(null)}
						/>
					) : (
						<WorkflowSettings
							name={name}
							description={description}
							entryNode={entryNode}
							nodes={nodes}
							templateVisibility={templateVisibility}
							isTemplate={mode === "template-edit"}
							versioningHint={versioningHint}
							onChangeName={setName}
							onChangeDescription={setDescription}
							onChangeEntryNode={setEntryNode}
							onChangeTemplateVisibility={setTemplateVisibility}
						/>
					)}
				</div>
			</div>
			<DialogFooter>
				{problem ? (
					<p
						role={isRefused ? "alert" : "status"}
						className={cn(
							"flex w-full items-start gap-2 text-sm wrap-anywhere sm:w-auto sm:flex-1",
							!isRefused && "text-muted-foreground",
						)}
					>
						{/* What is still missing is a warning only once a save needs it. */}
						{isRefused ? (
							<TriangleAlert aria-hidden="true" className="mt-0.5" />
						) : null}
						{problem}
					</p>
				) : null}
				<Button variant="outline" onClick={onClose} disabled={isSaving}>
					Cancel
				</Button>
				<Button onClick={() => void saveGraph()} disabled={isSaving}>
					{isSaving ? "Saving..." : saveLabel}
				</Button>
			</DialogFooter>
		</Dialog>
	);
}
