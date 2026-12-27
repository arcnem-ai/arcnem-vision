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

/**
 * The shown lines with the newest state of each, and none added, removed or
 * moved. A line that went to the other list keeps its place too.
 */
export function updateInPlace(shown: Overview, latest: Overview): Overview {
	const needsPerson = byKey(latest.needsPerson.results);
	const read = byKey(latest.read.results);
	const update = (lines: ResultLine[], own: typeof read, other: typeof read) =>
		lines.map((line) => {
			const key = lineKey(line);
			return own.get(key) ?? other.get(key) ?? line;
		});
	return {
		...shown,
		// The notice is about now. It goes away by itself.
		failing: latest.failing,
		needsPerson: {
			...latest.needsPerson,
			results: update(shown.needsPerson.results, needsPerson, read),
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
	// An older line that moves up from the next page is not new.
	const newest = (lines: ResultLine[]) =>
		lines.reduce(
			(time, { startedAt }) => Math.max(time, Date.parse(startedAt)),
			0,
		);
	const newestNeed = newest(shown.needsPerson.results);
	const newestRead = newest(shown.read.results);

	return (
		latest.needsPerson.results.filter(
			(line) =>
				!needsPerson.has(lineKey(line)) &&
				Date.parse(line.startedAt) > newestNeed,
		).length +
		latest.read.results.filter(
			(line) =>
				!read.has(lineKey(line)) &&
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
