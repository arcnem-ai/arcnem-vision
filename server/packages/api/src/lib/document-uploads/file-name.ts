export const MAX_FILE_NAME_LENGTH = 200;

// Control characters, halves of a character, line separators, and the marks that turn the direction of
// the text around, which can make "gpj.exe" look like "exe.jpg".
const UNSEEN =
	/[\p{Cc}\p{Cs}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu;

/**
 * The name of a file as a person knows it, or null when nothing is left. It is
 * text to read and to search, never a storage key or a path.
 */
export function cleanFileName(value: string): string | null {
	const lastPart = value.split(/[/\\]/).at(-1) ?? "";
	// A Mac writes "é" as two characters, and a search types it as one.
	const name = lastPart
		.normalize("NFC")
		.replace(UNSEEN, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (/^\.*$/.test(name)) return null;
	return [...name].slice(0, MAX_FILE_NAME_LENGTH).join("").trim();
}
