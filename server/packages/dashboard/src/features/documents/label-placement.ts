export type Rect = { x: number; y: number; width: number; height: number };

const GAP = 6;
const MARGIN = 4;

const overlaps = (a: Rect, b: Rect) =>
	a.x < b.x + b.width &&
	b.x < a.x + a.width &&
	a.y < b.y + b.height &&
	b.y < a.y + a.height;

/**
 * Finds the place of a label beside its area and inside the picture. `taken` is what
 * it may not cover besides its own area. It is null when there is no such place,
 * as for an area that fills the picture.
 */
export function placeLabel({
	area,
	label,
	picture,
	taken = [],
	above = false,
}: {
	area: Rect;
	label: { width: number; height: number };
	picture: { width: number; height: number };
	taken?: Rect[];
	/** Tries the place above the area before the one below it. */
	above?: boolean;
}): { x: number; y: number } | null {
	const lastX = picture.width - MARGIN - label.width;
	const lastY = picture.height - MARGIN - label.height;
	if (lastX < MARGIN || lastY < MARGIN) return null;
	const inside = (value: number, last: number) =>
		Math.min(Math.max(value, MARGIN), last);

	const x = inside(area.x, lastX);
	const y = inside(area.y, lastY);
	const top = { x, y: area.y - GAP - label.height };
	const bottom = { x, y: area.y + area.height + GAP };
	const places = [
		...(above ? [top, bottom] : [bottom, top]),
		{ x: area.x + area.width + GAP, y },
		{ x: area.x - GAP - label.width, y },
	];
	return (
		places.find(
			(place) =>
				place.x >= MARGIN &&
				place.x <= lastX &&
				place.y >= MARGIN &&
				place.y <= lastY &&
				![area, ...taken].some((rect) =>
					overlaps({ ...place, ...label }, rect),
				),
		) ?? null
	);
}
