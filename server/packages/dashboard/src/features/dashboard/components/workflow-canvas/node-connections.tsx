import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { END_NODE_KEY } from "./canvas-geometry";
import type { EditorNode } from "./shared";

const nameOf = (nodeKey: string) =>
	nodeKey === END_NODE_KEY ? "End" : nodeKey;

/** The edges of a node: what the lines on the canvas show, for the keyboard. */
export function NodeConnections({
	node,
	nodes,
	edges,
	onAddEdge,
	onRemoveEdge,
}: {
	node: EditorNode;
	nodes: EditorNode[];
	edges: Array<{ fromNode: string; toNode: string }>;
	onAddEdge: (fromNode: string, toNode: string) => void;
	onRemoveEdge: (edgeKey: string) => void;
}) {
	const next = edges
		.filter((edge) => edge.fromNode === node.nodeKey)
		.map((edge) => edge.toNode);
	const targets = [...nodes.map(({ nodeKey }) => nodeKey), END_NODE_KEY].filter(
		(nodeKey) => nodeKey !== node.nodeKey && !next.includes(nodeKey),
	);
	return (
		<div>
			<Label htmlFor="canvas-node-next">Goes to</Label>
			{next.length > 0 ? (
				<ul className="mb-2 border-t">
					{next.map((nodeKey) => (
						<li
							key={nodeKey}
							className="flex items-center gap-2 border-b py-0.5 text-sm"
						>
							<span className="min-w-0 flex-1 truncate">{nameOf(nodeKey)}</span>
							<Button
								variant="ghost"
								size="sm"
								aria-label={`Remove the edge to ${nameOf(nodeKey)}`}
								onClick={() => onRemoveEdge(`${node.nodeKey}->${nodeKey}`)}
							>
								<X />
							</Button>
						</li>
					))}
				</ul>
			) : null}
			{targets.length > 0 ? (
				<Select
					// Always empty again, ready for the next one.
					value=""
					onValueChange={(target) => onAddEdge(node.nodeKey, target)}
				>
					<SelectTrigger
						id="canvas-node-next"
						// A letter on the closed list picks an item, which here adds an edge.
						onKeyDown={(event) => {
							const isLetter = event.key.length === 1 && event.key !== " ";
							if (isLetter && !event.metaKey && !event.ctrlKey) {
								event.preventDefault();
							}
						}}
					>
						<SelectValue placeholder="Add a next node" />
					</SelectTrigger>
					<SelectContent>
						{targets.map((nodeKey) => (
							<SelectItem key={nodeKey} value={nodeKey}>
								{nameOf(nodeKey)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			) : null}
		</div>
	);
}
