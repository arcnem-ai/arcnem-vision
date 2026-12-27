import { Minus, Plus, X } from "lucide-react";
import type { PointerEvent, RefObject, WheelEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { NodeTypeIcon } from "../node-type";
import {
	CANVAS_NODE_HEIGHT,
	CANVAS_NODE_WIDTH,
	type EditorNode,
} from "./shared";

const END_NODE_KEY = "END";
const END_NODE_WIDTH = 120;
const END_NODE_HEIGHT = 72;

type Viewport = {
	scale: number;
	offsetX: number;
	offsetY: number;
};

type EdgeDraft = {
	fromNodeKey: string;
	toX: number;
	toY: number;
};

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function readConditionSummary(node: EditorNode) {
	if (node.nodeType !== "condition") return null;
	const sourceKey =
		typeof node.config.source_key === "string"
			? node.config.source_key.trim()
			: "";
	const operator =
		typeof node.config.operator === "string" ? node.config.operator.trim() : "";
	const value =
		typeof node.config.value === "string" ? node.config.value.trim() : "";
	if (!sourceKey || !operator || !value) {
		return "Configure rule";
	}
	const sourcePath =
		typeof node.config.source_path === "string"
			? node.config.source_path.trim()
			: "";
	const source = sourcePath ? `${sourceKey}.${sourcePath}` : sourceKey;
	return `${source} ${operator} ${value}`;
}

export function WorkflowCanvasStage({
	canvasRef,
	nodes,
	edges,
	edgeDraft,
	edgeHoverNodeKey,
	viewport,
	selectedNodeId,
	onStartNodeDrag,
	onStartEdgeDrag,
	onSetEdgeHoverTarget,
	onStartPan,
	onCanvasWheel,
	onZoomIn,
	onZoomOut,
	onResetView,
	onRemoveNode,
}: {
	canvasRef: RefObject<HTMLDivElement | null>;
	nodes: EditorNode[];
	edges: Array<{ fromNode: string; toNode: string }>;
	edgeDraft: EdgeDraft | null;
	edgeHoverNodeKey: string | null;
	viewport: Viewport;
	selectedNodeId: string | null;
	onStartNodeDrag: (
		event: PointerEvent<HTMLDivElement>,
		node: EditorNode,
	) => void;
	onStartEdgeDrag: (
		fromNodeKey: string,
		event: PointerEvent<HTMLButtonElement>,
	) => void;
	onSetEdgeHoverTarget: (nodeKey: string | null) => void;
	onStartPan: (event: PointerEvent<HTMLDivElement>) => void;
	onCanvasWheel: (event: WheelEvent<HTMLDivElement>) => void;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onResetView: () => void;
	onRemoveNode: (nodeId: string) => void;
}) {
	const nodeByKey = new Map(nodes.map((node) => [node.nodeKey, node]));
	const supervisors = nodes.filter((node) => node.nodeType === "supervisor");
	const workers = nodes.filter((node) => node.nodeType === "worker");
	const workerByKey = new Map(
		workers.map((worker) => [worker.nodeKey, worker]),
	);

	const orchestrationLinks = supervisors.flatMap((supervisor) => {
		const configuredMembers = asStringArray(supervisor.config.members)
			.map((nodeKey) => workerByKey.get(nodeKey))
			.filter((worker): worker is EditorNode => Boolean(worker));

		return configuredMembers.map((worker, index) => {
			const fromX = supervisor.x + CANVAS_NODE_WIDTH / 2;
			const fromY = supervisor.y + CANVAS_NODE_HEIGHT / 2;
			const toX = worker.x + CANVAS_NODE_WIDTH / 2;
			const toY = worker.y + CANVAS_NODE_HEIGHT / 2;
			const baseX = (fromX + toX) / 2;
			const baseY = (fromY + toY) / 2;
			const curveDirection = fromX <= toX ? 1 : -1;
			const curveOffset = 90 + (index % 3) * 22;
			const controlX = baseX + curveDirection * curveOffset;
			const controlY = baseY - curveOffset * 0.34;

			return {
				key: `${supervisor.nodeKey}->${worker.nodeKey}`,
				fromNodeKey: supervisor.nodeKey,
				toNodeKey: worker.nodeKey,
				fromX,
				fromY,
				toX,
				toY,
				controlX,
				controlY,
			};
		});
	});

	const orchestrationCountBySupervisorKey = new Map<string, number>();
	for (const link of orchestrationLinks) {
		const previous =
			orchestrationCountBySupervisorKey.get(link.fromNodeKey) ?? 0;
		orchestrationCountBySupervisorKey.set(link.fromNodeKey, previous + 1);
	}
	const maxNodeX =
		nodes.length > 0
			? Math.max(...nodes.map((node) => node.x + CANVAS_NODE_WIDTH))
			: 380;
	const avgNodeY =
		nodes.length > 0
			? nodes.reduce((sum, node) => sum + node.y, 0) / nodes.length
			: 200;
	const endNodeX = maxNodeX + 240;
	const endNodeY = Math.max(80, Math.round(avgNodeY));

	const canvasEdges = edges
		.map((edge) => {
			const fromNode = nodeByKey.get(edge.fromNode);
			if (!fromNode) return null;
			const toNode =
				edge.toNode === END_NODE_KEY ? null : nodeByKey.get(edge.toNode);
			if (!toNode && edge.toNode !== END_NODE_KEY) return null;
			return {
				key: `${edge.fromNode}->${edge.toNode}`,
				x1: fromNode.x + CANVAS_NODE_WIDTH / 2,
				y1: fromNode.y + CANVAS_NODE_HEIGHT / 2,
				x2:
					edge.toNode === END_NODE_KEY
						? endNodeX + END_NODE_WIDTH / 2
						: (toNode?.x ?? 0) + CANVAS_NODE_WIDTH / 2,
				y2:
					edge.toNode === END_NODE_KEY
						? endNodeY + END_NODE_HEIGHT / 2
						: (toNode?.y ?? 0) + CANVAS_NODE_HEIGHT / 2,
			};
		})
		.filter(Boolean);

	const draftSourceNode = edgeDraft
		? (nodes.find((node) => node.nodeKey === edgeDraft.fromNodeKey) ?? null)
		: null;

	return (
		<div className="relative h-80 overflow-hidden lg:h-auto">
			<div
				ref={canvasRef}
				onPointerDown={onStartPan}
				onWheel={onCanvasWheel}
				className="relative h-full w-full cursor-grab touch-none bg-muted active:cursor-grabbing"
			>
				<div
					className="pointer-events-none absolute left-0 top-0"
					style={{
						transformOrigin: "0 0",
						transform: `translate(${viewport.offsetX}px, ${viewport.offsetY}px) scale(${viewport.scale})`,
					}}
				>
					<svg
						className="pointer-events-none absolute left-0 top-0"
						width={4000}
						height={2600}
					>
						<title>Workflow canvas edges</title>
						<defs>
							<marker
								id="edge-arrow"
								viewBox="0 0 10 10"
								refX="9"
								refY="5"
								markerWidth="6"
								markerHeight="6"
								orient="auto-start-reverse"
							>
								<path
									d="M 0 0 L 10 5 L 0 10 z"
									fill="var(--muted-foreground)"
								/>
							</marker>
						</defs>
						{orchestrationLinks.map((link) => (
							<path
								key={`orchestrate-${link.key}`}
								d={`M ${link.fromX} ${link.fromY} Q ${link.controlX} ${link.controlY} ${link.toX} ${link.toY}`}
								stroke="var(--muted-foreground)"
								strokeWidth={1.5}
								strokeDasharray="5 5"
								fill="none"
								markerEnd="url(#edge-arrow)"
							/>
						))}
						{canvasEdges.map((edge) =>
							edge ? (
								<line
									key={edge.key}
									x1={edge.x1}
									y1={edge.y1}
									x2={edge.x2}
									y2={edge.y2}
									stroke="var(--muted-foreground)"
									strokeWidth="1.5"
									markerEnd="url(#edge-arrow)"
								/>
							) : null,
						)}
						{edgeDraft && draftSourceNode ? (
							<line
								x1={draftSourceNode.x + CANVAS_NODE_WIDTH / 2}
								y1={draftSourceNode.y + CANVAS_NODE_HEIGHT / 2}
								x2={edgeDraft.toX}
								y2={edgeDraft.toY}
								stroke="var(--foreground)"
								strokeWidth="1.5"
								strokeDasharray="6 5"
								markerEnd="url(#edge-arrow)"
							/>
						) : null}
					</svg>

					{nodes.map((node) => (
						<div
							key={node.localId}
							onPointerDown={(event) => onStartNodeDrag(event, node)}
							onPointerEnter={() => onSetEdgeHoverTarget(node.nodeKey)}
							onPointerLeave={() => onSetEdgeHoverTarget(null)}
							className={cn(
								"pointer-events-auto absolute rounded-lg border bg-background p-3 transition-colors select-none hover:border-muted-foreground",
								selectedNodeId === node.localId &&
									"border-foreground ring-1 ring-foreground hover:border-foreground",
								edgeHoverNodeKey === node.nodeKey &&
									edgeDraft &&
									"ring-2 ring-foreground",
							)}
							style={{
								width: CANVAS_NODE_WIDTH,
								height: CANVAS_NODE_HEIGHT,
								left: node.x,
								top: node.y,
							}}
						>
							<button
								type="button"
								className="absolute -left-2 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border border-muted-foreground bg-background"
								title="Edge target"
								onPointerDown={(event) => event.stopPropagation()}
							/>
							<button
								type="button"
								className="absolute -right-2 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border border-foreground bg-foreground"
								title="Drag to connect"
								onPointerDown={(event) => onStartEdgeDrag(node.nodeKey, event)}
							/>
							<div className="flex items-start justify-between gap-2">
								<div className="min-w-0">
									<p className="truncate text-sm font-semibold">
										{node.nodeKey}
									</p>
									<p className="flex items-center gap-1 text-xs text-muted-foreground">
										<NodeTypeIcon nodeType={node.nodeType} className="size-3" />
										{node.nodeType}
									</p>
								</div>
								<button
									type="button"
									aria-label={`Delete node ${node.nodeKey}`}
									className="-mt-1 -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
									onPointerDown={(event) => {
										event.stopPropagation();
									}}
									onClick={(event) => {
										event.stopPropagation();
										onRemoveNode(node.localId);
									}}
								>
									<X />
								</button>
							</div>
							<p className="mt-2 truncate text-xs text-secondary-foreground">
								{node.nodeType === "supervisor"
									? `${orchestrationCountBySupervisorKey.get(node.nodeKey) ?? 0} workers`
									: node.nodeType === "condition"
										? readConditionSummary(node)
										: node.toolNames.join(", ")}
							</p>
						</div>
					))}

					<div
						onPointerEnter={() => onSetEdgeHoverTarget(END_NODE_KEY)}
						onPointerLeave={() => onSetEdgeHoverTarget(null)}
						className={cn(
							"pointer-events-auto absolute rounded-lg border bg-background p-3 transition-colors",
							edgeHoverNodeKey === END_NODE_KEY &&
								edgeDraft &&
								"ring-2 ring-foreground",
						)}
						style={{
							width: END_NODE_WIDTH,
							height: END_NODE_HEIGHT,
							left: endNodeX,
							top: endNodeY,
						}}
					>
						<p className="text-sm font-semibold">END</p>
						<p className="text-xs text-muted-foreground">Last step</p>
					</div>
				</div>

				<div className="absolute top-3 right-3 flex items-center rounded-md border bg-background p-0.5">
					<Button
						variant="ghost"
						size="sm"
						aria-label="Zoom out"
						onClick={onZoomOut}
					>
						<Minus />
					</Button>
					<Button
						variant="ghost"
						size="sm"
						aria-label="Reset the view"
						className="min-w-14 tabular-nums"
						onClick={onResetView}
					>
						{Math.round(viewport.scale * 100)}%
					</Button>
					<Button
						variant="ghost"
						size="sm"
						aria-label="Zoom in"
						onClick={onZoomIn}
					>
						<Plus />
					</Button>
				</div>
			</div>
		</div>
	);
}
