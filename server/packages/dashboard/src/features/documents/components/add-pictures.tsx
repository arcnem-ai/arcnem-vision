import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { createWorkflowFromTemplate } from "@/features/dashboard/server-fns";
import type { DashboardData } from "@/features/dashboard/types";
import { FirstPicture } from "@/features/documents/components/first-picture";
import { listReaders, type Reader } from "@/features/documents/readers";
import { runDocumentWorkflow } from "@/features/documents/server/document-mutations";
import {
	PICTURE_TYPES,
	useUploadPicture,
	whyNotAPicture,
} from "@/features/documents/use-upload-picture";
import { errorMessage, plural } from "@/lib/utils";

const NO_READER = "none";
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
	readers,
	firstReaderId,
	onAdded,
	onClose,
}: {
	files: File[];
	projects: DashboardData["projects"];
	readers: Reader[];
	/** The one that is chosen when the dialog opens. */
	firstReaderId: string | undefined;
	onAdded: AddedPictures;
	onClose: () => void;
}) {
	const uploadPicture = useUploadPicture();
	const router = useRouter();
	const startWorkflow = useServerFn(runDocumentWorkflow);
	const startFromTemplate = useServerFn(createWorkflowFromTemplate);
	// The workflow of each template used here: a second try takes the same one.
	const madeRef = useRef(new Map<string, string>());
	// The first use of a template changes the list; the open dialog keeps its own.
	const [choices] = useState(readers);
	const [items, setItems] = useState(() => files.map(toItem));
	const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
	const [readerId, setReaderId] = useState(firstReaderId ?? NO_READER);
	const [problem, setProblem] = useState<string | null>(null);
	const [isWorking, setIsWorking] = useState(false);

	const pictures = items.filter((item) => item.state !== "refused");
	const open = pictures.filter((item) => item.state !== "done");
	const hasTried = items.some(
		(item) => item.documentId || item.state === "done",
	);
	const isRetry = open.some((item) => item.state === "failed");
	const reader = choices.find(({ id }) => id === readerId);
	const reads = reader !== undefined;

	const findWorkflowId = async () => {
		if (reader?.kind !== "template") return reader?.id;
		const made = madeRef.current.get(reader.id);
		if (made) return made;
		const { id } = await startFromTemplate({
			data: { templateId: reader.id },
		});
		madeRef.current.set(reader.id, id);
		return id;
	};

	const add = async () => {
		setIsWorking(true);
		setProblem(null);
		let workflowId: string | undefined;
		try {
			workflowId = await findWorkflowId();
		} catch (error) {
			setProblem(errorMessage(error, "The workflow could not be created."));
			setIsWorking(false);
			return;
		}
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
					if (workflowId) {
						await startWorkflow({ data: { documentId, workflowId } });
					}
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
		// The next dialog must find the new workflow, or it makes a second one.
		if (madeRef.current.size > 0) await router.invalidate();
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
							value={readerId}
							onValueChange={setReaderId}
							disabled={isWorking}
						>
							<SelectTrigger id="add-pictures-workflow">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{choices.map(({ id, name }) => (
									<SelectItem key={id} value={id}>
										{name}
									</SelectItem>
								))}
								<SelectItem value={NO_READER}>Do not read yet</SelectItem>
							</SelectContent>
						</Select>
					</div>
				</div>
				{reader?.kind === "template" && reader.description ? (
					<p className="text-sm text-secondary-foreground">
						{reader.description}
					</p>
				) : null}
				{problem ? <Notice tone="error">{problem}</Notice> : null}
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
 * The button that adds pictures, the dialog it opens and what stands in place of
 * the first picture. They are apart, because the button moves when the first
 * picture is there and the dialog stays.
 */
export function useAddPictures({
	projects,
	workflows,
	workflowTemplates,
	onAdded,
}: Pick<DashboardData, "projects" | "workflows" | "workflowTemplates"> & {
	onAdded: AddedPictures;
}) {
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [files, setFiles] = useState<File[]>([]);
	const [chosenReaderId, setChosenReaderId] = useState<string>();
	const openProjects = projects.filter((project) => !project.archivedAt);
	const hasProject = openProjects.length > 0;
	const readers = listReaders({ workflows, workflowTemplates });
	const readerId = (
		readers.find(({ id }) => id === chosenReaderId) ?? readers[0]
	)?.id;
	const addButton = (
		<Button
			title="JPG, PNG or WebP, up to 10 MB each"
			disabled={!hasProject}
			onClick={() => inputRef.current?.click()}
		>
			<Plus />
			Add pictures
		</Button>
	);
	return {
		addButton,
		firstPicture: (
			<FirstPicture
				hasProject={hasProject}
				readers={readers}
				readerId={readerId}
				onReaderChange={setChosenReaderId}
				onFiles={setFiles}
				addButton={addButton}
			/>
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
						readers={readers}
						firstReaderId={readerId}
						onAdded={onAdded}
						onClose={() => setFiles([])}
					/>
				) : null}
			</>
		),
	};
}
