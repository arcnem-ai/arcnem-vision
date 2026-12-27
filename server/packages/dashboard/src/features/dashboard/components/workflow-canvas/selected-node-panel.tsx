import {
	describeUnfitModel,
	getCompatibleDecisionModels,
	getFittingWorkerModels,
	getModelNeeds,
	isJevDecisionModel,
} from "@arcnem-vision/shared";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import type {
	WorkflowModelOption,
	WorkflowNodeConfig,
	WorkflowToolOption,
} from "@/features/dashboard/types";
import {
	DecisionQuestionsEditor,
	readDecisionQuestions,
} from "./decision-questions-editor";
import { JevGuidance } from "./jev-guidance";
import { AddOpenRouterModel, OpenRouterHosts } from "./openrouter-models";
import type { EditorNode } from "./shared";

function isRecord(value: unknown): value is WorkflowNodeConfig {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asStringArray(value: unknown) {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function SelectedNodePanel({
	selectedNode,
	nodes,
	modelCatalog,
	toolCatalog,
	onAddModel,
	onChangeSelectedNode,
	onAddEdgeToEnd,
}: {
	selectedNode: EditorNode;
	nodes: EditorNode[];
	modelCatalog: WorkflowModelOption[];
	toolCatalog: WorkflowToolOption[];
	/** Null when the person may not add a model. */
	onAddModel: ((model: WorkflowModelOption) => void) | null;
	onChangeSelectedNode: (changes: Partial<EditorNode>) => void;
	onAddEdgeToEnd: (fromNode: string) => void;
}) {
	const [rawConfigText, setRawConfigText] = useState("");
	const [rawConfigError, setRawConfigError] = useState<string | null>(null);

	useEffect(() => {
		setRawConfigText(JSON.stringify(selectedNode.config ?? {}, null, 2));
		setRawConfigError(null);
	}, [selectedNode.config]);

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
		describeUnfitModel(model, getModelNeeds(selectedNode, nodes));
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

	const saveRawConfig = (value: string) => {
		setRawConfigText(value);
		try {
			const parsed = JSON.parse(value);
			if (!isRecord(parsed)) {
				setRawConfigError("Config JSON must be an object.");
				return;
			}
			onChangeSelectedNode({ config: parsed });
			setRawConfigError(null);
		} catch {
			setRawConfigError("Config JSON is invalid.");
		}
	};

	const renderToolMappingRows = (
		mappingType: "input_mapping" | "output_mapping",
		fields: string[],
		fallbackHint: string,
	) => {
		if (fields.length === 0) {
			return (
				<p className="text-xs text-slate-500">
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
				<div key={`${mappingType}-${field}`} className="space-y-1">
					<p className="text-xs font-medium text-slate-700">{field}</p>
					<Input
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
		<div className="space-y-3">
			<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
				Selected node
			</p>
			<div>
				<label
					htmlFor="canvas-node-key"
					className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
				>
					Node key
				</label>
				<Input
					id="canvas-node-key"
					value={selectedNode.nodeKey}
					onChange={(event) =>
						onChangeSelectedNode({ nodeKey: event.target.value })
					}
				/>
			</div>
			<div>
				<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
					Node type
				</p>
				<Select
					value={selectedNode.nodeType}
					onValueChange={(value) => onChangeSelectedNode({ nodeType: value })}
				>
					<SelectTrigger>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="worker">worker</SelectItem>
						<SelectItem value="supervisor">supervisor</SelectItem>
						<SelectItem value="condition">condition</SelectItem>
						<SelectItem value="tool">tool</SelectItem>
						<SelectItem value="decision">decision</SelectItem>
					</SelectContent>
				</Select>
			</div>

			<div className="grid grid-cols-2 gap-2">
				<div>
					<label
						htmlFor="canvas-node-input-key"
						className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
					>
						Input key
					</label>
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
					<label
						htmlFor="canvas-node-output-key"
						className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
					>
						Output key
					</label>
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
					<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
						Model
					</p>
					<Select
						value={selectedNode.modelId ?? "__none"}
						onValueChange={(value) =>
							onChangeSelectedNode({
								modelId: value === "__none" ? null : value,
							})
						}
					>
						<SelectTrigger>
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
						<p className="mt-1 text-[11px] text-slate-500">
							No decision models are in the catalog yet.
						</p>
					) : null}
					{isDecisionNode &&
					selectedModel &&
					isJevDecisionModel(selectedModel) ? (
						<JevGuidance readsImage={inputMode === "image_url"} />
					) : null}
					{selectedModel && unfitReason ? (
						<p className="mt-1 text-[11px] text-rose-700">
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
				<div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
					<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
						Decision config
					</p>
					<div>
						<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
							Input mode
						</p>
						<Select
							value={inputMode}
							onValueChange={(value) => updateConfig({ input_mode: value })}
						>
							<SelectTrigger className="w-full min-w-0">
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
						<label
							htmlFor="canvas-node-decision-input-prompt"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							Input prompt (optional)
						</label>
						<textarea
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
							className="w-full rounded-md border border-slate-900/15 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-slate-900/40 focus:ring-2 focus:ring-sky-200"
						/>
					</div>
					<DecisionQuestionsEditor
						questions={readDecisionQuestions(config.questions)}
						onChange={(questions) => updateConfig({ questions })}
					/>
					<p className="text-[11px] text-slate-500">
						Answers are written to the output key, keyed by question name.
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => onAddEdgeToEnd(selectedNode.nodeKey)}
					>
						Add edge to END
					</Button>
				</div>
			) : null}

			{selectedNode.nodeType === "worker" ? (
				<div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
					<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
						Worker config
					</p>
					<div>
						<label
							htmlFor="canvas-node-system-message"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							System message
						</label>
						<textarea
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
							className="w-full rounded-md border border-slate-900/15 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-slate-900/40 focus:ring-2 focus:ring-sky-200"
						/>
					</div>
					<div>
						<label
							htmlFor="canvas-node-max-iterations"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							Max iterations
						</label>
						<Input
							id="canvas-node-max-iterations"
							type="number"
							value={
								typeof config.max_iterations === "number"
									? Math.max(1, Math.round(config.max_iterations))
									: 3
							}
							onChange={(event) =>
								updateConfig({
									max_iterations: Math.max(
										1,
										Math.round(Number(event.target.value) || 1),
									),
								})
							}
						/>
					</div>
					<div className="space-y-2">
						<p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
							Assigned tools
						</p>
						{toolCatalog.length === 0 ? (
							<p className="text-xs text-slate-500">No tools available yet.</p>
						) : (
							<div className="space-y-1">
								{toolCatalog.map((tool) => {
									const selected = selectedNode.toolIds.includes(tool.id);
									return (
										<button
											key={tool.id}
											type="button"
											onClick={() => toggleWorkerTool(tool.id)}
											className={`w-full rounded-md border px-2 py-1 text-left text-sm transition ${
												selected
													? "border-amber-300 bg-amber-50 text-amber-900"
													: "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
											}`}
										>
											<p className="font-medium">{tool.name}</p>
											<p className="line-clamp-2 text-[11px] text-slate-500">
												{tool.description}
											</p>
										</button>
									);
								})}
							</div>
						)}
						<p className="text-[11px] text-slate-500">
							Workers can use one or more tools during agent execution.
						</p>
					</div>
				</div>
			) : null}

			{selectedNode.nodeType === "supervisor" ? (
				<div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
					<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
						Supervisor members
					</p>
					{workerMembers.length === 0 ? (
						<p className="text-xs text-slate-500">
							Add worker nodes, then select them as members.
						</p>
					) : (
						workerMembers.map((memberNodeKey) => {
							const isSelected = supervisorMembers.includes(memberNodeKey);
							return (
								<button
									key={memberNodeKey}
									type="button"
									onClick={() => toggleSupervisorMember(memberNodeKey)}
									className={`w-full rounded-md border px-2 py-1 text-left text-sm transition ${
										isSelected
											? "border-sky-300 bg-sky-50 text-sky-900"
											: "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
									}`}
								>
									{memberNodeKey}
								</button>
							);
						})
					)}
					<Button
						type="button"
						variant="outline"
						onClick={() => onAddEdgeToEnd(selectedNode.nodeKey)}
					>
						Add edge to END
					</Button>
				</div>
			) : null}

			{selectedNode.nodeType === "condition" ? (
				<div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
					<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
						Condition config
					</p>
					<div>
						<label
							htmlFor="canvas-node-condition-source-key"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							Source key
						</label>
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
						<label
							htmlFor="canvas-node-condition-source-path"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							Source path (optional)
						</label>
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
							<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
								Operator
							</p>
							<Select
								value={
									typeof config.operator === "string"
										? config.operator
										: "contains"
								}
								onValueChange={(value) => updateConfig({ operator: value })}
							>
								<SelectTrigger className="w-full min-w-0">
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
							<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
								Case sensitive
							</p>
							<Select
								value={config.case_sensitive ? "true" : "false"}
								onValueChange={(value) =>
									updateConfig({ case_sensitive: value === "true" })
								}
							>
								<SelectTrigger className="w-full min-w-0">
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
						<label
							htmlFor="canvas-node-condition-value"
							className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
						>
							Compare value
						</label>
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
							<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
								True target
							</p>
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
								<SelectTrigger className="w-full min-w-0">
									<SelectValue placeholder="Choose target" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="__none">Unset</SelectItem>
									<SelectItem value="END">END</SelectItem>
									{conditionTargets.map((nodeKey) => (
										<SelectItem key={`true-${nodeKey}`} value={nodeKey}>
											{nodeKey}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div>
							<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
								False target
							</p>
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
								<SelectTrigger className="w-full min-w-0">
									<SelectValue placeholder="Choose target" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="__none">Unset</SelectItem>
									<SelectItem value="END">END</SelectItem>
									{conditionTargets.map((nodeKey) => (
										<SelectItem key={`false-${nodeKey}`} value={nodeKey}>
											{nodeKey}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
					<p className="text-[11px] text-slate-500">
						If you set an output key above, this node stores the boolean match
						result there.
					</p>
				</div>
			) : null}

			{selectedNode.nodeType === "tool" ? (
				<div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
					<p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
						Tool config
					</p>
					<div>
						<p className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600">
							Tool
						</p>
						<Select
							value={selectedToolId || "__none"}
							onValueChange={(value) =>
								onChangeSelectedNode({
									toolIds: value === "__none" ? [] : [value],
								})
							}
						>
							<SelectTrigger>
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
							<p className="text-xs text-slate-600">
								{selectedTool.description}
							</p>

							<div className="space-y-2">
								<p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
									Input Mapping
								</p>
								{renderToolMappingRows(
									"input_mapping",
									selectedTool.inputFields,
									"state_key or _const:value",
								)}
							</div>

							<div className="space-y-2">
								<p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
									Output Mapping
								</p>
								{renderToolMappingRows(
									"output_mapping",
									selectedTool.outputFields,
									"state_key",
								)}
							</div>

							<div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-2">
								<p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
									Tool IO Schemas
								</p>
								<div>
									<p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
										Input schema
									</p>
									<pre className="max-h-32 overflow-auto rounded bg-white p-2 text-[11px] text-slate-700">
										{JSON.stringify(selectedTool.inputSchema ?? {}, null, 2)}
									</pre>
								</div>
								<div>
									<p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
										Output schema
									</p>
									<pre className="max-h-32 overflow-auto rounded bg-white p-2 text-[11px] text-slate-700">
										{JSON.stringify(selectedTool.outputSchema ?? {}, null, 2)}
									</pre>
								</div>
							</div>
						</>
					) : (
						<p className="text-xs text-slate-500">
							Select a tool to view its input/output contract.
						</p>
					)}
					<Button
						type="button"
						variant="outline"
						onClick={() => onAddEdgeToEnd(selectedNode.nodeKey)}
					>
						Add edge to END
					</Button>
				</div>
			) : null}

			{selectedNode.nodeType === "worker" ? (
				<Button
					type="button"
					variant="outline"
					onClick={() => onAddEdgeToEnd(selectedNode.nodeKey)}
				>
					Add edge to END
				</Button>
			) : null}

			<div>
				<label
					htmlFor="canvas-node-config-json"
					className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
				>
					Advanced config JSON
				</label>
				<textarea
					id="canvas-node-config-json"
					rows={6}
					value={rawConfigText}
					onChange={(event) => saveRawConfig(event.target.value)}
					className="w-full rounded-md border border-slate-900/15 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none transition focus:border-slate-900/40 focus:ring-2 focus:ring-sky-200"
				/>
				{rawConfigError ? (
					<p className="mt-1 text-xs text-rose-600">{rawConfigError}</p>
				) : (
					<p className="mt-1 text-xs text-slate-500">
						Use this for advanced fields not covered above.
					</p>
				)}
			</div>

			<div className="grid grid-cols-2 gap-2">
				<div>
					<label
						htmlFor="canvas-node-x"
						className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
					>
						X
					</label>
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
					<label
						htmlFor="canvas-node-y"
						className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600"
					>
						Y
					</label>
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
		</div>
	);
}
