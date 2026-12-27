import { expect, test } from "bun:test";
import { decidedFrom } from "./decided-from";
import type { ResultNode } from "./line";

const node = (nodeKey: string, more: Partial<ResultNode>): ResultNode => ({
	nodeKey,
	nodeType: "worker",
	inputKey: null,
	outputKey: null,
	config: {},
	toolNames: [],
	...more,
});

const readText = node("read_text", {
	nodeType: "tool",
	inputKey: "temp_url",
	config: { output_mapping: { text: "ocr_text" } },
	toolNames: ["create_document_ocr"],
});
const findThings = node("find_things", {
	nodeType: "tool",
	config: { output_mapping: { temp_url: "segmented_url" } },
	toolNames: ["create_document_segmentation"],
});

test("an answer is decided from what its input came from", () => {
	const nodes = [
		readText,
		findThings,
		node("summarize", { inputKey: "ocr_text", outputKey: "summary" }),
		node("decide", { nodeType: "decision", inputKey: "summary" }),
		node("route", {
			nodeType: "condition",
			config: { source_key: "ocr_text" },
		}),
		node("describe", { inputKey: "segmented_url" }),
		node("look", { inputKey: "temp_url" }),
	];
	expect(decidedFrom(nodes, "decide")).toEqual(["text"]);
	expect(decidedFrom(nodes, "route")).toEqual(["text"]);
	expect(decidedFrom(nodes, "describe")).toEqual(["area"]);
	expect(decidedFrom(nodes, "look")).toEqual([]);
	expect(decidedFrom(nodes, "missing")).toEqual([]);
});

test("a worker's own tools count, and a circle of steps ends", () => {
	const nodes = [
		node("a", {
			inputKey: "from_b",
			outputKey: "from_a",
			toolNames: ["create_document_ocr", "create_document_segmentation"],
		}),
		node("b", { inputKey: "from_a", outputKey: "from_b" }),
	];
	expect(decidedFrom(nodes, "b")).toEqual(["area", "text"]);
});
