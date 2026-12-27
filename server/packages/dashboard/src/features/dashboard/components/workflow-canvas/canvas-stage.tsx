import { CircleCheck, Loader, TriangleAlert } from "lucide-react";
import {
	type KeyboardEvent,
	type PointerEvent,
	type RefObject,
	useEffect,
	useEffectEvent,
	type WheelEvent,
} from "react";
import { cn } from "@/lib/utils";
import { NodeTypeIcon } from "../node-type";
import {
	connect,
	END_NODE_KEY,
	placeEnd,
	type Viewport,
} from "./canvas-geometry";
import type { NodeRunState } from "./run-on-canvas";
import {
	asStringArray,
	CANVAS_NODE_HEIGHT,
	CANVAS_NODE_WIDTH,
	type EditorNode,
	nodeTypeLabel,
} from "./shared";

type EdgeDraft = {
	fromNodeKey: string;
	toX: number;
	toY: number;
};

const runStates = {
	running: { Icon: Loader, word: "Running" },
	failed: { Icon: TriangleAlert, word: "Failed" },
	done: { Icon: CircleCheck, word: "Done" },
};

const MOVE_STEP = 10;
const moves: Record<string, [number, number]> = {
	ArrowLeft: [-MOVE_STEP, 0],
	ArrowRight: [MOVE_STEP, 0],
	ArrowUp: [0, -MOVE_STEP],
	ArrowDown: [0, MOVE_STEP],
};

function readText(value: unknown) {
	return typeof value === "string" ? value.trim() : "";
}

/** The one fact that tells a node from others of its type. */
function describeNode(node: EditorNode, workerKeys: ReadonlySet<string>) {
	const { config, nodeType } = node;
	if (nodeType === "supervisor") {
		const count = asStringArray(config.members).filter((key) =>
			workerKeys.has(key),
		).length;
		return `${count} ${count === 1 ? "worker" : "workers"}`;
	}
	if (nodeType === "condition") {
		const source = [readText(config.source_key), readText(config.source_path)]
			.filter(Boolean)
			.join(".");
		const operator = readText(config.operator);
		const value = readText(config.value);
		return source && operator && value
			? `${source} ${operator} ${value}`
			: "No rule yet";
	}
	return node.toolNames.join(", ") || nodeTypeLabel(nodeType);
}

/** "True" and "False" on the lines of a condition. */
function edgeLabel(from: EditorNode, toNode: string) {
	if (from.nodeType !== "condition") return null;
	return (
		[
			from.config.true_target === toNode ? "True" : null,
			from.config.false_target === toNode ? "False" : null,
		]
			.filter(Boolean)
			.join(" and ") || null
	);
}

