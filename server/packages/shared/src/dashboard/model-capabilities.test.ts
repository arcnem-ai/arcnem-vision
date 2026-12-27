import { describe, expect, test } from "bun:test";
import type {
	ModelHostCapability,
	WorkflowModelOption,
} from "../contracts/dashboard";
import {
	describeUnfitModel,
	findUnfitModelNode,
	getFittingWorkerModels,
	getModelNeeds,
} from "./model-capabilities";

const node = (
	nodeKey: string,
	config: Record<string, unknown> = {},
	changes: Partial<{
		nodeType: string;
		inputKey: string;
		modelId: string;
		toolIds: string[];
	}> = {},
) => ({
	nodeKey,
	nodeType: "worker",
	inputKey: null as string | null,
	modelId: "model",
	toolIds: [] as string[],
	config,
	...changes,
});

const model = (
	modalities: string[],
	...hosts: ModelHostCapability[][]
): WorkflowModelOption => ({
	id: "model",
	provider: "OPENROUTER",
	name: "vendor/model",
	type: "chat",
	label: "OPENROUTER / vendor/model",
	decisionAdapter: null,
	openRouter: {
		input_modalities: modalities,
		hosts: hosts.map((supports, index) => ({
			name: `Host ${index}`,
			supports,
			safety_retention: false,
		})),
	},
});

describe("what a node needs", () => {
	test("comes from its input, tools and output settings", () => {
		const needs = (value: ReturnType<typeof node>) =>
			getModelNeeds(value, [value]);
		expect(needs(node("a"))).toEqual([]);
		expect(needs(node("a", { input_mode: "image_url" }))).toEqual(["images"]);
		expect(needs(node("a", {}, { inputKey: "temp_url" }))).toEqual(["images"]);
		expect(
			needs(node("a", { input_mode: "text" }, { inputKey: "temp_url" })),
		).toEqual([]);
		expect(
			needs(
				node(
					"a",
					{ provider_strict_output: true, reasoning_effort: "low" },
					{ toolIds: ["tool"] },
				),
			),
		).toEqual(["tools", "structured_output", "reasoning"]);
		expect(
			needs(node("a", { members: ["b"] }, { nodeType: "supervisor" })),
		).toEqual(["forced_tool"]);
	});

	test("a member reads what its supervisor reads", () => {
		const supervisor = node(
			"review",
			{ members: ["writer"], input_mode: "image_url" },
			{ nodeType: "supervisor" },
		);
		const writer = node("writer");
		expect(getModelNeeds(writer, [supervisor, writer])).toEqual(["images"]);
		const reader = node("writer", {}, { inputKey: "temp_url" });
		const textSupervisor = { ...supervisor, config: { members: ["writer"] } };
		expect(getModelNeeds(reader, [textSupervisor, reader])).toEqual([]);
	});
});

describe("what a model can do", () => {
	test("one host must do everything", () => {
		const split = model(["text"], ["tools"], ["reasoning"]);
		expect(describeUnfitModel(split, ["tools"])).toBeNull();
		expect(describeUnfitModel(split, ["tools", "reasoning"])).toBe(
			"cannot set a reasoning effort, which this node needs.",
		);
		expect(
			describeUnfitModel(model(["text", "image"], ["tools"]), [
				"images",
				"tools",
			]),
		).toBeNull();
		expect(describeUnfitModel(split, ["images", "forced_tool"])).toBe(
			"cannot read images or be made to call the routing tool, which this node needs.",
		);
	});

	test("a model without a record is never offered, and direct providers always are", () => {
		const { openRouter: _, ...undescribed } = model(["text"]);
		expect(describeUnfitModel(undescribed, [])).toContain("has no record");
		expect(
			describeUnfitModel({ ...undescribed, provider: "OPENAI" }, ["images"]),
		).toBeNull();
	});

	test("offers a node only the models that fit it", () => {
		const catalog = [
			{ ...model(["text"], ["tools"]), id: "text" },
			{ ...model(["text", "image"], ["tools"]), id: "image" },
			{ ...model(["text"]), id: "direct", provider: "OPENAI" },
		];
		const offered = (value: ReturnType<typeof node>) =>
			getFittingWorkerModels(catalog, value, [value]).map((row) => row.id);
		expect(offered(node("a"))).toEqual(["text", "image", "direct"]);
		expect(offered(node("a", { input_mode: "image_url" }))).toEqual([
			"image",
			"direct",
		]);
	});

	test("an effort must be one that the model has", () => {
		const direct = (provider: string, reasoningEfforts?: string[]) => ({
			...model(["text"]),
			provider,
			label: provider,
			openRouter: undefined,
			reasoningEfforts,
		});
		const check = (
			value: ReturnType<typeof direct>,
			reasoning_effort?: string,
		) => findUnfitModelNode([node("a", { reasoning_effort })], [value]);
		expect(check(direct("OPENAI"), "none")).toBeNull();
		expect(check(direct("ANTHROPIC"), "max")).toBeNull();
		expect(check(direct("ANTHROPIC"), "minimal")).toBe(
			'Node "a": ANTHROPIC cannot use reasoning_effort "minimal". Use low, medium, high, xhigh or max.',
		);
		expect(check(direct("GOOGLE"), "minimal")).toBeNull();
		expect(check(direct("GOOGLE"), "none")).toContain("cannot use");
		expect(check(direct("GOOGLE", ["low"]), "high")).toContain("Use low.");
		// The model's own record says more than its provider.
		const carbon = direct("GOOGLE", ["low", "medium", "high"]);
		expect(check(carbon)).toBeNull();
		expect(check(carbon, "")).toBeNull();
		expect(check(carbon, "low")).toBeNull();
		expect(check(carbon, "xhigh")).toBe(
			'Node "a": GOOGLE cannot use reasoning_effort "xhigh". Use low, medium or high.',
		);
		expect(
			getFittingWorkerModels(
				[carbon],
				node("a", { reasoning_effort: "xhigh" }),
				[],
			),
		).toEqual([]);
	});

	test("names the node and the model that do not fit", () => {
		const catalog = [model(["text"], ["tools"])];
		expect(findUnfitModelNode([node("a")], catalog)).toBeNull();
		expect(
			findUnfitModelNode([node("a", { input_mode: "image_url" })], catalog),
		).toBe(
			'Node "a": OPENROUTER / vendor/model cannot read images, which this node needs.',
		);
	});
});
