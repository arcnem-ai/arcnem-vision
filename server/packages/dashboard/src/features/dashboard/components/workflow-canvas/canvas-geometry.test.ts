import { expect, test } from "bun:test";
import {
	connect,
	fitViewport,
	openViewport,
	placeEnd,
	placeNewNode,
	revealPlace,
} from "./canvas-geometry";
import { CANVAS_NODE_HEIGHT, CANVAS_NODE_WIDTH } from "./shared";

const canvas = { width: 1000, height: 600 };
const row = [
	{ x: 80, y: 140 },
	{ x: 900, y: 140 },
	{ x: 1900, y: 300 },
];

test("a workflow that is wider than the canvas is shown whole", () => {
	const { scale, offsetX, offsetY } = fitViewport(row, canvas);
	expect(scale).toBeLessThan(1);
	for (const { x, y } of row) {
		expect(x * scale + offsetX).toBeGreaterThanOrEqual(0);
		expect((x + CANVAS_NODE_WIDTH) * scale + offsetX).toBeLessThan(1000);
		expect(y * scale + offsetY).toBeGreaterThanOrEqual(0);
		expect((y + CANVAS_NODE_HEIGHT) * scale + offsetY).toBeLessThan(600);
	}
	expect(placeEnd(row).x * scale + offsetX).toBeLessThan(1000);
});

test("a workflow that would be too small to read opens at its start", () => {
	const phone = { width: 364, height: 288 };
	const { scale, offsetX, offsetY } = openViewport(row, phone);
	expect(scale).toBeGreaterThanOrEqual(0.7);
	expect(80 * scale + offsetX).toBeGreaterThanOrEqual(0);
	expect((80 + CANVAS_NODE_WIDTH) * scale + offsetX).toBeLessThan(364);
	expect(140 * scale + offsetY).toBeGreaterThan(0);
	expect(openViewport([{ x: 0, y: 0 }], canvas)).toEqual(
		fitViewport([{ x: 0, y: 0 }], canvas),
	);
});

test("a small workflow is not blown up", () => {
	expect(fitViewport([{ x: 0, y: 0 }], canvas).scale).toBe(1);
});

test("the view moves only for a node outside of it", () => {
	const viewport = { scale: 1, offsetX: 0, offsetY: 0 };
	expect(revealPlace({ x: 200, y: 200 }, viewport, canvas)).toEqual(viewport);
	const moved = revealPlace({ x: 1200, y: 200 }, viewport, canvas);
	expect(moved.offsetY).toBe(0);
	expect(1200 + CANVAS_NODE_WIDTH + moved.offsetX).toBeLessThan(1000);
});

test("a new node covers no other", () => {
	const viewport = { scale: 1, offsetX: 0, offsetY: 0 };
	const nodes: Array<{ x: number; y: number }> = [];
	for (let count = 0; count < 5; count += 1) {
		const place = placeNewNode(nodes, viewport, canvas);
		for (const { x, y } of nodes) {
			const isApart =
				Math.abs(x - place.x) >= CANVAS_NODE_WIDTH ||
				Math.abs(y - place.y) >= CANVAS_NODE_HEIGHT;
			expect(isApart).toBe(true);
		}
		nodes.push(place);
	}
});

test("a line joins the sides that face each other", () => {
	const from = { x: 0, y: 0 };
	const middle = CANVAS_NODE_HEIGHT / 2;
	expect(connect(from, { x: 400, y: 0 }).path).toStartWith(
		`M ${CANVAS_NODE_WIDTH} ${middle}`,
	);
	expect(connect({ x: 400, y: 0 }, from).path).toStartWith(`M 400 ${middle}`);
	expect(connect(from, { x: 0, y: 200 }).path).toStartWith(
		`M ${CANVAS_NODE_WIDTH / 2} ${CANVAS_NODE_HEIGHT}`,
	);
});
