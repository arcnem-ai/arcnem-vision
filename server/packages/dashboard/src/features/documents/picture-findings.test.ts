import { describe, expect, test } from "bun:test";
import {
	describeSureness,
	findRowAt,
	listRows,
	type PictureRow,
	pickResult,
} from "./picture-findings";
import type { DocumentFindings, DocumentResult } from "./types";

const result = (
	runId: string,
	state: DocumentResult["state"],
	startedAt: string,
	finishedAt: string | null,
) => ({ runId, state, startedAt, finishedAt }) as DocumentResult;

const first = result(
	"first",
	"done",
	"2026-12-01T10:00:00Z",
	"2026-12-01T10:00:09Z",
);
const second = result(
	"second",
	"done",
	"2026-12-01T11:00:00Z",
	"2026-12-01T11:00:09Z",
);

const found = (
	id: string,
	runId: string | null,
	createdAt: string,
	label: string,
	confidence = 0.9,
): DocumentFindings => ({
	source: "segmentation",
	id,
	runId,
	createdAt,
	modelLabel: null,
	findings: [
		{
			kind: "area",
			label,
			text: null,
			confidence,
			box: [0, 0, 1, 1],
		},
	],
});

const names = (rows: PictureRow[]) => rows.map((row) => row.name);

describe("pickResult", () => {
	const running = result("new", "running", "2026-12-01T12:00:00Z", null);

	test("shows the latest answer while a new run goes on", () => {
		expect(pickResult([running, second, first], null)).toBe(second);
		expect(pickResult([running], null)).toBe(running);
		expect(pickResult([], null)).toBeNull();
	});

	test("shows the run that was chosen", () => {
		expect(pickResult([running, second, first], "first")).toBe(first);
	});
});

describe("listRows", () => {
	const things = (all: DocumentFindings[], shown: DocumentResult | null) =>
		names(
			listRows({
				found: all,
				ocrResults: [],
				result: shown,
				results: [second, first],
			}).things,
		);

	test("shows only what the shown run found, the surest first", () => {
		const all = [
			found("1", "first", "2026-12-01T10:00:05Z", "Cup"),
			found("2", "second", "2026-12-01T11:00:05Z", "Fork", 0.7),
			found("3", "second", "2026-12-01T11:00:06Z", "Plate", 0.8),
		];
		expect(things(all, second)).toEqual(["Plate", "Fork"]);
		expect(things(all, first)).toEqual(["Cup"]);
	});

	test("places findings without a run by their time", () => {
		const all = [
			found("1", null, "2026-12-01T10:00:05Z", "Cup"),
			found("2", null, "2026-12-01T09:00:00Z", "Seeded"),
		];
		expect(things(all, first)).toEqual(["Cup"]);
		expect(things(all, second)).toEqual(["Seeded"]);
		expect(things(all, null)).toEqual(["Seeded"]);
	});
});

test("the smallest area at a point is found", () => {
	const row = (id: string, box: PictureRow["box"]) =>
		({ id, box }) as PictureRow;
	const rows = [
		row("large", [0, 0, 1, 0.8]),
		row("small", [0.4, 0.4, 0.6, 0.6]),
		row("nowhere", null),
	];
	expect(findRowAt(rows, 0.5, 0.5)?.id).toBe("small");
	expect(findRowAt(rows, 0.1, 0.1)?.id).toBe("large");
	expect(findRowAt(rows, 0.1, 0.9)).toBeNull();
});

test("says how sure an answer is", () => {
	expect(describeSureness(0.974)).toBe("97% sure");
	expect(describeSureness("medium")).toBe("Fairly sure");
	expect(describeSureness(null)).toBeNull();
});
