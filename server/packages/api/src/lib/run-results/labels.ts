const withOCR = (words: string) => words.replace(/\bocr\b/gi, "OCR");

// "prices_readable" and "pricesReadable" become "Prices readable".
export function humanize(key: string) {
	const words = key
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_\-\s]+/g, " ")
		.trim()
		.toLowerCase();
	return withOCR(words.charAt(0).toUpperCase() + words.slice(1));
}

// The name of a step inside a sentence, without the word for its node type.
export function nodeLabel(nodeKey: string) {
	const words = humanize(nodeKey).toLowerCase();
	return withOCR(
		words.replace(/ (supervisor|worker|specialist)$/, "") || words,
	);
}

// What tells one member of a supervisor from the others:
// "billing_ocr_specialist" next to "operations_ocr_specialist" is "Billing".
export function memberLabel(member: string, members: string[]) {
	const all = members.map((key) => key.split("_"));
	const own = member.split("_");
	const shared = (part: (words: string[], index: number) => unknown) => {
		let count = 0;
		while (
			count < own.length - 1 &&
			all.every((words) => part(words, count) === part(own, count))
		) {
			count += 1;
		}
		return count;
	};
	if (all.length < 2) return humanize(member);
	const start = shared((words, index) => words[index]);
	const end = shared((words, index) => words[words.length - 1 - index]);
	const rest = own.slice(start, own.length - end);
	return humanize(rest.length > 0 ? rest.join("_") : member);
}

const LONGEST_ANSWER = 80;

export function shorten(text: string) {
	const line = text.replace(/\s+/g, " ").trim();
	if (line.length <= LONGEST_ANSWER) return line;
	const cut = line.slice(0, LONGEST_ANSWER);
	return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : undefined)}…`;
}

const RANDOM_NAME =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.|$)/i;

// The name that the upload kept. One without it is stored under a random name,
// which tells a person nothing.
function fileName(document: { fileName: string | null; objectKey: string }) {
	if (document.fileName) return document.fileName;
	const name = document.objectKey.split("/").at(-1) ?? "";
	return name === "" || RANDOM_NAME.test(name) ? null : name;
}

/** The file name, or the start of the description when the upload kept none. */
export function documentName(document: {
	fileName: string | null;
	objectKey: string;
	description: string | null;
}) {
	return (
		fileName(document) ??
		(document.description ? shorten(document.description) : null)
	);
}
