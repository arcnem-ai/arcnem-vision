import { Check, ChevronDown, Copy, Loader2, RotateCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuTrigger,
} from "@/components/ui/menu";
import type { DashboardData } from "@/features/dashboard/types";
import type { DocumentPublication } from "@/features/documents/types";

type Workflow = DashboardData["workflows"][number];

/** Runs the workflow of the shown result again, or another one from the menu. */
export function RunActions({
	workflows,
	workflow,
	isAgain,
	isMain,
	isQueueing,
	onRun,
}: {
	workflows: Workflow[];
	/** What the button runs. */
	workflow: Workflow | null;
	isAgain: boolean;
	/** Without an answer to publish, to run is the main action. */
	isMain: boolean;
	isQueueing: boolean;
	onRun: (workflowId: string) => void;
}) {
	const variant = isMain ? "default" : "outline";
	return (
		<div className="flex">
			<Button
				variant={variant}
				className="rounded-r-none"
				title={workflow ? `Run ${workflow.name}` : undefined}
				disabled={!workflow || isQueueing}
				onClick={() => workflow && onRun(workflow.id)}
			>
				{isQueueing ? <Loader2 className="animate-spin" /> : <RotateCw />}
				{isAgain ? "Run again" : "Run workflow"}
			</Button>
			<Menu>
				<MenuTrigger asChild>
					<Button
						variant={variant}
						size="icon"
						className={
							isMain
								? "rounded-l-none border-l-background"
								: "-ml-px rounded-l-none"
						}
						aria-label="Run another workflow"
						disabled={workflows.length === 0 || isQueueing}
					>
						<ChevronDown />
					</Button>
				</MenuTrigger>
				<MenuContent>
					<MenuLabel>Run on this picture</MenuLabel>
					{workflows.map((item) => (
						<MenuItem key={item.id} onSelect={() => onRun(item.id)}>
							<span className="min-w-0 wrap-anywhere">{item.name}</span>
						</MenuItem>
					))}
				</MenuContent>
			</Menu>
		</div>
	);
}

/**
 * Publishing makes the picture public, so it asks first. Taking it back hides the
 * address here and in the API, but the storage still answers to those who have it.
 */
export function PublishAction({
	publication,
	onPublish,
}: {
	publication: DocumentPublication;
	/** Rejects when the change fails. */
	onPublish: (isPublished: boolean) => Promise<void>;
}) {
	const [isAsking, setIsAsking] = useState(false);
	const [isWorking, setIsWorking] = useState(false);

	const change = async (isPublished: boolean) => {
		setIsWorking(true);
		try {
			await onPublish(isPublished);
			setIsAsking(false);
			toast.success(
				isPublished
					? "Published."
					: "Not published any more. An address that was shared before can still open the picture.",
			);
		} catch {
			toast.error(
				isPublished
					? "The picture was not published. Try again."
					: "The picture is still published. Try again.",
			);
		} finally {
			setIsWorking(false);
		}
	};

	const { publicUrl } = publication;
	if (publication.isPublished) {
		return (
			<Menu>
				<MenuTrigger asChild>
					<Button variant="outline" disabled={isWorking}>
						<Check />
						Published
						<ChevronDown />
					</Button>
				</MenuTrigger>
				<MenuContent>
					{publicUrl ? (
						<MenuItem
							onSelect={() =>
								void navigator.clipboard.writeText(publicUrl).then(
									() => toast.success("Address copied."),
									() => toast.error("The address was not copied."),
								)
							}
						>
							<Copy />
							Copy public address
						</MenuItem>
					) : null}
					<MenuItem onSelect={() => void change(false)}>
						Stop publishing
					</MenuItem>
				</MenuContent>
			</Menu>
		);
	}

	return (
		<>
			<Button onClick={() => setIsAsking(true)}>Publish result</Button>
			<Dialog
				open={isAsking}
				onClose={() => setIsAsking(false)}
				busy={isWorking}
				title="Publish this result?"
				description="The picture gets a public address. Anyone who has the address can open the picture without signing in, also after you stop publishing. The answer and the lists stay in this dashboard and in the API."
				className="max-w-md"
			>
				<DialogFooter>
					<Button
						variant="outline"
						disabled={isWorking}
						onClick={() => setIsAsking(false)}
					>
						Cancel
					</Button>
					<Button disabled={isWorking} onClick={() => void change(true)}>
						{isWorking ? <Loader2 className="animate-spin" /> : null}
						Publish
					</Button>
				</DialogFooter>
			</Dialog>
		</>
	);
}
