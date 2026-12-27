import { afterEach, describe, expect, test } from "bun:test";
import { toAPIDocumentItem } from "./document-api";

const baseRow = {
	id: "doc-1",
	fileName: null,
	objectKey: "uploads/test.jpg",
	contentType: "image/jpeg",
	sizeBytes: 123,
	createdAt: "2026-04-14T00:00:00.000Z",
	description: "Test image",
	apiKeyId: null,
};

const s3Client = {
	presign: () => "https://signed.example/uploads/test.jpg",
};

const originalBaseURL = process.env.BETTER_AUTH_BASE_URL;

afterEach(() => {
	if (originalBaseURL === undefined) {
		delete process.env.BETTER_AUTH_BASE_URL;
		return;
	}

	process.env.BETTER_AUTH_BASE_URL = originalBaseURL;
});

describe("toAPIDocumentItem", () => {
	const publicUrl = (visibility: string) =>
		toAPIDocumentItem({ ...baseRow, visibility }, s3Client as never).publicUrl;

	test("gives a published document its address in the API", () => {
		process.env.BETTER_AUTH_BASE_URL = "https://api.example";
		expect(publicUrl("public")).toBe(
			"https://api.example/api/public/documents/doc-1",
		);
	});

	test("gives no public address to other documents", () => {
		process.env.BETTER_AUTH_BASE_URL = "https://api.example";
		expect(publicUrl("org")).toBeNull();
		expect(publicUrl("private")).toBeNull();
	});
});
