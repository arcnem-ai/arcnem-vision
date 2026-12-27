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
					probabilities: { clear: 0.75, unreadable: 0.05 },
				},
				sharp: { type: "predicate", probability: 0.93 },
				doc_type: {
					type: "choice",
					choice: "receipt",
					confidence: 0.88,
					probabilities: { other: 0.12, receipt: 0.88 },
				},
			},
			"__decision:inspect": {
				provider: "OPENAI",
				model: "gpt-6-luna",
				questions: [
					{ name: "sharp", type: "predicate" },
					{
						name: "doc_type",
						type: "choice",
						choices: [{ value: "receipt" }, { value: "other" }],
					},
					{
						name: "legibility",
						type: "score",
						levels: [{ value: "unreadable" }, { value: "clear" }],
					},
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
					confidence: "—",
					probabilities: "true 0.93",
				},
				{
					name: "doc_type",
					type: "choice",
					answer: "receipt",
					confidence: "0.88",
					probabilities: "receipt 0.88 · other 0.12",
				},
				{
					name: "legibility",
					type: "score",
					answer: "1.70",
					confidence: "0.80",
					probabilities: "unreadable 0.05 · clear 0.75",
				},
			],
			answeredBy: "OPENAI / gpt-6-luna",
			inputTokens: 1234,
			latencyMs: 412,
		});
	});

	test("names the version that answered and leaves a missing confidence empty", () => {
		const summary = extractDecisionSummary({
			answers: { kind: { type: "choice", choice: "receipt" } },
			"__decision:inspect": {
				provider: "TYPESAFE",
				model: "jev-latest",
				model_version: "jev-1.16.0",
				questions: [{ name: "kind", type: "choice" }],
			},
		});
		expect(summary?.answeredBy).toBe("TYPESAFE / jev-1.16.0");
		expect(summary?.rows[0]).toMatchObject({
			answer: "receipt",
			confidence: "—",
			probabilities: "—",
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
