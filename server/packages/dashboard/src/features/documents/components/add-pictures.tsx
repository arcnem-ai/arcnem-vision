import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import type { DashboardData } from "@/features/dashboard/types";
import { runDocumentWorkflow } from "@/features/documents/server/document-mutations";
import {
	PICTURE_TYPES,
	useUploadPicture,
	whyNotAPicture,
} from "@/features/documents/use-upload-picture";
import { errorMessage, plural } from "@/lib/utils";

const NO_WORKFLOW = "none";
const UPLOADS_AT_ONCE = 3;

/** `areRead` tells if a workflow now reads them. */
type AddedPictures = (documentIds: string[], areRead: boolean) => void;

type Item = {
	file: File;
	/** Set once the file is stored, so that a second try does not send it again. */
	documentId: string | null;
	state: "waiting" | "working" | "done" | "failed" | "refused";
	problem: string | null;
};

function toItem(file: File): Item {
	const problem = whyNotAPicture(file);
	return {
		file,
		documentId: null,
		state: problem ? "refused" : "waiting",
		problem,
	};
}

/** Where the chosen files go, what reads them, and how far they are. */
function AddPicturesDialog({
	files,
	projects,
	workflows,
	onAdded,
	onClose,
}: {
	files: File[];
	projects: DashboardData["projects"];
	workflows: DashboardData["workflows"];
	onAdded: AddedPictures;
	onClose: () => void;
}) {
	const uploadPicture = useUploadPicture();
	const startWorkflow = useServerFn(runDocumentWorkflow);
	const [items, setItems] = useState(() => files.map(toItem));
	const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
	const [workflowId, setWorkflowId] = useState(workflows[0]?.id ?? NO_WORKFLOW);
	const [isWorking, setIsWorking] = useState(false);

	const pictures = items.filter((item) => item.state !== "refused");
	const open = pictures.filter((item) => item.state !== "done");
	const hasTried = items.some(
		(item) => item.documentId || item.state === "done",
	);
	const isRetry = open.some((item) => item.state === "failed");
	const reads = workflowId !== NO_WORKFLOW;

	const add = async () => {
		setIsWorking(true);
		const update = (file: File, change: Partial<Item>) =>
			setItems((current) =>
				current.map((item) =>
					item.file === file ? { ...item, ...change } : item,
				),
			);
		const added: string[] = [];
		let failures = 0;
		const queue = [...open];
		const work = async () => {
			for (let item = queue.shift(); item; item = queue.shift()) {
				const { file } = item;
				update(file, { state: "working", problem: null });
				let { documentId } = item;
				try {
					documentId ??= (await uploadPicture(file, projectId)).id;
					update(file, { documentId });
					if (reads) await startWorkflow({ data: { documentId, workflowId } });
					added.push(documentId);
					update(file, { state: "done" });
				} catch (error) {
					failures += 1;
					update(file, {
						state: "failed",
						problem: documentId
							? `Added, but not read: ${errorMessage(error, "the workflow did not start.")}`
							: errorMessage(error, "The upload failed."),
					});
				}
			}
		};
		await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, work));
		setIsWorking(false);

		if (added.length > 0) {
			toast.success(`${plural(added.length, "picture")} added`);
			onAdded(added, reads);
		}
		if (failures === 0 && pictures.length === items.length) onClose();
	};

	return (
		<Dialog
			open
			onClose={onClose}
			busy={isWorking}
			title={`Add ${plural(pictures.length, "picture")}`}
		>
			<DialogBody className="flex flex-col gap-5">
				<ul className="-my-2 max-h-64 shrink-0 overflow-y-auto">
					{items.map(({ file, state, problem }, index) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: two files can have the same name, and the order stays
							key={index}
							className="flex items-start gap-4 border-b py-2 text-sm last:border-b-0"
						>
							<span className="min-w-0 flex-1 wrap-anywhere">
								{file.name}
								{problem ? (
									<span className="block text-muted-foreground">{problem}</span>
								) : null}
							</span>
							{state === "working" ? (
								<Status kind="running">Adding</Status>
							) : state === "done" ? (
								<Status kind="done">Added</Status>
							) : state === "failed" ? (
								<Status kind="failed">Failed</Status>
							) : state === "refused" ? (
								<Status kind="off">Not added</Status>
							) : null}
						</li>
					))}
				</ul>
				<div className="grid gap-4 sm:grid-cols-2">
					<div>
						<Label htmlFor="add-pictures-project">Project</Label>
						<Select
							value={projectId}
							onValueChange={setProjectId}
							disabled={isWorking || hasTried}
						>
							<SelectTrigger id="add-pictures-project">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{projects.map((project) => (
									<SelectItem key={project.id} value={project.id}>
										{project.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div>
						<Label htmlFor="add-pictures-workflow">Read with</Label>
						<Select
							value={workflowId}
							onValueChange={setWorkflowId}
							disabled={isWorking}
						>
							<SelectTrigger id="add-pictures-workflow">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{workflows.map((workflow) => (
									<SelectItem key={workflow.id} value={workflow.id}>
										{workflow.name}
									</SelectItem>
								))}
								<SelectItem value={NO_WORKFLOW}>Do not read yet</SelectItem>
							</SelectContent>
						</Select>
					</div>
				</div>
			</DialogBody>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={isWorking}>
					{open.length > 0 ? "Cancel" : "Close"}
				</Button>
				{open.length > 0 ? (
					<Button
						autoFocus
						onClick={() => void add()}
						disabled={isWorking || !projectId}
					>
						{isWorking
							? "Adding..."
							: isRetry
								? "Try again"
								: reads
									? "Add and read"
									: "Add"}
					</Button>
				) : null}
			</DialogFooter>
		</Dialog>
	);
}

/**
 * The button that adds pictures and the dialog it opens. They are apart, because
 * the button moves when the first picture is there and the dialog stays.
 */
export function useAddPictures({
	projects,
	workflows,
	onAdded,
}: {
	projects: DashboardData["projects"];
	workflows: DashboardData["workflows"];
	onAdded: AddedPictures;
}) {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [files, setFiles] = useState<File[]>([]);
	const openProjects = projects.filter((project) => !project.archivedAt);
	return {
		hasProject: openProjects.length > 0,
		addButton: (
			<Button
				title="JPG, PNG or WebP, up to 10 MB each"
				disabled={openProjects.length === 0}
				onClick={() => inputRef.current?.click()}
			>
				<Plus />
				Add pictures
			</Button>
		),
		addDialog: (
			<>
				<input
					ref={inputRef}
					type="file"
					multiple
					accept={PICTURE_TYPES.join(",")}
					aria-label="Pictures to add"
					className="hidden"
					onChange={(event) => {
						setFiles([...(event.target.files ?? [])]);
						event.target.value = "";
					}}
				/>
				{files.length > 0 ? (
					<AddPicturesDialog
						files={files}
						projects={openProjects}
						workflows={workflows.filter((workflow) => !workflow.archivedAt)}
						onAdded={onAdded}
						onClose={() => setFiles([])}
					/>
				) : null}
			</>
		),
	};
}

/** The outline where the first picture will be. */
export function FirstPicture({
	hasProject,
	addButton,
}: {
	hasProject: boolean;
	addButton: ReactNode;
}) {
	return (
		<div className="grid aspect-322/190 w-full place-items-center rounded-lg border sm:max-w-80.5">
			{hasProject ? (
				addButton
			) : (
				<p className="p-4 text-center text-sm text-muted-foreground">
					Create a project under{" "}
					<Link to="/keys" className="rounded-sm underline">
						Keys
					</Link>{" "}
					first.
				</p>
			)}
		</div>
	);
}
