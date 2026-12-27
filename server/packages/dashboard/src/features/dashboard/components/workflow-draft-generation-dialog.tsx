import { Loader2, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";

const MIN_WORKFLOW_DESCRIPTION_LENGTH = 10;

export function WorkflowDraftGenerationDialog({
	isOpen,
	isGenerating,
	onClose,
	onGenerateDraft,
}: {
	isOpen: boolean;
	isGenerating: boolean;
	onClose: () => void;
	onGenerateDraft: (workflowDescription: string) => Promise<void>;
}) {
	const [workflowDescription, setWorkflowDescription] = useState("");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	useEffect(() => {
		if (!isOpen) {
			setWorkflowDescription("");
			setErrorMessage(null);
		}
	}, [isOpen]);

	const submitDraftGeneration = () => {
		const trimmedDescription = workflowDescription.trim();
		if (trimmedDescription.length < MIN_WORKFLOW_DESCRIPTION_LENGTH) {
			setErrorMessage(
				"Describe the workflow in a little more detail so the graph can be generated reliably.",
			);
			return;
		}

		setErrorMessage(null);
		void onGenerateDraft(trimmedDescription)
			.then(() => {
				onClose();
			})
			.catch((error) => {
				setErrorMessage(
					error instanceof Error
						? error.message
						: "Failed to generate workflow draft.",
				);
			});
	};

	return (
		<Dialog
			open={isOpen}
			onClose={onClose}
			busy={isGenerating}
			title="Generate a workflow with AI"
			description="The draft opens in the editor. Nothing is saved until you save it."
			className="max-w-2xl"
		>
			<DialogBody className="space-y-4">
				{errorMessage ? <Notice tone="error">{errorMessage}</Notice> : null}
				<div>
					<Label htmlFor="workflow-ai-description">
						What should the workflow do?
					</Label>
					<Textarea
						id="workflow-ai-description"
						value={workflowDescription}
						onChange={(event) => setWorkflowDescription(event.target.value)}
						disabled={isGenerating}
						rows={8}
						placeholder="Example: Run OCR on the uploaded document. If the extracted text contains INVOICE, send it to a billing reviewer. Otherwise send it to an operations reviewer. Save the final summary at the end."
					/>
				</div>
			</DialogBody>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={isGenerating}>
					Cancel
				</Button>
				<Button onClick={submitDraftGeneration} disabled={isGenerating}>
					{isGenerating ? <Loader2 className="animate-spin" /> : <Sparkles />}
					{isGenerating ? "Drafting..." : "Generate draft"}
				</Button>
			</DialogFooter>
		</Dialog>
	);
}
