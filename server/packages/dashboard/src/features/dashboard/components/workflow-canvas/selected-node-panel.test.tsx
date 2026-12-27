import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { EditorNode } from "./shared";

// The server functions read this setting when they load. Nothing calls it.
process.env.API_URL ??= "http://api.invalid";
const { SelectedNodePanel } = await import("./selected-node-panel");

const node: EditorNode = {
	localId: "node-1",
	nodeKey: "describe",
	nodeType: "worker",
	x: 0,
	y: 0,
	inputKey: null,
	outputKey: null,
	modelId: null,
	modelLabel: null,
	toolIds: [],
	tools: [],
	toolNames: [],
	config: {},
};

function render(onAddModel: (() => void) | null) {
	return renderToStaticMarkup(
		<SelectedNodePanel
			selectedNode={node}
			nodes={[node]}
			modelCatalog={[]}
			toolCatalog={[]}
			onAddModel={onAddModel}
			onChangeSelectedNode={() => {}}
			edges={[]}
			onAddEdge={() => {}}
			onRemoveEdge={() => {}}
			onRemoveNode={() => {}}
			onClose={() => {}}
		/>,
	);
}

test("only a person who may add a model sees the form for it", () => {
	expect(render(() => {})).toContain("Add a model from OpenRouter");
	const member = render(null);
	expect(member).toContain(">Model<");
	expect(member).not.toContain("Add a model from OpenRouter");
});
