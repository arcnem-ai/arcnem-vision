import { Button } from "@/components/ui/button";

export function WorkflowEdgeList({
	edges,
	onRemoveEdge,
}: {
	edges: Array<{ fromNode: string; toNode: string }>;
	onRemoveEdge: (edgeKey: string) => void;
}) {
	const edgeList = edges.map((edge) => ({
		key: `${edge.fromNode}->${edge.toNode}`,
		...edge,
	}));

	return (
		<div>
			<h3 className="mb-1 text-sm font-semibold">Edges</h3>
			{edgeList.length === 0 ? (
				<p className="text-sm text-muted-foreground">No edges yet.</p>
			) : (
				edgeList.map((edge) => (
					<div
						key={edge.key}
						className="flex items-center justify-between gap-2 text-sm"
					>
						<span className="min-w-0 truncate">
							{edge.fromNode} → {edge.toNode}
						</span>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onRemoveEdge(edge.key)}
						>
							Remove
						</Button>
					</div>
				))
			)}
		</div>
	);
}
