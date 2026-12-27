import {
	CANVAS_NODE_HEIGHT,
	CANVAS_NODE_WIDTH,
	type EditorNode,
} from "./shared";

export const END_NODE_KEY = "END";

type Place = Pick<EditorNode, "x" | "y">;
type Size = { width: number; height: number };
export type Viewport = { scale: number; offsetX: number; offsetY: number };

const FIT_MARGIN = 40;
const END_GAP = 90;
const NEW_NODE_GAP = 24;
const END_WIDTH = 50;
const READABLE_SCALE = 0.7;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;

export function clampScale(scale: number) {
	return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

/** The end of a workflow is not stored. It stands to the right of all nodes. */
export function placeEnd(nodes: Place[]): Place {
	if (nodes.length === 0) return { x: 380, y: 200 };
	return {
		x: Math.max(...nodes.map(({ x }) => x)) + CANVAS_NODE_WIDTH + END_GAP,
		y: Math.round(nodes.reduce((sum, { y }) => sum + y, 0) / nodes.length),
	};
}

/** Shows the whole workflow in the middle, and never larger than its real size. */
export function fitViewport(nodes: Place[], canvas: Size): Viewport {
	const end = placeEnd(nodes);
	const places = [...nodes, end];
	const left = Math.min(...places.map(({ x }) => x));
	const top = Math.min(...places.map(({ y }) => y));
	const width = end.x + END_WIDTH - left;
	const height =
		Math.max(...places.map(({ y }) => y)) + CANVAS_NODE_HEIGHT - top;
	const margin = canvas.width < 600 ? FIT_MARGIN / 2 : FIT_MARGIN;
	const scale = clampScale(
		Math.min(
			1,
			(canvas.width - 2 * margin) / width,
			(canvas.height - 2 * margin) / height,
		),
	);
	return {
		scale,
		offsetX: (canvas.width - width * scale) / 2 - left * scale,
		offsetY: (canvas.height - height * scale) / 2 - top * scale,
	};
}

/** The whole workflow, or its start when the names would be too small to read. */
export function openViewport(nodes: Place[], canvas: Size): Viewport {
	const fitted = fitViewport(nodes, canvas);
	if (fitted.scale >= READABLE_SCALE || nodes.length === 0) return fitted;
	const first = nodes.reduce((left, node) => (node.x < left.x ? node : left));
	return {
		scale: READABLE_SCALE,
		offsetX: FIT_MARGIN / 2 - first.x * READABLE_SCALE,
		offsetY:
			canvas.height / 2 - (first.y + CANVAS_NODE_HEIGHT / 2) * READABLE_SCALE,
	};
}

/** Moves the view only as far as a node needs to be inside it. */
export function revealPlace(
	place: Place,
	viewport: Viewport,
	canvas: Size,
): Viewport {
	const shift = (start: number, length: number, room: number) =>
		start < FIT_MARGIN
			? FIT_MARGIN - start
			: Math.min(0, room - FIT_MARGIN - start - length);
	const { scale, offsetX, offsetY } = viewport;
	return {
		scale,
		offsetX:
			offsetX +
			shift(place.x * scale + offsetX, CANVAS_NODE_WIDTH * scale, canvas.width),
		offsetY:
			offsetY +
			shift(
				place.y * scale + offsetY,
				CANVAS_NODE_HEIGHT * scale,
				canvas.height,
			),
	};
}

/**
 * A free place near the middle of the view, so that a new node covers no other
 * and does not squeeze in between two.
 */
export function placeNewNode(
	nodes: Place[],
	viewport: Viewport,
	canvas: Size,
): Place {
	const toWorld = (middle: number, offset: number, length: number) =>
		Math.max(0, Math.round((middle - offset) / viewport.scale - length / 2));
	const place = {
		x: toWorld(canvas.width / 2, viewport.offsetX, CANVAS_NODE_WIDTH),
		y: toWorld(canvas.height / 2, viewport.offsetY, CANVAS_NODE_HEIGHT),
	};
	const isTaken = () =>
		nodes.some(
			({ x, y }) =>
				Math.abs(x - place.x) < CANVAS_NODE_WIDTH + NEW_NODE_GAP &&
				Math.abs(y - place.y) < CANVAS_NODE_HEIGHT + NEW_NODE_GAP,
		);
	while (isTaken()) place.y += CANVAS_NODE_HEIGHT / 2;
	return place;
}

/** A line between the sides that face each other, and the point in its middle. */
export function connect(from: Place, to: Place) {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const isBeside = Math.abs(dx) >= CANVAS_NODE_WIDTH;
	const forward = (isBeside ? dx : dy) >= 0;
	const side = (place: Place, isNear: boolean) =>
		isBeside
			? {
					x: place.x + (isNear ? 0 : CANVAS_NODE_WIDTH),
					y: place.y + CANVAS_NODE_HEIGHT / 2,
				}
			: {
					x: place.x + CANVAS_NODE_WIDTH / 2,
					y: place.y + (isNear ? 0 : CANVAS_NODE_HEIGHT),
				};
	const start = side(from, !forward);
	const end = side(to, forward);
	const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
	const bend = isBeside
		? `${middle.x} ${start.y} ${middle.x} ${end.y}`
		: `${start.x} ${middle.y} ${end.x} ${middle.y}`;
	return {
		path: `M ${start.x} ${start.y} C ${bend} ${end.x} ${end.y}`,
		middle,
	};
}
