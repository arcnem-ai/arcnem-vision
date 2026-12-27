import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

const nodeTypes = ["worker", "supervisor", "tool", "condition", "decision"];

export function WorkflowCanvasSidebar({
	nodesCount,
	edgesCount,
	entryNode,
	onAddNode,
}: {
	nodesCount: number;
	edgesCount: number;
	entryNode: string;
	onAddNode: (nodeType: string) => void;
}) {
	return (
		<div className="border-b p-4 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:pl-6">
			<h3 className="text-sm font-semibold">Add a node</h3>
			<div className="mt-3 grid gap-2">
				{nodeTypes.map((nodeType) => (
					<Button
						key={nodeType}
						variant="outline"
						className="justify-start capitalize"
						onClick={() => onAddNode(nodeType)}
					>
						<Plus />
						{nodeType}
					</Button>
				))}
			</div>
			<dl className="mt-6 space-y-1.5 border-t pt-4 text-sm tabular-nums">
				{[
					["Nodes", nodesCount],
					["Edges", edgesCount],
					["Entry", entryNode || "None"],
				].map(([name, value]) => (
					<div key={name} className="flex justify-between gap-3">
						<dt className="text-muted-foreground">{name}</dt>
						<dd className="min-w-0 truncate">{value}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}
