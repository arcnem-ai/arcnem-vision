import { expect, test } from "bun:test";

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";
const { whyNotAPicture } = await import("./use-upload-picture");

function file(type: string, size = 1) {
	return { type, size } as File;
}

test("says why a file cannot be added", () => {
	const limit = 10 * 1024 * 1024;
	expect(whyNotAPicture(file("image/webp", limit))).toBeNull();
	expect(whyNotAPicture(file("image/png", limit + 1))).toContain("10 MB");
	expect(whyNotAPicture(file("image/heic"))).toContain("Not a JPG");
	expect(whyNotAPicture(file("image/png", 0))).toContain("empty");
});
