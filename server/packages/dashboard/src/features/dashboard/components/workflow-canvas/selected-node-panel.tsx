import {
	describeUnfitNodeModel,
	getCompatibleDecisionModels,
	getFittingWorkerModels,
	isJevDecisionModel,
	MAX_NODE_ITERATIONS,
} from "@arcnem-vision/shared";
import { Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import type {
	WorkflowModelOption,
	WorkflowNodeConfig,
	WorkflowToolOption,
} from "@/features/dashboard/types";
import { NodeTypeIcon } from "../node-type";
import { END_NODE_KEY } from "./canvas-geometry";
import {
	DecisionQuestionsEditor,
	readDecisionQuestions,
} from "./decision-questions-editor";
import { JevGuidance } from "./jev-guidance";
import { NodeConnections } from "./node-connections";
import { AddOpenRouterModel, OpenRouterHosts } from "./openrouter-models";
import {
	asStringArray,
	type EditorNode,
	nodeTypeLabel,
	nodeTypes,
} from "./shared";

function isRecord(value: unknown): value is WorkflowNodeConfig {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * The edges name their nodes, so a node takes a new name only while it is one
 * that no other node has. The field keeps what the person types until then.
 */
function NodeName({
	node,
	nodes,
	onRename,
}: {
	node: EditorNode;
	nodes: EditorNode[];
	onRename: (nodeKey: string) => void;
}) {
	const [text, setText] = useState(node.nodeKey);
	const [problem, setProblem] = useState<string | null>(null);

	const change = (value: string) => {
		setText(value);
		const nodeKey = value.trim();
		const isTaken =
			nodeKey === END_NODE_KEY ||
			nodes.some(
				(other) =>
					other.localId !== node.localId && other.nodeKey.trim() === nodeKey,
			);
		if (!nodeKey) {
			setProblem("A node needs a name.");
		} else if (isTaken) {
			setProblem(`The name ${nodeKey} is already used.`);
		} else {
			setProblem(null);
			onRename(nodeKey);
		}
	};

	return (
		<div>
			<Label htmlFor="canvas-node-key">Name</Label>
			<Input
				id="canvas-node-key"
				value={text}
				aria-invalid={problem ? true : undefined}
				aria-describedby={problem ? "canvas-node-key-problem" : undefined}
				onChange={(event) => change(event.target.value)}
			/>
			{problem ? (
				<Notice id="canvas-node-key-problem" tone="error" className="mt-2">
					{problem} This node is still called {node.nodeKey}.
				</Notice>
			) : null}
		</div>
	);
}

function readConfig(text: string) {
	try {
		const config = JSON.parse(text);
		return isRecord(config)
			? { config }
			: { problem: "Config JSON must be an object." };
	} catch {
		return { problem: "Config JSON is invalid." };
	}
}

/**
 * The node takes every text that is a JSON object, and adds its defaults to it.
 * The field keeps the text as it was typed until the person leaves it, so "0.0"
 * can become "0.05". Text that the node cannot take stays, with the reason,
 * until the settings change in another field.
 */
function SettingsAsJSON({
	config,
	onChange,
}: {
	config: WorkflowNodeConfig;
	onChange: (config: WorkflowNodeConfig) => void;
}) {
	const [typed, setTyped] = useState<{
		text: string;
		/** The settings when the person left the field, null while in it. */
		leftAt: WorkflowNodeConfig | null;
	} | null>(null);
	const isKept = typed && (!typed.leftAt || typed.leftAt === config);
	const text = isKept ? typed.text : JSON.stringify(config ?? {}, null, 2);
	const { problem } = readConfig(text);

	return (
		<div>
			<Label htmlFor="canvas-node-config-json">Settings as JSON</Label>
			<Textarea
				id="canvas-node-config-json"
				rows={6}
				value={text}
				onChange={(event) => {
					setTyped({ text: event.target.value, leftAt: null });
					const { config: next } = readConfig(event.target.value);
					if (next) onChange(next);
				}}
				onBlur={() =>
					setTyped(isKept && problem ? { text, leftAt: config } : null)
				}
				className="font-mono"
			/>
			{problem ? (
				<Notice tone="error" className="mt-1">
					{problem}
				</Notice>
			) : (
				<p className="mt-1 text-sm text-muted-foreground">
					Use this for advanced fields not covered above.
				</p>
			)}
		</div>
	);
}

export function SelectedNodePanel({
	selectedNode,
	nodes,
	modelCatalog,
	toolCatalog,
	onAddModel,
	edges,
	onChangeSelectedNode,
	onAddEdge,
	onRemoveEdge,
	onRemoveNode,
	onClose,
}: {
	selectedNode: EditorNode;
	nodes: EditorNode[];
	modelCatalog: WorkflowModelOption[];
	toolCatalog: WorkflowToolOption[];
	/** Null when the person may not add a model. */
	onAddModel: ((model: WorkflowModelOption) => void) | null;
	onChangeSelectedNode: (changes: Partial<EditorNode>) => void;
	edges: Array<{ fromNode: string; toNode: string }>;
	onAddEdge: (fromNode: string, toNode: string) => void;
	onRemoveEdge: (edgeKey: string) => void;
	onRemoveNode: (nodeId: string) => void;
	/** Goes back to the settings of the workflow. */
	onClose: () => void;
}) {
	const config = useMemo(
		() => (isRecord(selectedNode.config) ? selectedNode.config : {}),
		[selectedNode.config],
	);
	const selectedToolId = selectedNode.toolIds[0] ?? "";
	const selectedTool =
		toolCatalog.find((tool) => tool.id === selectedToolId) ?? null;
	const inputMapping = isRecord(config.input_mapping)
		? config.input_mapping
		: ({} as WorkflowNodeConfig);
	const outputMapping = isRecord(config.output_mapping)
		? config.output_mapping
		: ({} as WorkflowNodeConfig);
	const workerMembers = nodes
		.filter(
			(node) =>
				node.nodeType === "worker" && node.localId !== selectedNode.localId,
		)
		.map((node) => node.nodeKey);
	const conditionTargets = nodes
		.filter((node) => node.localId !== selectedNode.localId)
		.map((node) => node.nodeKey);
	const supervisorMembers = asStringArray(config.members);
	const isDecisionNode = selectedNode.nodeType === "decision";
	const selectableModels = useMemo(
		() =>
			isDecisionNode
				? getCompatibleDecisionModels(modelCatalog)
				: getFittingWorkerModels(modelCatalog, selectedNode, nodes),
		[isDecisionNode, modelCatalog, nodes, selectedNode],
	);
	const selectedModel = modelCatalog.find(
		(model) => model.id === selectedNode.modelId,
	);
	const describeUnfit = (model: WorkflowModelOption) =>
		describeUnfitNodeModel(model, selectedNode, nodes);
	// A selected model that stopped fitting the node stays in the list.
	const unfitReason =
		selectedModel && !isDecisionNode ? describeUnfit(selectedModel) : null;
	const inputMode =
		typeof config.input_mode === "string" && config.input_mode
			? config.input_mode
			: "image_url";

	const updateConfig = (patch: WorkflowNodeConfig) => {
		onChangeSelectedNode({
			config: {
				...config,
				...patch,
			},
		});
	};

	const toggleSupervisorMember = (memberNodeKey: string) => {
		const members = new Set(supervisorMembers);
		if (members.has(memberNodeKey)) {
			members.delete(memberNodeKey);
		} else {
			members.add(memberNodeKey);
		}
		updateConfig({ members: Array.from(members) });
	};

	const toggleWorkerTool = (toolId: string) => {
		const selectedToolIds = new Set(selectedNode.toolIds);
		if (selectedToolIds.has(toolId)) {
			selectedToolIds.delete(toolId);
		} else {
			selectedToolIds.add(toolId);
		}
		onChangeSelectedNode({ toolIds: Array.from(selectedToolIds) });
	};

	const setToolMapping = (
		type: "input_mapping" | "output_mapping",
		field: string,
		value: string,
	) => {
		const currentMapping = isRecord(config[type])
			? { ...(config[type] as WorkflowNodeConfig) }
			: {};
		if (value.trim().length === 0) {
			delete currentMapping[field];
		} else {
			currentMapping[field] = value;
		}
		updateConfig({ [type]: currentMapping });
	};

	const renderToolMappingRows = (
		mappingType: "input_mapping" | "output_mapping",
		fields: string[],
		fallbackHint: string,
	) => {
		if (fields.length === 0) {
			return (
				<p className="text-sm text-muted-foreground">
					No schema fields found. Use raw config JSON if needed.
				</p>
			);
		}

		return fields.map((field) => {
			const currentValue =
				typeof (mappingType === "input_mapping"
					? inputMapping[field]
					: outputMapping[field]) === "string"
					? String(
							mappingType === "input_mapping"
								? inputMapping[field]
								: outputMapping[field],
						)
					: "";

			return (
				<div key={`${mappingType}-${field}`}>
					<Label htmlFor={`canvas-node-${mappingType}-${field}`}>{field}</Label>
					<Input
						id={`canvas-node-${mappingType}-${field}`}
						value={currentValue}
						onChange={(event) =>
							setToolMapping(mappingType, field, event.target.value)
						}
						placeholder={fallbackHint}
					/>
				</div>
			);
		});
	};

	return (
		<div className="space-y-4">
			<div className="flex items-center gap-2">
				<NodeTypeIcon
					nodeType={selectedNode.nodeType}
					className="text-muted-foreground"
				/>
				<h3 className="min-w-0 flex-1 truncate font-semibold">
					{selectedNode.nodeKey || nodeTypeLabel(selectedNode.nodeType)}
				</h3>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Back to the workflow"
					onClick={onClose}
				>
					<X />
				</Button>
			</div>
			<NodeName
				key={selectedNode.localId}
				node={selectedNode}
				nodes={nodes}
				onRename={(nodeKey) => onChangeSelectedNode({ nodeKey })}
			/>
			<div>
				<Label htmlFor="canvas-node-node-type">Type</Label>
				<Select
					value={selectedNode.nodeType}
					onValueChange={(value) => onChangeSelectedNode({ nodeType: value })}
				>
					<SelectTrigger id="canvas-node-node-type">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{nodeTypes.map(({ type, label }) => (
							<SelectItem key={type} value={type}>
								{label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{selectedNode.nodeType === "condition" ? null : (
				<NodeConnections
					node={selectedNode}
					nodes={nodes}
					edges={edges}
					onAddEdge={onAddEdge}
					onRemoveEdge={onRemoveEdge}
				/>
			)}

			<div className="grid grid-cols-2 gap-2">
				<div>
					<Label htmlFor="canvas-node-input-key">Input key</Label>
					<Input
						id="canvas-node-input-key"
						value={selectedNode.inputKey ?? ""}
						onChange={(event) =>
							onChangeSelectedNode({
								inputKey:
									event.target.value.length > 0 ? event.target.value : null,
							})
						}
						placeholder="temp_url"
					/>
				</div>
				<div>
					<Label htmlFor="canvas-node-output-key">Output key</Label>
					<Input
						id="canvas-node-output-key"
						value={selectedNode.outputKey ?? ""}
						onChange={(event) =>
							onChangeSelectedNode({
								outputKey:
									event.target.value.length > 0 ? event.target.value : null,
							})
						}
						placeholder="result"
					/>
				</div>
			</div>

			{selectedNode.nodeType === "worker" ||
			selectedNode.nodeType === "supervisor" ||
			isDecisionNode ? (
				<div>
					<Label htmlFor="canvas-node-model">Model</Label>
					<Select
						value={selectedNode.modelId ?? "__none"}
						onValueChange={(value) =>
							onChangeSelectedNode({
								modelId: value === "__none" ? null : value,
							})
						}
					>
						<SelectTrigger id="canvas-node-model">
							<SelectValue
								placeholder={
									isDecisionNode ? "Select decision model" : "Select model"
								}
							/>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="__none">No model</SelectItem>
							{selectableModels.map((model) => (
								<SelectItem key={model.id} value={model.id}>
									{model.label}
								</SelectItem>
							))}
							{selectedModel && unfitReason ? (
								<SelectItem value={selectedModel.id}>
									{selectedModel.label}
								</SelectItem>
							) : null}
						</SelectContent>
					</Select>
					{isDecisionNode && selectableModels.length === 0 ? (
						<p className="mt-1 text-sm text-muted-foreground">
							No decision models are in the catalog yet.
						</p>
					) : null}
					{isDecisionNode &&
					selectedModel &&
					isJevDecisionModel(selectedModel) ? (
						<JevGuidance readsImage={inputMode === "image_url"} />
					) : null}
					{selectedModel && unfitReason ? (
						<p className="mt-1 text-sm">
							{selectedModel.label} {unfitReason}
						</p>
					) : null}
					{selectedModel ? <OpenRouterHosts model={selectedModel} /> : null}
					{isDecisionNode || !onAddModel ? null : (
						<AddOpenRouterModel
							key={selectedNode.localId}
							describeUnfit={describeUnfit}
							onAdded={onAddModel}
						/>
					)}
				</div>
			) : null}

			{isDecisionNode ? (
				<div className="space-y-3 border-t pt-4">
					<h4 className="text-sm font-semibold">Decision</h4>
					<div>
						<Label htmlFor="canvas-node-input-mode">Input mode</Label>
						<Select
							value={inputMode}
							onValueChange={(value) => updateConfig({ input_mode: value })}
						>
							<SelectTrigger id="canvas-node-input-mode">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="image_url">image_url</SelectItem>
								<SelectItem value="text">text</SelectItem>
								<SelectItem value="json">json</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div>
						<Label htmlFor="canvas-node-decision-input-prompt">
							Input prompt (optional)
						</Label>
						<Textarea
							id="canvas-node-decision-input-prompt"
							rows={2}
							value={
								typeof config.input_prompt === "string"
									? config.input_prompt
									: ""
							}
							onChange={(event) =>
								updateConfig({ input_prompt: event.target.value })
							}
						/>
					</div>
					<DecisionQuestionsEditor
						questions={readDecisionQuestions(config.questions)}
						onChange={(questions) => updateConfig({ questions })}
					/>
					<p className="text-sm text-muted-foreground">
						Answers are written to the output key, keyed by question name.
					</p>
				</div>
			) : null}

			{selectedNode.nodeType === "worker" ? (
				<div className="space-y-3 border-t pt-4">
					<h4 className="text-sm font-semibold">Worker</h4>
					<div>
						<Label htmlFor="canvas-node-system-message">System message</Label>
						<Textarea
							id="canvas-node-system-message"
							rows={4}
							value={
								typeof config.system_message === "string"
									? config.system_message
									: ""
							}
							onChange={(event) =>
								updateConfig({ system_message: event.target.value })
							}
						/>
					</div>
					<div>
						<Label htmlFor="canvas-node-max-iterations">Max iterations</Label>
						<Input
							id="canvas-node-max-iterations"
							type="number"
							min={1}
							max={MAX_NODE_ITERATIONS}
							value={
								typeof config.max_iterations === "number"
									? Math.max(1, Math.round(config.max_iterations))
									: 3
							}
							onChange={(event) =>
								updateConfig({
									max_iterations: Math.min(
										MAX_NODE_ITERATIONS,
										Math.max(1, Math.round(Number(event.target.value) || 1)),
									),
								})
							}
						/>
					</div>
					<div className="space-y-2">
						<h4 className="text-sm font-semibold">Assigned tools</h4>
						{toolCatalog.length === 0 ? (
							<p className="text-sm text-muted-foreground">
								No tools available yet.
							</p>
						) : (
							<div className="space-y-1">
								{toolCatalog.map((tool) => {
									const selected = selectedNode.toolIds.includes(tool.id);
									return (
										<Toggle
											key={tool.id}
											pressed={selected}
											onPressedChange={() => toggleWorkerTool(tool.id)}
											className="w-full flex-col items-start gap-0 py-1.5 text-left"
										>
											{tool.name}
											<span className="line-clamp-2 font-normal text-muted-foreground">
												{tool.description}
											</span>
										</Toggle>
									);
								})}
							</div>
						)}
						<p className="text-sm text-muted-foreground">
							Workers can use one or more tools during agent execution. Max
							iterations also limits how many tool calls a worker makes.
						</p>
					</div>
				</div>
			) : null}

			{selectedNode.nodeType === "supervisor" ? (
				<div className="space-y-3 border-t pt-4">
					<h4 className="text-sm font-semibold">Workers</h4>
					{workerMembers.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							Add worker nodes, then choose them here.
						</p>
					) : (
						workerMembers.map((memberNodeKey) => {
							const isSelected = supervisorMembers.includes(memberNodeKey);
							return (
								<Toggle
									key={memberNodeKey}
									pressed={isSelected}
									onPressedChange={() => toggleSupervisorMember(memberNodeKey)}
									className="w-full justify-start"
								>
									{memberNodeKey}
								</Toggle>
							);
						})
					)}
				</div>
			) : null}

			{selectedNode.nodeType === "condition" ? (
				<div className="space-y-3 border-t pt-4">
					<h4 className="text-sm font-semibold">Condition</h4>
					<div>
						<Label htmlFor="canvas-node-condition-source-key">Source key</Label>
						<Input
							id="canvas-node-condition-source-key"
							value={
								typeof config.source_key === "string" ? config.source_key : ""
							}
							onChange={(event) =>
								updateConfig({ source_key: event.target.value })
							}
							placeholder="ocr_text"
						/>
					</div>
					<div>
						<Label htmlFor="canvas-node-condition-source-path">
							Source path (optional)
						</Label>
						<Input
							id="canvas-node-condition-source-path"
							value={
								typeof config.source_path === "string" ? config.source_path : ""
							}
							onChange={(event) =>
								updateConfig({ source_path: event.target.value })
							}
							placeholder="doc_type.choice"
						/>
					</div>
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
						<div>
							<Label htmlFor="canvas-node-operator">Operator</Label>
							<Select
								value={
									typeof config.operator === "string"
										? config.operator
										: "contains"
								}
								onValueChange={(value) => updateConfig({ operator: value })}
							>
								<SelectTrigger id="canvas-node-operator">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="contains">contains</SelectItem>
									<SelectItem value="equals">equals</SelectItem>
									<SelectItem value="gt">gt (&gt;)</SelectItem>
									<SelectItem value="gte">gte (&ge;)</SelectItem>
									<SelectItem value="lt">lt (&lt;)</SelectItem>
									<SelectItem value="lte">lte (&le;)</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div>
							<Label htmlFor="canvas-node-case-sensitive">Case sensitive</Label>
							<Select
								value={config.case_sensitive ? "true" : "false"}
								onValueChange={(value) =>
									updateConfig({ case_sensitive: value === "true" })
								}
							>
								<SelectTrigger id="canvas-node-case-sensitive">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="false">false</SelectItem>
									<SelectItem value="true">true</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>
					<div>
						<Label htmlFor="canvas-node-condition-value">Compare value</Label>
						<Input
							id="canvas-node-condition-value"
							value={typeof config.value === "string" ? config.value : ""}
							onChange={(event) => updateConfig({ value: event.target.value })}
							placeholder={
								["gt", "gte", "lt", "lte"].includes(String(config.operator))
									? "0.8"
									: "URGENT"
							}
						/>
					</div>
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
						<div>
							<Label htmlFor="canvas-node-true-target">When true, go to</Label>
							<Select
								value={
									typeof config.true_target === "string" &&
									config.true_target.trim().length > 0
										? config.true_target
										: "__none"
								}
								onValueChange={(value) =>
									updateConfig({
										true_target: value === "__none" ? "" : value,
									})
								}
							>
								<SelectTrigger id="canvas-node-true-target">
									<SelectValue placeholder="Choose target" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="__none">Unset</SelectItem>
									<SelectItem value="END">End</SelectItem>
									{conditionTargets.map((nodeKey) => (
										<SelectItem key={`true-${nodeKey}`} value={nodeKey}>
											{nodeKey}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div>
							<Label htmlFor="canvas-node-false-target">
								When false, go to
							</Label>
							<Select
								value={
									typeof config.false_target === "string" &&
									config.false_target.trim().length > 0
										? config.false_target
										: "__none"
								}
								onValueChange={(value) =>
									updateConfig({
										false_target: value === "__none" ? "" : value,
									})
								}
							>
								<SelectTrigger id="canvas-node-false-target">
									<SelectValue placeholder="Choose target" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="__none">Unset</SelectItem>
									<SelectItem value="END">End</SelectItem>
									{conditionTargets.map((nodeKey) => (
										<SelectItem key={`false-${nodeKey}`} value={nodeKey}>
											{nodeKey}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
					<p className="text-sm text-muted-foreground">
						If you set an output key above, this node stores the boolean match
						result there.
					</p>
				</div>
			) : null}

			{selectedNode.nodeType === "tool" ? (
				<div className="space-y-3 border-t pt-4">
					<h4 className="text-sm font-semibold">Tool</h4>
					<div>
						<Label htmlFor="canvas-node-tool">Tool</Label>
						<Select
							value={selectedToolId || "__none"}
							onValueChange={(value) =>
								onChangeSelectedNode({
									toolIds: value === "__none" ? [] : [value],
								})
							}
						>
							<SelectTrigger id="canvas-node-tool">
								<SelectValue placeholder="Select tool" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="__none">No tool</SelectItem>
								{toolCatalog.map((tool) => (
									<SelectItem key={tool.id} value={tool.id}>
										{tool.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					{selectedTool ? (
						<>
							<p className="text-sm text-secondary-foreground">
								{selectedTool.description}
							</p>

							<div className="space-y-2">
								<h4 className="text-sm font-semibold">Input mapping</h4>
								{renderToolMappingRows(
									"input_mapping",
									selectedTool.inputFields,
									"state_key or _const:value",
								)}
							</div>

							<div className="space-y-2">
								<h4 className="text-sm font-semibold">Output mapping</h4>
								{renderToolMappingRows(
									"output_mapping",
									selectedTool.outputFields,
									"state_key",
								)}
							</div>

							<Disclosure title="Input and output schemas">
								<div>
									<p className="mb-1 text-sm">Input schema</p>
									<pre className="max-h-32 overflow-auto rounded-md bg-muted p-2 font-mono text-xs">
										{JSON.stringify(selectedTool.inputSchema ?? {}, null, 2)}
									</pre>
								</div>
								<div>
									<p className="mb-1 text-sm">Output schema</p>
									<pre className="max-h-32 overflow-auto rounded-md bg-muted p-2 font-mono text-xs">
										{JSON.stringify(selectedTool.outputSchema ?? {}, null, 2)}
									</pre>
								</div>
							</Disclosure>
						</>
					) : (
						<p className="text-sm text-muted-foreground">
							Select a tool to view its input/output contract.
						</p>
					)}
				</div>
			) : null}

			<div className="border-t pt-4">
				<Disclosure title="Advanced">
					<SettingsAsJSON
						key={selectedNode.localId}
						config={selectedNode.config}
						onChange={(config) => onChangeSelectedNode({ config })}
					/>

					<div className="grid grid-cols-2 gap-2">
						<div>
							<Label htmlFor="canvas-node-x">X</Label>
							<Input
								id="canvas-node-x"
								type="number"
								value={Math.round(selectedNode.x)}
								onChange={(event) =>
									onChangeSelectedNode({ x: Number(event.target.value) || 0 })
								}
							/>
						</div>
						<div>
							<Label htmlFor="canvas-node-y">Y</Label>
							<Input
								id="canvas-node-y"
								type="number"
								value={Math.round(selectedNode.y)}
								onChange={(event) =>
									onChangeSelectedNode({ y: Number(event.target.value) || 0 })
								}
							/>
						</div>
					</div>
				</Disclosure>
			</div>

			<div className="border-t pt-4">
				<Button
					variant="outline"
					onClick={() => onRemoveNode(selectedNode.localId)}
				>
					<Trash2 />
					Delete node
				</Button>
			</div>
		</div>
	);
}
