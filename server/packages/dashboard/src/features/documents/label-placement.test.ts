import { expect, test } from "bun:test";
import { placeLabel, type Rect } from "./label-placement";

const picture = { width: 400, height: 300 };
const label = { width: 80, height: 20 };
const at = (x: number, y: number, width: number, height: number): Rect => ({
	x,
	y,
	width,
	height,
});

test("a label is under its area, or above it when asked or when there is no room", () => {
	const area = at(100, 100, 50, 40);
	expect(placeLabel({ area, label, picture })).toEqual({ x: 100, y: 146 });
	expect(placeLabel({ area, label, picture, above: true })).toEqual({
		x: 100,
		y: 74,
	});
	expect(placeLabel({ area: at(100, 200, 50, 95), label, picture })).toEqual({
		x: 100,
		y: 174,
	});
});

test("a label goes beside an area as high as the picture", () => {
	expect(placeLabel({ area: at(0, 0, 200, 300), label, picture })).toEqual({
		x: 206,
		y: 4,
	});
	expect(placeLabel({ area: at(200, 0, 200, 300), label, picture })).toEqual({
		x: 114,
		y: 4,
	});
});

test("there is no label where it would cover its area or leave the picture", () => {
	expect(placeLabel({ area: at(0, 0, 400, 300), label, picture })).toBeNull();
	expect(
		placeLabel({
			area: at(10, 10, 5, 5),
			label: { width: 500, height: 20 },
			picture,
		}),
	).toBeNull();
});

test("a label leaves other areas and labels free", () => {
	const area = at(100, 100, 50, 40);
	const taken = [at(90, 145, 100, 30)];
	expect(placeLabel({ area, label, picture, taken })).toEqual({
		x: 100,
		y: 74,
	});
});

test("for every area the label stays inside and off the area", () => {
	for (let x = 0; x < 400; x += 25) {
		for (let y = 0; y < 300; y += 25) {
			for (const size of [5, 60, 200, 400]) {
				const area = at(x, y, Math.min(size, 400 - x), Math.min(size, 300 - y));
				const place = placeLabel({ area, label, picture });
				if (!place) continue;
				expect(place.x).toBeGreaterThanOrEqual(0);
				expect(place.y).toBeGreaterThanOrEqual(0);
				expect(place.x + label.width).toBeLessThanOrEqual(400);
				expect(place.y + label.height).toBeLessThanOrEqual(300);
				const isApart =
					place.x >= area.x + area.width ||
					place.x + label.width <= area.x ||
					place.y >= area.y + area.height ||
					place.y + label.height <= area.y;
				expect(isApart).toBe(true);
			}
		}
	}
});
