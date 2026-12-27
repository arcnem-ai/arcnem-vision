import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { WorkflowCanvasStage } from "@/features/dashboard/components/workflow-canvas/canvas-stage";
import { WorkflowCanvasInspector } from "@/features/dashboard/components/workflow-canvas/inspector";
import { WorkflowCanvasSidebar } from "@/features/dashboard/components/workflow-canvas/sidebar";
import { useWorkflowCanvasEditorState } from "@/features/dashboard/components/workflow-canvas/use-editor-state";
import type {
	DashboardData,
	StatusMessage,
	WorkflowDraft,
	WorkflowTemplateDraft,
} from "@/features/dashboard/types";

export function WorkflowCanvasEditor({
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
		localError,
		nodeValidationMessage,
		templateVisibility,
		setName,
		setDescription,
		setEntryNode,
		setTemplateVisibility,
		addNode,
		removeNode,
		updateSelectedNode,
		removeEdge,
		addEdgeToEnd,
		startNodeDrag,
		startPan,
		startEdgeDrag,
		setEdgeHoverTarget,
		onCanvasWheel,
		zoomIn,
		zoomOut,
		resetView,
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
			<div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto rounded-b-lg lg:overflow-hidden lg:grid-cols-[220px_1fr_320px]">
				<WorkflowCanvasSidebar
					nodesCount={nodes.length}
					edgesCount={edges.length}
					entryNode={entryNode}
					onAddNode={addNode}
				/>

				<WorkflowCanvasStage
					canvasRef={canvasRef}
					nodes={nodes}
					edges={edges}
					edgeDraft={edgeDraft}
					edgeHoverNodeKey={edgeHoverNodeKey}
					viewport={viewport}
					selectedNodeId={selectedNodeId}
					onStartNodeDrag={startNodeDrag}
					onStartEdgeDrag={startEdgeDrag}
					onSetEdgeHoverTarget={setEdgeHoverTarget}
					onStartPan={startPan}
					onCanvasWheel={onCanvasWheel}
					onZoomIn={zoomIn}
					onZoomOut={zoomOut}
					onResetView={resetView}
					onRemoveNode={removeNode}
				/>

				<WorkflowCanvasInspector
					name={name}
					description={description}
					entryNode={entryNode}
					nodes={nodes}
					edges={edges}
					templateVisibility={templateVisibility}
					showTemplateVisibility={mode === "template-edit"}
					versioningHint={versioningHint}
					saveMessage={saveMessage}
					localError={localError}
					isSaving={isSaving}
					nodeValidationMessage={nodeValidationMessage}
					selectedNode={selectedNode}
					modelCatalog={modelCatalog}
					toolCatalog={toolCatalog}
					onAddModel={
						canAddModels
							? (model) => setAddedModels((previous) => [...previous, model])
							: null
					}
					onChangeName={setName}
					onChangeDescription={setDescription}
					onChangeEntryNode={setEntryNode}
					onChangeTemplateVisibility={setTemplateVisibility}
					onChangeSelectedNode={updateSelectedNode}
					onRemoveEdge={removeEdge}
					onAddEdgeToEnd={addEdgeToEnd}
					onSave={saveGraph}
					onCancel={onClose}
					saveLabel={saveLabel}
				/>
			</div>
		</Dialog>
	);
}
