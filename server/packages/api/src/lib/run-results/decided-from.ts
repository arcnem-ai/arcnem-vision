import type { Finding } from "@arcnem-vision/shared";
import { configOf, type ResultNode } from "./line";

const kindByTool = new Map<string, Finding["kind"]>([
	["create_document_ocr", "text"],
	["create_document_segmentation", "area"],
]);

function keysWrittenBy(node: ResultNode) {
	const { output_mapping } = configOf(node);
	return [
		node.outputKey,
		...(output_mapping && typeof output_mapping === "object"
			? Object.values(output_mapping)
			: []),
	];
}

/**
 * Which findings a node decided from: those of its own tools, and those of the
 * steps whose results it read, also through the steps between them. It is empty
 * for a node that looked at the picture itself.
 */
export function decidedFrom(
	nodes: ResultNode[],
	answeredBy: string,
): Finding["kind"][] {
	const kinds = new Set<Finding["kind"]>();
	const seen = new Set<ResultNode>();
	const waiting = nodes.filter((node) => node.nodeKey === answeredBy);
	for (let node = waiting.pop(); node; node = waiting.pop()) {
		if (seen.has(node)) continue;
		seen.add(node);
		const config = configOf(node);
		for (const tool of node.toolNames) {
			const kind = kindByTool.get(tool);
			if (kind) kinds.add(kind);
		}
		// A tool's input is a file or a saved text, not something it decides on.
		if (node.nodeType === "tool") continue;
		const read = [node.inputKey, config.source_key].filter(Boolean);
		waiting.push(
			...nodes.filter((writer) =>
				keysWrittenBy(writer).some((key) => read.includes(key as string)),
			),
		);
	}
	return [...kinds].sort();
}
