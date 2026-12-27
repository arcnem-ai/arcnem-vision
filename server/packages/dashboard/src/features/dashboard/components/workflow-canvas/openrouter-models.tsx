import type { WorkflowModelOption } from "@arcnem-vision/shared";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { addOpenRouterModel } from "@/features/dashboard/server-fns";
import type { StatusMessage } from "@/features/dashboard/types";

/** Adds one OpenRouter model to the catalog, with what OpenRouter says it can do. */
export function AddOpenRouterModel({
	describeUnfit,
	onAdded,
}: {
	/** Says why a model does not fit the selected node, or null when it does. */
	describeUnfit: (model: WorkflowModelOption) => string | null;
	onAdded: (model: WorkflowModelOption) => void;
}) {
	const addModel = useServerFn(addOpenRouterModel);
	const [isOpen, setIsOpen] = useState(false);
	const [modelId, setModelId] = useState("");
	const [isAdding, setIsAdding] = useState(false);
	const [message, setMessage] = useState<StatusMessage | null>(null);

	const add = async () => {
		setIsAdding(true);
		setMessage(null);
		try {
			const added = await addModel({ data: { modelId } });
			const model: WorkflowModelOption = {
				id: added.id,
				provider: "OPENROUTER",
				name: added.name,
				type: "chat",
				label: `OPENROUTER / ${added.name}`,
				decisionAdapter: null,
				openRouter: added.openRouter,
			};
			onAdded(model);
			setModelId("");
			const unfit = describeUnfit(model);
			setMessage(
				unfit
					? {
							tone: "error",
							text: `Added ${added.name}, but this node cannot use it: it ${unfit}`,
						}
					: {
							tone: "success",
							text: `Added ${added.name}. Select it in the list above.`,
						},
			);
		} catch (error) {
			setMessage({
				tone: "error",
				text: error instanceof Error ? error.message : "Failed to add model.",
			});
		} finally {
			setIsAdding(false);
		}
	};

	if (!isOpen) {
		return (
			<button
				type="button"
				className="mt-2 rounded-sm text-sm font-medium underline underline-offset-4"
				onClick={() => setIsOpen(true)}
			>
				Add a model from OpenRouter
			</button>
		);
	}

	return (
		<form
			className="mt-2 space-y-2 rounded-md border p-3"
			onSubmit={(event) => {
				event.preventDefault();
				void add();
			}}
		>
			<Label htmlFor="canvas-openrouter-model">Model ID on OpenRouter</Label>
			<div className="flex gap-2">
				<Input
					id="canvas-openrouter-model"
					value={modelId}
					onChange={(event) => setModelId(event.target.value)}
					placeholder="mistralai/mistral-5-flash"
				/>
				<Button
					type="submit"
					variant="outline"
					disabled={isAdding || !modelId.trim()}
				>
					{isAdding ? "Adding..." : "Add"}
				</Button>
			</div>
			<p className="text-sm text-muted-foreground">
				Adding a model again updates what it can do.
			</p>
			{message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
		</form>
	);
}

/** Who can see a node's input when it runs on an OpenRouter model. */
export function OpenRouterHosts({ model }: { model: WorkflowModelOption }) {
	if (!model.openRouter) return null;
	const { hosts } = model.openRouter;
	const names = (keeps: boolean) =>
		[
			...new Set(
				hosts
					.filter((host) => host.safety_retention === keeps)
					.map((host) => host.name),
			),
		].join(", ");
	const others = names(false);
	const keeping = names(true);
	return (
		<div className="mt-2 space-y-1 text-sm text-secondary-foreground">
			<p>
				OpenRouter sees this node's input and passes it to one of the model's
				hosts{others ? `: ${others}` : ""}.
			</p>
			{keeping ? (
				<p>
					These hosts may keep a request for a time to check for abuse:{" "}
					{keeping}.
				</p>
			) : null}
		</div>
	);
}
