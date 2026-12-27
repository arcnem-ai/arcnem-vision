import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyObject, presignUpload } from "./s3";

const settings = {
	S3_ACCESS_KEY_ID: "test",
	S3_SECRET_ACCESS_KEY: "secret",
	S3_BUCKET: "bucket",
	S3_ENDPOINT: "https://storage.example.com",
	S3_REGION: "auto",
	S3_USE_PATH_STYLE: "true",
};
const previous = Object.fromEntries(
	Object.keys(settings).map((name) => [name, process.env[name]]),
);

beforeEach(() => {
	Object.assign(process.env, settings);
});
afterEach(() => {
	for (const [name, value] of Object.entries(previous)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

describe("presignUpload", () => {
	const presign = (contentType: string, size: number) =>
		presignUpload("incoming/a b.png", { contentType, size }, 300);

	test("signs the size and the type of the object", async () => {
		const url = new URL(await presign("image/png", 5));
		expect(url.origin + url.pathname).toBe(
			"https://storage.example.com/bucket/incoming/a%20b.png",
		);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;content-type;host",
		);
		expect(url.search).not.toContain("secret");
	});

	test("puts the bucket in the host without path style", async () => {
		process.env.S3_USE_PATH_STYLE = "false";
		const url = new URL(await presign("image/png", 5));
		expect(url.origin + url.pathname).toBe(
			"https://bucket.storage.example.com/incoming/a%20b.png",
		);
	});
});

describe("copyObject", () => {
	async function copyWith(answer: () => Response) {
		const requests: { path: string; source: string | null }[] = [];
		const server = Bun.serve({
			port: 0,
			fetch: (request) => {
				requests.push({
					path: new URL(request.url).pathname,
					source: request.headers.get("x-amz-copy-source"),
				});
				return answer();
			},
		});
		process.env.S3_ENDPOINT = server.url.origin;
		try {
			const error = await copyObject(
				"incoming/a b.png",
				"a b.png",
				new AbortController().signal,
			).catch((cause) => cause);
			return { error, requests };
		} finally {
			await server.stop(true);
		}
	}

	test("asks the storage to copy inside the bucket", async () => {
		const { error, requests } = await copyWith(
			() => new Response("<CopyObjectResult></CopyObjectResult>"),
		);
		expect(error).toBeUndefined();
		expect(requests).toEqual([
			{ path: "/bucket/a%20b.png", source: "/bucket/incoming/a%20b.png" },
		]);
	});

	test("fails for a missing object and for an error inside a 200", async () => {
		const missing = await copyWith(
			() => new Response("<Code>NoSuchKey</Code>", { status: 404 }),
		);
		expect(missing.error).toMatchObject({ code: "NoSuchKey" });
		const late = await copyWith(
			() => new Response("<Error><Code>InternalError</Code></Error>"),
		);
		expect(late.error).toMatchObject({ code: "InternalError" });
	});
});
