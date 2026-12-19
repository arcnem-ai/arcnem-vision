import { describe, expect, test } from "bun:test";
import { extractDecisionSummary } from "./decision-answers";

describe("extractDecisionSummary", () => {
	test("orders answers by the provenance questions", () => {
		const summary = extractDecisionSummary({
			answers: {
				legibility: {
					type: "score",
					score: 1.7,
					confidence: 0.8,
					probabilities: { unreadable: 0.05, clear: 0.75 },
				},
				sharp: { type: "predicate", probability: 0.93 },
				doc_type: {
					type: "choice",
					choice: "receipt",
					confidence: 0.88,
					probabilities: { receipt: 0.88, other: 0.12 },
				},
			},
			"__decision:inspect": {
				provider: "OPENAI",
				model: "gpt-6-luna",
				questions: [
					{ name: "sharp", type: "predicate" },
					{ name: "doc_type", type: "choice" },
					{ name: "legibility", type: "score" },
				],
				usage: { input_tokens: 1234 },
				latency_ms: 412,
			},
		});
		expect(summary).toEqual({
			rows: [
				{
					name: "sharp",
					type: "predicate",
					answer: "0.93",
					confidence: "0.93",
				},
				{
					name: "doc_type",
					type: "choice",
					answer: "receipt",
					confidence: "0.88",
				},
				{
					name: "legibility",
					type: "score",
					answer: "1.70",
					confidence: "0.80",
				},
			],
			inputTokens: 1234,
			latencyMs: 412,
		});
	});

	test("ignores deltas without decision provenance or matching answers", () => {
		expect(extractDecisionSummary({ result: "ok" })).toBeNull();
		expect(
			extractDecisionSummary({
				"__decision:inspect": { questions: [{ name: "sharp" }] },
				other: { unrelated: true },
			}),
		).toBeNull();
		expect(extractDecisionSummary(null)).toBeNull();
	});
});