export function WorkflowCanvasStage({
	canvasRef,
	nodes,
	edges,
	edgeDraft,
	edgeHoverNodeKey,
	viewport,
	selectedNodeId,
	runStateByNode,
	onResize,
	onSelectNode,
	onRevealNode,
	onMoveNode,
	onStartNodeDrag,
	onStartEdgeDrag,
	onSetEdgeHoverTarget,
	onStartPan,
	onCanvasWheel,
	onRemoveNode,
}: {
	canvasRef: RefObject<HTMLDivElement | null>;
	nodes: EditorNode[];
	edges: Array<{ fromNode: string; toNode: string }>;
	edgeDraft: EdgeDraft | null;
	edgeHoverNodeKey: string | null;
	viewport: Viewport;
	selectedNodeId: string | null;
	/** Where the shown run is. Empty without one. */
	runStateByNode: ReadonlyMap<string, NodeRunState>;
	/** Also once at the start, when the canvas has its size. */
	onResize: () => void;
	onSelectNode: (nodeId: string) => void;
	onRevealNode: (node: EditorNode) => void;
	onMoveNode: (nodeId: string, dx: number, dy: number) => void;
	onStartNodeDrag: (event: PointerEvent<HTMLElement>, node: EditorNode) => void;
	onStartEdgeDrag: (
		fromNodeKey: string,
		event: PointerEvent<HTMLElement>,
	) => void;
	onSetEdgeHoverTarget: (nodeKey: string | null) => void;
	onStartPan: (event: PointerEvent<HTMLDivElement>) => void;
	onCanvasWheel: (event: WheelEvent<HTMLDivElement>) => void;
	onRemoveNode: (nodeId: string) => void;
}) {
	const resized = useEffectEvent(onResize);
	useEffect(() => {
		const observer = new ResizeObserver(() => resized());
		if (canvasRef.current) observer.observe(canvasRef.current);
		return () => observer.disconnect();
	}, [canvasRef]);

	const nodeByKey = new Map(nodes.map((node) => [node.nodeKey, node]));
	const workerKeys = new Set(
		nodes
			.filter((node) => node.nodeType === "worker")
			.map((node) => node.nodeKey),
	);
	const end = placeEnd(nodes);

	const lines = [
		...edges.flatMap(({ fromNode, toNode }) => {
			const from = nodeByKey.get(fromNode);
			const to = toNode === END_NODE_KEY ? end : nodeByKey.get(toNode);
			return from && to
				? [
						{
							key: `${fromNode}->${toNode}`,
							label: edgeLabel(from, toNode),
							isMember: false,
							...connect(from, to),
						},
					]
				: [];
		}),
		// A supervisor calls its workers. That is not an edge of the workflow.
		...nodes
			.filter((node) => node.nodeType === "supervisor")
			.flatMap((supervisor) =>
				asStringArray(supervisor.config.members).flatMap((member) => {
					const worker = workerKeys.has(member) ? nodeByKey.get(member) : null;
					return worker
						? [
								{
									key: `${supervisor.nodeKey} calls ${member}`,
									label: null,
									isMember: true,
									...connect(supervisor, worker),
								},
							]
						: [];
				}),
			),
	];
	const draftSource = edgeDraft ? nodeByKey.get(edgeDraft.fromNodeKey) : null;

	const handleKey = (
		event: KeyboardEvent<HTMLButtonElement>,
		node: EditorNode,
	) => {
		const move = moves[event.key];
		if (move) {
			event.preventDefault();
			onSelectNode(node.localId);
			onMoveNode(node.localId, ...move);
		} else if (event.key === "Delete" || event.key === "Backspace") {
			event.preventDefault();
			canvasRef.current?.focus();
			onRemoveNode(node.localId);
		}
	};

	return (
		<section
			ref={canvasRef}
			aria-label="Workflow"
			tabIndex={-1}
			onPointerDown={onStartPan}
			onWheel={onCanvasWheel}
			// Clip, not hidden: a hidden overflow still scrolls to a focused node.
			className="relative h-72 cursor-grab touch-none overflow-clip bg-canvas outline-none active:cursor-grabbing lg:h-auto lg:min-h-0 lg:flex-1"
		>
			<div
				className="pointer-events-none absolute top-0 left-0 origin-top-left"
				style={{
					transform: `translate(${viewport.offsetX}px, ${viewport.offsetY}px) scale(${viewport.scale})`,
				}}
			>
				<svg
					aria-hidden="true"
					className="absolute top-0 left-0 size-px overflow-visible"
					fill="none"
					stroke="var(--muted-foreground)"
				>
					<defs>
						<marker
							id="edge-arrow"
							viewBox="0 0 10 10"
							refX="10"
							refY="5"
							markerWidth="6"
							markerHeight="6"
							orient="auto-start-reverse"
						>
							<path
								d="M 0 0 L 10 5 L 0 10 z"
								fill="var(--muted-foreground)"
								stroke="none"
							/>
						</marker>
					</defs>
					{lines.map((line) => (
						<path
							key={line.key}
							d={line.path}
							strokeWidth="1.5"
							strokeDasharray={line.isMember ? "4 4" : undefined}
							markerEnd="url(#edge-arrow)"
						/>
					))}
					{edgeDraft && draftSource ? (
						<path
							d={`M ${draftSource.x + CANVAS_NODE_WIDTH} ${draftSource.y + CANVAS_NODE_HEIGHT / 2} L ${edgeDraft.toX} ${edgeDraft.toY}`}
							stroke="var(--foreground)"
							strokeWidth="1.5"
							markerEnd="url(#edge-arrow)"
						/>
					) : null}
				</svg>

				{lines.map(({ key, label, middle }) =>
					label ? (
						<span
							key={key}
							className="absolute -translate-x-1/2 -translate-y-1/2 bg-canvas px-1 text-xs whitespace-nowrap text-secondary-foreground"
							style={{ left: middle.x, top: middle.y }}
						>
							{label}
						</span>
					) : null,
				)}

				{nodes.map((node) => {
					const isSelected = selectedNodeId === node.localId;
					const runState = runStateByNode.get(node.nodeKey);
					const run = runState ? runStates[runState] : null;
					const isTarget = edgeDraft && edgeHoverNodeKey === node.nodeKey;
					return (
						<div
							key={node.localId}
							onPointerEnter={() => onSetEdgeHoverTarget(node.nodeKey)}
							onPointerLeave={() => onSetEdgeHoverTarget(null)}
							className="group pointer-events-auto absolute"
							style={{
								width: CANVAS_NODE_WIDTH,
								height: CANVAS_NODE_HEIGHT,
								left: node.x,
								top: node.y,
							}}
						>
							<button
								type="button"
								data-node={node.nodeKey}
								aria-pressed={isSelected}
								title={`${nodeTypeLabel(node.nodeType)} ${node.nodeKey}`}
								onPointerDown={(event) => onStartNodeDrag(event, node)}
								onClick={(event) => {
									// Safari does not focus a clicked button, and the keys need it.
									event.currentTarget.focus();
									onSelectNode(node.localId);
								}}
								onFocus={(event) => {
									if (event.currentTarget.matches(":focus-visible")) {
										onRevealNode(node);
									}
								}}
								onKeyDown={(event) => handleKey(event, node)}
								className={cn(
									"relative flex size-full flex-col justify-center gap-0.5 rounded-lg border bg-background px-3 text-left transition-colors select-none hover:border-muted-foreground",
									isSelected &&
										"border-foreground before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-here hover:border-foreground",
									isTarget && "border-foreground",
								)}
							>
								<span className="flex w-full items-center gap-2">
									<NodeTypeIcon
										nodeType={node.nodeType}
										className="text-muted-foreground"
									/>
									<span className="truncate font-medium">{node.nodeKey}</span>
								</span>
								<span className="flex w-full items-center gap-2 pl-6 text-xs">
									<span className="min-w-0 flex-1 truncate text-muted-foreground">
										{describeNode(node, workerKeys)}
									</span>
									{run ? (
										<span className="flex shrink-0 items-center gap-1 font-medium">
											<run.Icon
												aria-hidden="true"
												className={cn(
													"size-3",
													runState === "running" &&
														"animate-spin [animation-duration:3s]",
												)}
											/>
											{run.word}
										</span>
									) : null}
								</span>
							</button>
							{node.nodeType === "condition" ? null : (
								// The inspector connects nodes with the keyboard.
								<span
									aria-hidden="true"
									title="Drag to connect"
									onPointerDown={(event) =>
										onStartEdgeDrag(node.nodeKey, event)
									}
									className="absolute top-1/2 -right-1.5 size-3 -translate-y-1/2 cursor-crosshair rounded-full border border-muted-foreground bg-background before:absolute before:-inset-2 hover:border-foreground hover:bg-foreground"
								/>
							)}
						</div>
					);
				})}

				<div
					onPointerEnter={() => onSetEdgeHoverTarget(END_NODE_KEY)}
					onPointerLeave={() => onSetEdgeHoverTarget(null)}
					className="pointer-events-auto absolute flex items-center"
					style={{ height: CANVAS_NODE_HEIGHT, left: end.x, top: end.y }}
				>
					<span
						className={cn(
							"rounded-lg border bg-background px-3 py-1.5 text-sm text-secondary-foreground",
							edgeDraft &&
								edgeHoverNodeKey === END_NODE_KEY &&
								"border-foreground",
						)}
					>
						End
					</span>
				</div>
			</div>
		</section>
	);
}
