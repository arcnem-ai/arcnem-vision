import type {
	DocumentFindings,
	DocumentResult,
	OCRResultItem,
} from "@/features/documents/types";

/** One line of the lists beside a picture. */
export type PictureRow = {
	id: string;
	kind: "text" | "area";
	name: string;
	/** On the right: how sure the model is. */
	value: string | null;
	/** What is written at the area on the picture. */
	label: string;
	/** The label only repeats the words that can be read at the area. */
	isRepeating: boolean;
	/** `[xMin, yMin, xMax, yMax]` as fractions of the picture; null without a place. */
	box: [number, number, number, number] | null;
};

const LONGEST_LABEL = 32;

const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;

export function describeSureness(confidence: DocumentResult["confidence"]) {
	if (confidence === null) return null;
	if (typeof confidence === "number") return `${percent(confidence)} sure`;
	return { low: "Not very sure", medium: "Fairly sure", high: "Very sure" }[
		confidence
	];
}

/** The run that the page shows first: the latest that has ended. */
export function pickResult(
	results: DocumentResult[],
	chosenRunId: string | null,
) {
	return (
		results.find((result) => result.runId === chosenRunId) ??
		results.find((result) => result.state !== "running") ??
		results[0] ??
		null
	);
}

function isDuring(result: DocumentResult, createdAt: string) {
	const time = Date.parse(createdAt);
	return (
		time >= Date.parse(result.startedAt) &&
		time <= (result.finishedAt ? Date.parse(result.finishedAt) : Infinity)
	);
}

/**
 * What one run found. Findings from before runs were stored with them belong to the
 * run of that time. Those of no run at all are shown with a run that has none.
 */
function findingsOf(
	kind: PictureRow["kind"],
	found: DocumentFindings[],
	result: DocumentResult | null,
	results: DocumentResult[],
) {
	const ofKind = found.filter(
		({ source }) => source === (kind === "text" ? "ocr" : "segmentation"),
	);
	const own = ofKind.filter(
		(item) =>
			result &&
			(item.runId
				? item.runId === result.runId
				: isDuring(result, item.createdAt)),
	);
	if (own.length > 0) return own;
	return ofKind.filter(
		(item) =>
			!item.runId && !results.some((other) => isDuring(other, item.createdAt)),
	);
}

function shorten(text: string) {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > LONGEST_LABEL
		? `${line.slice(0, LONGEST_LABEL - 1).trimEnd()}…`
		: line;
}

function toRows(
	kind: PictureRow["kind"],
	{ id, findings }: DocumentFindings,
	ocrResults: OCRResultItem[],
): Array<PictureRow & { confidence: number }> {
	if (!findings) {
		// An old result has its text, but not where it was read.
		const text =
			kind === "text" &&
			ocrResults.find((result) => result.ocrResultId === id)?.text;
		return (text || "")
			.split("\n")
			.filter((line) => line.trim())
			.map((line, index) => ({
				id: `${id}:${index}`,
				kind,
				name: line.trim(),
				value: null,
				label: "",
				isRepeating: true,
				box: null,
				confidence: 0,
			}));
	}
	return findings.flatMap((finding, index) => {
		if (finding.kind !== kind) return [];
		// The label of a text is only its block type.
		const name = (kind === "text" && finding.text?.trim()) || finding.label;
		return [
			{
				id: `${id}:${index}`,
				kind,
				name,
				value: finding.confidence === null ? null : percent(finding.confidence),
				label: shorten(name),
				isRepeating: kind === "text",
				box: finding.box,
				confidence: finding.confidence ?? 0,
			},
		];
	});
}

export function listRows(input: {
	found: DocumentFindings[];
	ocrResults: OCRResultItem[];
	result: DocumentResult | null;
	results: DocumentResult[];
}) {
	const rowsOf = (kind: PictureRow["kind"]) =>
		findingsOf(kind, input.found, input.result, input.results).flatMap((item) =>
			toRows(kind, item, input.ocrResults),
		);
	return {
		// In the order of reading.
		texts: rowsOf("text") as PictureRow[],
		// The surest first.
		things: rowsOf("area").sort(
			(a, b) => b.confidence - a.confidence,
		) as PictureRow[],
	};
}

/** The smallest area at a point, because it can lie inside a larger one. */
export function findRowAt(rows: PictureRow[], x: number, y: number) {
	let smallest: PictureRow | null = null;
	let smallestSize = Infinity;
	for (const row of rows) {
		if (!row.box) continue;
		const [left, top, right, bottom] = row.box;
		const size = (right - left) * (bottom - top);
		if (
			x >= left &&
			x <= right &&
			y >= top &&
			y <= bottom &&
			size < smallestSize
		) {
			smallest = row;
			smallestSize = size;
		}
	}
	return smallest;
}
