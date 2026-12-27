import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// docs/dashboard-look.md describes the look that these tests keep.
const root = join(import.meta.dir, "..");
const styles = readFileSync(join(root, "styles.css"), "utf8");
const sources = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(root)]
	.filter((path) => !path.includes(".test.") && !path.endsWith(".gen.ts"))
	.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

function found(pattern: RegExp) {
	return sources.flatMap(({ path, text }) =>
		[...text.matchAll(pattern)].map((match) => `${path}: ${match[0]}`),
	);
}

test("no color is named outside styles.css", () => {
	expect(sources.length).toBeGreaterThan(50);
	expect(
		found(
			/\b(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g,
		),
	).toEqual([]);
	expect(
		found(
			/\b(?:bg|text|border|ring|fill|stroke|outline)-(?:white|black|\[(?:#|rgb|hsl|oklch))/g,
		),
	).toEqual([]);
	expect(found(/["'`]#[0-9a-f]{3,8}\b|\brgba?\(|\boklch\(/gi)).toEqual([]);
});

test("gradients, glass and other sizes stay out", () => {
	expect(found(/gradient|backdrop-blur|\bshadow-[\w[]+/g)).toEqual([]);
	expect(
		found(
			/\btext-(?:\[|[2-9]xl\b)|\brounded(?:-[trblse]{1,2})?-(?:\[|xl\b|[2-9]xl\b)|\bfont-(?:bold|extrabold|black|light|thin|display|serif)\b/g,
		),
	).toEqual([]);
	expect(styles).not.toMatch(/gradient|backdrop|https?:/);
});

type Theme = Map<string, string>;

function theme(selector: string): Theme {
	const block = styles.split(`${selector} {`)[1]?.split("}")[0] ?? "";
	return new Map(
		[...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(
			([, name = "", value = ""]) => [name, value],
		),
	);
}

function luminance(hex = "") {
	const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
		const part = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
		return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(colors: Theme, text: string, ground: string) {
	const [dark = 0, light = 0] = [text, ground]
		.map((name) => luminance(colors.get(name)))
		.sort((a, b) => a - b);
	return (light + 0.05) / (dark + 0.05);
}

const light = theme(":root");
const dark = new Map([...light, ...theme(':root[data-theme="dark"]')]);

test.each([
	["light", light],
	["dark", dark],
])("text can be read in %s", (_name, colors) => {
	for (const ground of [
		"background",
		"muted",
		"raised",
		"raised-muted",
		"canvas",
	]) {
		for (const text of [
			"foreground",
			"secondary-foreground",
			"muted-foreground",
		]) {
			expect(contrast(colors, text, ground)).toBeGreaterThanOrEqual(4.5);
		}
		// The focus ring and the mark for "you are here" are not text.
		for (const mark of ["ring", "here"]) {
			expect(contrast(colors, mark, ground)).toBeGreaterThanOrEqual(3);
		}
	}
	expect(
		contrast(colors, "primary-foreground", "primary"),
	).toBeGreaterThanOrEqual(4.5);
});

test("one script sets the theme, and no screen has a color for one theme", () => {
	expect(found(/data-theme|dataset\.theme|prefers-color-scheme/g)).toEqual([
		"src/lib/theme.ts: prefers-color-scheme",
		"src/lib/theme.ts: dataset.theme",
	]);
	expect(found(/\bdark:/g)).toEqual([]);
	expect(styles).not.toContain("prefers-color-scheme");
});
