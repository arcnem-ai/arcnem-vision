import {
	type FailingWorkflow,
	MAX_RUNS_AGAIN,
	type RunFailedAgainResponse,
} from "@arcnem-vision/shared";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { runFailedAgain } from "@/features/overview/server/overview-data";
import { exactTime } from "@/lib/time";
import { cn, errorMessage, plural } from "@/lib/utils";

function RunAgainDialog({
	workflow,
	onClose,
	onStarted,
}: {
	workflow: FailingWorkflow;
	onClose: () => void;
	onStarted: () => void;
}) {
	const startRuns = useServerFn(runFailedAgain);
	const fieldId = useId();
	const { canRunAgainCount } = workflow;
	const most = Math.min(canRunAgainCount, MAX_RUNS_AGAIN);
	const [text, setText] = useState(String(workflow.tryOneFirst ? 1 : most));
	const [isStarting, setIsStarting] = useState(false);
	const count = Number(text);
	const isValid = Number.isInteger(count) && count >= 1 && count <= most;

	const start = async () => {
		setIsStarting(true);
		try {
			const { queued }: RunFailedAgainResponse = await startRuns({
				data: { workflowId: workflow.workflowId, count },
			});
			toast.success(
				queued > 0
					? `${plural(queued, "picture")} will be read again`
					: "No failed run is left to run again",
			);
			onStarted();
			onClose();
		} catch (error) {
			toast.error(errorMessage(error, "The runs could not start."));
			setIsStarting(false);
		}
	};

	return (
		<Dialog
			open
			onClose={onClose}
			title="Run the failed runs again"
			description={workflow.workflowName}
			busy={isStarting}
			className="max-w-md"
		>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					if (isValid) void start();
				}}
			>
				<DialogBody className="space-y-4">
					<div>
						<Label htmlFor={fieldId}>How many, the newest first</Label>
						<Input
							id={fieldId}
							type="number"
							inputMode="numeric"
							min={1}
							max={most}
							required
							value={text}
							disabled={isStarting}
							className="w-28"
							onChange={(event) => setText(event.target.value)}
						/>
					</div>
					<p>
						{plural(canRunAgainCount, "picture")} can be read again. Each one is
						a new run and costs as much as one. A few run at a time.
					</p>
					{workflow.tryOneFirst && most > 1 ? (
						<p>
							One run shows whether the fix worked. The rest can run again after
							it.
						</p>
					) : null}
					{workflow.isFailing && workflow.runCount !== canRunAgainCount ? (
						<p className="text-sm text-muted-foreground">
							A failed run is left out when its picture has a newer run or is
							gone, or when it read more than one picture.
						</p>
					) : null}
				</DialogBody>
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						disabled={isStarting}
						onClick={onClose}
					>
						Cancel
					</Button>
					<Button type="submit" disabled={!isValid || isStarting}>
						{isStarting
							? "Starting..."
							: isValid
								? `Run ${count} again`
								: "Run again"}
					</Button>
				</DialogFooter>
			</form>
		</Dialog>
	);
}

/**
 * The workflows that fail every time: since when, why and what to do. One that
 * works again keeps a calm line while failed runs are left to run again.
 */
export function FailingNotice({
	workflows,
	canRunAgain,
}: {
	workflows: FailingWorkflow[];
	/** Only an owner or admin runs many runs again. */
	canRunAgain: boolean;
}) {
	const [open, setOpen] = useState<FailingWorkflow | null>(null);
	// The latest failed run when a person ran them again. Another one says that they
	// were worked on, and the button comes back.
	const [askedAt, setAskedAt] = useState<Record<string, string>>({});
	// The calm line is only for a person who can run them.
	const shown = workflows.filter(({ isFailing }) => isFailing || canRunAgain);
	if (shown.length === 0) return null;

	return (
		<section aria-label="Failed runs" className="mb-8 rounded-lg border px-4">
			<ul className="divide-y">
				{shown.map((workflow) => {
					const { workflowId, runCount, isFailing } = workflow;
					const isAsked = askedAt[workflowId] === workflow.latestRunId;
					return (
						<li
							key={workflowId}
							className="flex flex-wrap items-start gap-x-6 gap-y-3 py-3"
						>
							{isFailing ? (
								<div className="flex min-w-0 flex-1 basis-72 items-start gap-2">
									<TriangleAlert
										aria-hidden="true"
										className="mt-0.5 shrink-0"
									/>
									<div className="min-w-0 wrap-anywhere">
										<p className="font-medium">{workflow.reason}</p>
										<p className="mt-1 text-sm text-secondary-foreground">
											{workflow.workflowName} ·{" "}
											{runCount === 1
												? "the last run failed"
												: `the last ${runCount} runs failed`}
											, since {exactTime(workflow.since)}
										</p>
										{workflow.advice ? (
											<p className="mt-1 text-sm text-muted-foreground">
												{workflow.advice}
											</p>
										) : null}
									</div>
								</div>
							) : (
								<p className="min-w-0 flex-1 basis-72 self-center text-sm text-secondary-foreground wrap-anywhere">
									{workflow.workflowName} · {plural(runCount, "failed run")} can
									run again
								</p>
							)}
							<div
								className={cn(
									"flex items-center gap-2",
									isFailing && "pl-6 sm:pl-0",
								)}
							>
								{isFailing ? (
									<Link
										to="/runs"
										search={(previous) => ({
											showArchived: previous.showArchived,
											failing: workflowId,
										})}
										className={buttonVariants({ variant: "outline" })}
									>
										{runCount === 1 ? "See run" : "See runs"}
									</Link>
								) : null}
								{isAsked ? (
									<span role="status" className="text-sm text-muted-foreground">
										Running again
									</span>
								) : canRunAgain && workflow.canRunAgainCount > 0 ? (
									<Button variant="outline" onClick={() => setOpen(workflow)}>
										Run again
									</Button>
								) : null}
							</div>
						</li>
					);
				})}
			</ul>
			{open ? (
				<RunAgainDialog
					workflow={open}
					onClose={() => setOpen(null)}
					onStarted={() =>
						setAskedAt((current) => ({
							...current,
							[open.workflowId]: open.latestRunId,
						}))
					}
				/>
			) : null}
		</section>
	);
}
