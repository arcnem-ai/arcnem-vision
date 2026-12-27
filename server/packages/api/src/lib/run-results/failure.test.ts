import { describe, expect, test } from "bun:test";
import { describeFailure } from "./failure";
import { memberLabel, nodeLabel, shorten } from "./labels";

describe("describeFailure", () => {
	// The messages are the ones that the agents and the MCP tools write.
	test.each([
		[
			'error in node read: worker node "read": error in node agent: provider request failed (status=503)',
			"The model provider did not answer at the read step",
		],
		[
			'error in node gate: decision node "gate": provider request failed (status=timeout)',
			"The model provider did not answer in time at the gate step",
		],
		[
			'error in node gate: decision node "gate": provider request failed (status=401): the provider refused the key in OPENAI_API_KEY',
			"The model provider refused the key at the gate step",
		],
		[
			'error in node gate: decision node "gate": provider request failed (status=429)',
			"The model provider accepts no more requests for now at the gate step",
		],
		[
			'error in node gate: decision node "gate": decision question "sharp" (predicate) was refused by the provider',
			"The model refused to answer at the gate step",
		],
		[
			'error in node read: worker node "read": invalid structured output: missing field',
			"The model gave an answer that could not be used at the read step",
		],
		[
			'error in node quality_supervisor: supervisor node "quality_supervisor" hit max iterations (4)',
			"The model used all its tries without an answer at the quality step",
		],
		[
			"error in node slow: node slow timed out after 15m0s",
			"The work took too long at the slow step",
		],
		[
			"error in node read: node read panicked",
			"An unexpected error stopped the run at the read step",
		],
		[
			'decision node "gate" requires a model',
			"The workflow is not set up correctly at the gate step",
		],
		[
			"the run reached its time limit of 30 minutes",
			"The run took too long and was stopped",
		],
		[
			"the run reached its limit of 200 steps; the workflow may have a loop without a way out",
			"The workflow went in circles",
		],
		["the run did not finish within 2 hours", "The run never finished"],
		[
			"the agents stopped before the run finished",
			"The service stopped before the run finished",
		],
		["something new", "Something went wrong"],
		[null, "Something went wrong"],
	])("%s", (error, reason) => {
		expect(describeFailure(error, null).reason).toBe(reason);
	});

	test("the recorded step wins over the message", () => {
		expect(
			describeFailure("the run reached its time limit of 30 minutes", "read"),
		).toEqual({
			nodeKey: "read",
			reason: "The run took too long and was stopped at the read step",
		});
	});
});

describe("labels", () => {
	test("a member is named by what tells it from the others", () => {
		const ocr = ["billing_ocr_specialist", "operations_ocr_specialist"];
		expect(ocr.map((key) => memberLabel(key, ocr))).toEqual([
			"Billing",
			"Operations",
		]);
		const quality = ["image_quality_good_worker", "image_quality_bad_worker"];
		expect(quality.map((key) => memberLabel(key, quality))).toEqual([
			"Good",
			"Bad",
		]);
		expect(memberLabel("only_worker", ["only_worker"])).toBe("Only worker");
		const nested = ["review", "review_again"];
		expect(nested.map((key) => memberLabel(key, nested))).toEqual([
			"Review",
			"Again",
		]);
	});

	test("a step keeps a name when it is only its type", () => {
		expect(nodeLabel("ocr_review_supervisor")).toBe("ocr review");
		expect(nodeLabel("supervisor")).toBe("supervisor");
	});

	test("a long text is cut between words", () => {
		const short = shorten(`  ${"word ".repeat(40)}`);
		expect(short.length).toBeLessThanOrEqual(81);
		expect(short.endsWith("word…")).toBe(true);
	});
});
