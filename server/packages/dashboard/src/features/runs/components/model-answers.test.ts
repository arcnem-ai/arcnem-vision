import { expect, test } from "bun:test";
import { extractModelAnswers } from "./model-answers";

test("lists each call with its model, host, tokens and cost", () => {
	const delta = {
		description: "A mountain",
		"__model:describe": {
			provider: "OPENROUTER",
			model: "vendor/model",
			calls: [
				{
					model: "vendor/model-2026",
					host: "Mistral",
					input_tokens: 1200,
					output_tokens: 40,
					cost_usd: 0.00012345678,
				},
				{ model: "vendor/model-2026", input_tokens: 0, output_tokens: 0 },
			],
		},
	};
	expect(extractModelAnswers(delta, "describe")).toEqual({
		rows: [
			{
				key: "0",
				model: "vendor/model-2026",
				host: "Mistral",
				tokens: "1200 in · 40 out",
				cost: "$0.0001235",
			},
			{
				key: "1",
				model: "vendor/model-2026",
				host: "—",
				tokens: "0 in · 0 out",
				cost: "—",
			},
		],
		totalCost: null,
	});
});

test("shows a total when the run recorded one, and nothing for other steps", () => {
	const record = {
		calls: [{ model: "m", cost_usd: 1.5 }],
		cost_usd: 1.5,
	};
	expect(extractModelAnswers({ "__model:a": record }, "a")?.totalCost).toBe(
		"$1.5",
	);
	expect(extractModelAnswers({ "__model:a": record }, "b")).toBeNull();
	expect(extractModelAnswers({ "__model:a": { calls: [] } }, "a")).toBeNull();
	expect(extractModelAnswers(null, "a")).toBeNull();
});
