import { describe, expect, test } from "bun:test";
import { cleanFileName, MAX_FILE_NAME_LENGTH } from "./file-name";
import { parsePresignRequestBody } from "./requests";

describe("cleanFileName", () => {
	for (const [given, kept] of [
		["shelf 12.jpg", "shelf 12.jpg"],
		["納品書.png", "納品書.png"],
		["cafe\u0301.png", "caf\u00e9.png"],
		["../../etc/passwd", "passwd"],
		["C:\\fakepath\\door.webp", "door.webp"],
		["a\u0000b\nc\u007f.png", "a b c .png"],
		["photo\u202egpj.exe", "photo gpj.exe"],
		["  ", null],
		["", null],
		["..", null],
		["folder/", null],
	] as const) {
		test(JSON.stringify(given), () => {
			expect(cleanFileName(given)).toBe(kept);
		});
	}

	test("keeps whole characters up to the limit", () => {
		expect(cleanFileName("🚲".repeat(MAX_FILE_NAME_LENGTH + 1))).toBe(
			"🚲".repeat(MAX_FILE_NAME_LENGTH),
		);
	});
});

describe("the file name of a presign request", () => {
	const picture = { contentType: "image/png", size: 1 };

	test("is not required", () => {
		expect(parsePresignRequestBody(picture).fileName).toBeNull();
		expect(
			parsePresignRequestBody({ ...picture, fileName: null }).fileName,
		).toBeNull();
	});

	test("is cleaned", () => {
		expect(
			parsePresignRequestBody({ ...picture, fileName: "a/b.png" }).fileName,
		).toBe("b.png");
	});

	test("must be a text", () => {
		expect(() => parsePresignRequestBody({ ...picture, fileName: 7 })).toThrow(
			"fileName must be a text",
		);
	});
});
