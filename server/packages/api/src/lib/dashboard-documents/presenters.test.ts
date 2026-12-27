import { afterEach, expect, setSystemTime, test } from "bun:test";
import { S3Client } from "bun";
import { toDocumentItem } from "./presenters";
import type { DocumentRow } from "./types";

const s3Client = new S3Client({
	accessKeyId: "test",
	secretAccessKey: "test",
	bucket: "test",
	endpoint: "http://storage.test",
});

function linkTo(objectKey: string) {
	return toDocumentItem(
		{ objectKey, createdAt: "2026-12-01T00:00:00.000Z" } as DocumentRow,
		s3Client,
	).thumbnailUrl;
}

afterEach(() => {
	setSystemTime();
});

test("an image keeps its link until shortly before the link ends", async () => {
	const start = Date.now();
	const first = linkTo("uploads/a.png");
	expect(new URL(first).searchParams.get("X-Amz-Expires")).toBe("300");

	// A signature holds the second it was made in.
	await Bun.sleep(1_100);
	expect(linkTo("uploads/a.png")).toBe(first);
	expect(linkTo("uploads/b.png")).toContain("/uploads/b.png?");

	setSystemTime(start + 3 * 60_000);
	expect(linkTo("uploads/a.png")).toBe(first);

	setSystemTime(start + 4 * 60_000 + 1_100);
	const second = linkTo("uploads/a.png");
	expect(second).not.toBe(first);
	expect(second).toContain("/uploads/a.png?");
});
