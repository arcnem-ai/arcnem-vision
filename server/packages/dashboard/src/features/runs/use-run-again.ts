import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { runDocumentWorkflow } from "@/features/documents/server/document-mutations";
import { errorMessage } from "@/lib/utils";

/** Runs a workflow on its picture again, and knows which runs asked for it. */
export function useRunAgain() {
	const startWorkflow = useServerFn(runDocumentWorkflow);
	const [askedRunIds, setAskedRunIds] = useState<ReadonlySet<string>>(
		new Set(),
	);

	const runAgain = async (run: {
		runId: string;
		workflowId: string;
		documentId: string;
	}) => {
		setAskedRunIds((current) => new Set(current).add(run.runId));
		try {
			await startWorkflow({
				data: { documentId: run.documentId, workflowId: run.workflowId },
			});
			return true;
		} catch (error) {
			setAskedRunIds((current) => {
				const next = new Set(current);
				next.delete(run.runId);
				return next;
			});
			toast.error(errorMessage(error, "The workflow could not start."));
			return false;
		}
	};

	return { askedRunIds, runAgain };
}
