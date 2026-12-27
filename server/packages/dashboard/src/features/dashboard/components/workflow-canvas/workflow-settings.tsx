import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import type { WorkflowTemplateVisibility } from "@/features/dashboard/types";
import type { EditorNode } from "./shared";

/** The inspector while no node is selected. */
export function WorkflowSettings({
	name,
	description,
	entryNode,
	nodes,
	templateVisibility,
	isTemplate,
	versioningHint,
	onChangeName,
	onChangeDescription,
	onChangeEntryNode,
	onChangeTemplateVisibility,
}: {
	name: string;
	description: string;
	entryNode: string;
	nodes: EditorNode[];
	templateVisibility: WorkflowTemplateVisibility;
	isTemplate: boolean;
	versioningHint: string | null;
	onChangeName: (value: string) => void;
	onChangeDescription: (value: string) => void;
	onChangeEntryNode: (value: string) => void;
	onChangeTemplateVisibility: (value: WorkflowTemplateVisibility) => void;
}) {
	return (
		<div className="space-y-4">
			<h3 className="flex min-h-8 items-center font-semibold">
				{isTemplate ? "Template" : "Workflow"}
			</h3>
			<div>
				<Label htmlFor="canvas-workflow-name">Name</Label>
				<Input
					id="canvas-workflow-name"
					value={name}
					onChange={(event) => onChangeName(event.target.value)}
					placeholder={isTemplate ? "OCR review template" : "Dock photo check"}
				/>
			</div>
			<div>
				<Label htmlFor="canvas-workflow-description">Description</Label>
				<Textarea
					id="canvas-workflow-description"
					value={description}
					onChange={(event) => onChangeDescription(event.target.value)}
					rows={4}
				/>
			</div>
			<div>
				<Label htmlFor="canvas-workflow-entry">Starts at</Label>
				<Select value={entryNode} onValueChange={onChangeEntryNode}>
					<SelectTrigger id="canvas-workflow-entry">
						<SelectValue placeholder="Choose a node" />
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
			{isTemplate ? (
				<div>
					<Label htmlFor="canvas-template-visibility">Visibility</Label>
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
				</div>
			) : null}
			<p className="border-t pt-4 text-sm text-muted-foreground">
				{versioningHint ?? "Select a node to change what it does."}
			</p>
		</div>
	);
}
