import { expect, test } from "bun:test";
import type { ChatModelProvider } from "./chat-model";
import {
	assertModelResponseComplete,
	ModelRefusalError,
} from "./chat-model-response";

const check =
	(provider: ChatModelProvider, metadata: Record<string, unknown>) => () =>
		assertModelResponseComplete({ response_metadata: metadata }, provider);

test("rejects partial and refused OpenAI output before consumers use it", () => {
	expect(check("OPENAI", { status: "completed" })).not.toThrow();
	for (const metadata of [
		{
			status: "incomplete",
			incomplete_details: { reason: "max_output_tokens" },
		},
		{ status: "failed", error: { code: "server_error" } },
	]) {
		expect(check("OPENAI", metadata)).toThrow(
			"OpenAI did not complete the response",
		);
	}
	expect(
		check("OPENAI", {
			status: "completed",
			output: [
				{
					type: "message",
					content: [{ type: "refusal", refusal: "declined" }],
				},
			],
		}),
	).toThrow(ModelRefusalError);
});

test("rejects partial and refused Claude output before consumers use it", () => {
	expect(check("ANTHROPIC", { stop_reason: "end_turn" })).not.toThrow();
	for (const stop_reason of [
		"max_tokens",
		"model_context_window_exceeded",
		"schema_enforcement_failed",
		undefined,
	]) {
		expect(check("ANTHROPIC", { stop_reason })).toThrow(
			"Anthropic did not complete the response",
		);
	}
	expect(check("ANTHROPIC", { stop_reason: "refusal" })).toThrow(
		"Anthropic declined this request.",
	);
});

test("reads OpenRouter's content filter stop as a refusal", () => {
	expect(check("OPENROUTER", { status: "completed" })).not.toThrow();
	expect(
		check("OPENROUTER", {
			status: "incomplete",
			incomplete_details: { reason: "content_filter" },
		}),
	).toThrow("OpenRouter declined this request.");
	expect(
		check("OPENROUTER", {
			status: "incomplete",
			incomplete_details: { reason: "max_output_tokens" },
		}),
	).toThrow("OpenRouter did not complete the response");
});

test("reads Google's status and its blocked answers", () => {
	const interaction = (status?: string) => ({ interaction: { status } });
	expect(check("GOOGLE", interaction("completed"))).not.toThrow();
	expect(check("GOOGLE", interaction("blocked"))).toThrow(
		"Google declined this request.",
	);
	for (const status of ["incomplete", "requires_action", undefined]) {
		expect(check("GOOGLE", interaction(status))).toThrow(
			"Google did not complete the response",
		);
	}
});
