import type { Overview, ResultLine } from "@/features/overview/types";

/**
 * What names a line while its runs come and go: a picture that is read again by
 * the same workflow keeps its place, and so do equal failures. A run of several
 * pictures is only itself: the line does not say which they are.
 */
export function lineKey(line: ResultLine) {
	return JSON.stringify(
		line.runCount > 1
			? [line.workflowId, line.reason]
			: line.document && line.documentCount === 1
				? [line.workflowId, line.document.id]
				: [line.runId],
	);
}

const byKey = (lines: ResultLine[]) =>
	new Map(lines.map((line) => [lineKey(line), line]));

const NONE: ReadonlySet<string> = new Set();

/**
 * Whether a line that needed a review is finished, though the newest answer does
 * not hold it. It holds the first lines only, so a line after its last one can be
 * there still, unless a person is known to have finished it.
 */
function isFinished(
	line: ResultLine,
	{ results, nextCursor }: Overview["needsPerson"],
	reviewedRunIds: ReadonlySet<string>,
) {
	if (line.state !== "needs_review") return false;
	const last = results.at(-1);
	return (
		line.review !== null ||
		reviewedRunIds.has(line.runId) ||
		nextCursor === null ||
		(last !== undefined &&
			Date.parse(line.startedAt) > Date.parse(last.startedAt))
	);
}

/**
 * The shown lines with the newest state of each, and none added or moved. A line
 * that went to the other list keeps its place too. Only a finished review leaves
 * "Needs you", and older lines then fill the end of the list.
 */
export function updateInPlace(
	shown: Overview,
	latest: Overview,
	reviewedRunIds = NONE,
): Overview {
	const needsPerson = byKey(latest.needsPerson.results);
	const read = byKey(latest.read.results);
	const update = (lines: ResultLine[], own: typeof read, other: typeof read) =>
		lines.map((line) => {
			const key = lineKey(line);
			return own.get(key) ?? other.get(key) ?? line;
		});
	const updatedNeeds = update(shown.needsPerson.results, needsPerson, read);
	const needs = updatedNeeds.filter(
		(line) =>
			needsPerson.has(lineKey(line)) ||
			!isFinished(line, latest.needsPerson, reviewedRunIds),
	);
	const oldest = shown.needsPerson.results.at(-1);
	if (needs.length < updatedNeeds.length && oldest) {
		const shownNeeds = byKey(shown.needsPerson.results);
		needs.push(
			...latest.needsPerson.results.filter(
				(line) =>
					!shownNeeds.has(lineKey(line)) &&
					Date.parse(line.startedAt) <= Date.parse(oldest.startedAt),
			),
		);
	}
	return {
		...shown,
		// The notice is about now. It goes away by itself.
		failing: latest.failing,
		needsPerson: {
			...latest.needsPerson,
			results: needs,
		},
		read: {
			...shown.read,
			results: update(shown.read.results, read, needsPerson),
		},
	};
}

/** How many lines came since, and wait for a place. */
export function countNew(shown: Overview, latest: Overview) {
	const needsPerson = byKey(shown.needsPerson.results);
	const read = byKey(shown.read.results);
	const newestRead = shown.read.results.reduce(
		(time, { startedAt }) => Math.max(time, Date.parse(startedAt)),
		0,
	);
	// An older line that moves up from the next page is not new. One that lies
	// between the shown lines is: its review was taken back.
	const oldestNeed = Date.parse(
		shown.needsPerson.results.at(-1)?.startedAt ?? "",
	);
	const hasRoom =
		shown.needsPerson.results.length < latest.needsPerson.results.length;

	return (
		latest.needsPerson.results.filter(
			(line) =>
				!needsPerson.has(lineKey(line)) &&
				(hasRoom || Date.parse(line.startedAt) > oldestNeed),
		).length +
		latest.read.results.filter(
			(line) =>
				!read.has(lineKey(line)) &&
				// A person finished it just now. It is not a new result.
				!line.review &&
				Date.parse(line.startedAt) > newestRead &&
				// "Run again" shows its progress in the row where it was pressed.
				!(line.state === "running" && needsPerson.has(lineKey(line))),
		).length
	);
}

export function isEmpty(overview: Overview) {
	return (
		overview.needsPerson.results.length === 0 &&
		overview.read.results.length === 0
	);
}
