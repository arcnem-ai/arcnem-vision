import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NodeTypeIcon } from "../node-type";
import { nodeTypes } from "./shared";

export function CanvasToolbar({
	scale,
	onAddNode,
	onZoomIn,
	onZoomOut,
	onFit,
}: {
	scale: number;
	onAddNode: (nodeType: string) => void;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onFit: () => void;
}) {
	return (
		<div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 sm:px-6">
			<span className="mr-1 flex-1 text-sm font-semibold sm:flex-none">
				Add a node
			</span>
			<div className="order-last flex w-full flex-wrap gap-2 sm:order-none sm:w-auto">
				{nodeTypes.map(({ type, label }) => (
					<Button key={type} variant="outline" onClick={() => onAddNode(type)}>
						<NodeTypeIcon nodeType={type} className="text-muted-foreground" />
						{label}
					</Button>
				))}
			</div>
			<div className="flex items-center sm:ml-auto">
				<Button
					variant="ghost"
					size="icon"
					aria-label="Zoom out"
					onClick={onZoomOut}
				>
					<Minus />
				</Button>
				<Button
					variant="ghost"
					aria-label={`Show the whole workflow, now at ${Math.round(scale * 100)}%`}
					title="Show the whole workflow"
					className="min-w-14 tabular-nums"
					onClick={onFit}
				>
					{Math.round(scale * 100)}%
				</Button>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Zoom in"
					onClick={onZoomIn}
				>
					<Plus />
				</Button>
			</div>
		</div>
	);
}
