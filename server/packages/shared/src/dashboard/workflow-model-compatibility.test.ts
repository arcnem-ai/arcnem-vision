import { describe, expect, test } from "bun:test";
import type { WorkflowModelOption } from "../contracts/dashboard";
import {
	DECISION_ADAPTERS,
	getCompatibleDecisionModels,
	getCompatibleWorkerModels,
	isJevDecisionModel,
} from "./workflow-model-compatibility";

function model(
	id: string,
	provider: string,
	type: string | null,
	decisionAdapter: string | null = null,
): WorkflowModelOption {
	return {
		id,
		provider,
		name: id,
		type,
		label: `${provider} / ${id}`,
		decisionAdapter,
	};
}

const catalog = [
	model("chat", "OPENAI", "chat"),
	model("untyped", "openai ", null),
	model("embedding", "OPENAI", "embedding"),
	model("claude", "ANTHROPIC", "chat"),
	model("gemini", "GOOGLE", "chat"),
	model("vendor/chat", "OPENROUTER", "chat"),
	model("other-chat", "REPLICATE", "chat"),
	model("luna", "OPENAI", "decision", "openai_decisions"),
	model("jev", "TYPESAFE", "decision", "typesafe_systemone"),
	model("gemini-decision", "GOOGLE", "decision", "google_decisions"),
	model("jev-wrong-provider", "OPENAI", "decision", "typesafe_systemone"),
	model("wrong-provider", "ANTHROPIC", "decision", "openai_decisions"),
	model("unknown-adapter", "OPENAI", "decision", "mystery"),
	model("prototype-key", "OPENAI", "decision", "toString"),
];

describe("workflow model compatibility", () => {
	test("worker models are OpenAI, Anthropic, Google and OpenRouter chat or untyped models", () => {
		expect(getCompatibleWorkerModels(catalog).map((row) => row.id)).toEqual([
			"chat",
			"untyped",
			"claude",
			"gemini",
			"vendor/chat",
		]);
	});

	test("decision models need a known adapter for their provider", () => {
		expect(DECISION_ADAPTERS).toEqual({
			openai_decisions: "OPENAI",
			typesafe_systemone: "TYPESAFE",
			google_decisions: "GOOGLE",
		});
		expect(getCompatibleDecisionModels(catalog).map((row) => row.id)).toEqual([
			"luna",
			"jev",
			"gemini-decision",
		]);
	});

	test("only TypeSafe decision models get the Jev guidance", () => {
		expect(
			getCompatibleDecisionModels(catalog)
				.filter(isJevDecisionModel)
				.map((row) => row.id),
		).toEqual(["jev"]);
	});
});
