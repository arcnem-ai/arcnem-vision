import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import type {
	StatusMessage,
	WorkflowModelOption,
	WorkflowTemplateVisibility,
	WorkflowToolOption,
} from "@/features/dashboard/types";
import { WorkflowEdgeList } from "./edge-list";
import { SelectedNodePanel } from "./selected-node-panel";
import type { EditorNode } from "./shared";

export function WorkflowCanvasInspector({
	name,
	description,
	entryNode,
	nodes,
	edges,
	templateVisibility,
	showTemplateVisibility,
	versioningHint,
	saveMessage,
	localError,
	isSaving,
	nodeValidationMessage,
	selectedNode,
	modelCatalog,
	toolCatalog,
	onChangeName,
	onChangeDescription,
	onChangeEntryNode,
	onChangeTemplateVisibility,
	onAddModel,
	onChangeSelectedNode,
	onRemoveEdge,
	onAddEdgeToEnd,
	onSave,
	onCancel,
	saveLabel,
}: {
	name: string;
	description: string;
	entryNode: string;
	nodes: EditorNode[];
	edges: Array<{ fromNode: string; toNode: string }>;
	templateVisibility: WorkflowTemplateVisibility;
	showTemplateVisibility: boolean;
	versioningHint: string | null;
	saveMessage: StatusMessage | null;
	localError: string | null;
	isSaving: boolean;
	nodeValidationMessage: string | null;
	selectedNode: EditorNode | null;
	modelCatalog: WorkflowModelOption[];
	toolCatalog: WorkflowToolOption[];
	onChangeName: (value: string) => void;
	onChangeDescription: (value: string) => void;
	onChangeEntryNode: (value: string) => void;
	onChangeTemplateVisibility: (value: WorkflowTemplateVisibility) => void;
	/** Null when the person may not add a model. */
	onAddModel: ((model: WorkflowModelOption) => void) | null;
	onChangeSelectedNode: (changes: Partial<EditorNode>) => void;
	onRemoveEdge: (edgeKey: string) => void;
	onAddEdgeToEnd: (fromNode: string) => void;
	onSave: () => void;
	onCancel: () => void;
	saveLabel: string;
}) {
	return (
		<div className="border-t p-4 lg:overflow-y-auto lg:border-t-0 lg:border-l">
			<div className="space-y-4">
				{localError ? <Notice tone="error">{localError}</Notice> : null}
				{saveMessage ? (
					<Notice tone={saveMessage.tone}>{saveMessage.text}</Notice>
				) : null}

				<div>
					<Label htmlFor="canvas-workflow-name">
						{showTemplateVisibility ? "Template name" : "Workflow name"}
					</Label>
					<Input
						id="canvas-workflow-name"
						value={name}
						onChange={(event) => onChangeName(event.target.value)}
						placeholder={
							showTemplateVisibility ? "Template name" : "Workflow name"
						}
					/>
				</div>

				<div>
					<Label htmlFor="canvas-workflow-description">Description</Label>
					<Textarea
						id="canvas-workflow-description"
						value={description}
						onChange={(event) => onChangeDescription(event.target.value)}
						rows={3}
					/>
				</div>

				<div>
					<Label htmlFor="canvas-workflow-entry">Entry node</Label>
					<Select value={entryNode} onValueChange={onChangeEntryNode}>
						<SelectTrigger id="canvas-workflow-entry">
							<SelectValue placeholder="Select entry node" />
						</SelectTrigger>
						<SelectContent>
							{nodes.map((node) => (
								<SelectItem key={node.localId} value={node.nodeKey}>
									{node.nodeKey}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				{showTemplateVisibility ? (
					<div className="space-y-2">
						<Label htmlFor="canvas-template-visibility">
							Template visibility
						</Label>
						<Select
							value={templateVisibility}
							onValueChange={(value) =>
								onChangeTemplateVisibility(value as WorkflowTemplateVisibility)
							}
						>
							<SelectTrigger id="canvas-template-visibility">
								<SelectValue placeholder="Select visibility" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="organization">
									Internal to your organization
								</SelectItem>
								<SelectItem value="public">Shared with everyone</SelectItem>
							</SelectContent>
						</Select>
						{versioningHint ? (
							<p className="text-sm text-muted-foreground">{versioningHint}</p>
						) : null}
					</div>
				) : null}

				<hr />

				{selectedNode ? (
					<SelectedNodePanel
						selectedNode={selectedNode}
						nodes={nodes}
						modelCatalog={modelCatalog}
						toolCatalog={toolCatalog}
						onAddModel={onAddModel}
						onChangeSelectedNode={onChangeSelectedNode}
						onAddEdgeToEnd={onAddEdgeToEnd}
					/>
				) : (
					<p className="text-sm text-muted-foreground">
						Select a node on the canvas to edit its properties.
					</p>
				)}

				<hr />

				<WorkflowEdgeList edges={edges} onRemoveEdge={onRemoveEdge} />

				<div className="mt-4 flex gap-2">
					<Button type="button" onClick={onSave} disabled={isSaving}>
						{isSaving ? "Saving..." : saveLabel}
					</Button>
					<Button type="button" variant="outline" onClick={onCancel}>
						Cancel
					</Button>
				</div>
				{nodeValidationMessage ? (
					<p className="text-sm text-muted-foreground">
						{nodeValidationMessage}
					</p>
				) : null}
			</div>
		</div>
	);
}
