import { expect, spyOn, test } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { HonoServerContext } from "@/types/serverContext";
import { handleUnexpectedError } from "./unexpected-error";

async function respondTo(error: Error) {
	const logged = spyOn(console, "error").mockImplementation(() => {});
	try {
		const route = new Hono<HonoServerContext>();
		route.get("/fail", () => {
			throw error;
		});
		const app = new Hono<HonoServerContext>();
		app.onError(handleUnexpectedError);
		app.route("/", route);
		const response = await app.request("/fail");
		return {
			status: response.status,
			text: await response.text(),
			log: JSON.stringify(logged.mock.calls),
		};
	} finally {
		logged.mockRestore();
	}
}

const PLAIN = JSON.stringify({
	message: "Something went wrong on our side. Please try again.",
});

test("a failed query gives plain words, and the log its cause without parameters", async () => {
	const { status, text, log } = await respondTo(
		new DrizzleQueryError(
			"select * from sessions where token = $1",
			["secret-token"],
			Object.assign(new Error("relation does not exist"), { code: "42P01" }),
		),
	);

	expect([status, text]).toEqual([500, PLAIN]);
	expect(log).toContain("select * from sessions");
	expect(log).toContain("relation does not exist");
	expect(log).toContain("42P01");
	expect(log).toContain("/fail");
	expect(log).not.toContain("secret-token");
});

test("a provider's message, which can repeat a key, is not logged", async () => {
	const provider = Object.assign(new Error("Incorrect API key: sk-secret"), {
		status: 400,
		headers: {},
	});
	const { text, log } = await respondTo(
		new Error("Agent failed: Incorrect API key: sk-secret", {
			cause: provider,
		}),
	);

	expect(text).toBe(PLAIN);
	expect(log).toContain('"status":400');
	expect(log).not.toContain("sk-secret");
});

test("a framework's own answer stays as it is", async () => {
	const { status, text } = await respondTo(
		new HTTPException(400, { message: "Malformed JSON in request body" }),
	);

	expect([status, text]).toEqual([400, "Malformed JSON in request body"]);
});
