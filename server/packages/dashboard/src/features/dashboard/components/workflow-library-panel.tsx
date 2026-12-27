import { useServerFn } from "@tanstack/react-start";
import {
	Archive,
	Ellipsis,
	LayoutTemplate,
	Plus,
	Search,
	Sparkles,
} from "lucide-react";
import {
	type ReactNode,
	useDeferredValue,
	useEffect,
	useMemo,
	useState,
} from "react";
import { PageHead, PartHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import type { DashboardWorkflowLibraryController } from "@/features/dashboard/dashboard-page-controller.types";
import type {
	DashboardData,
	WorkflowTemplateDraft,
	WorkflowTemplateVisibility,
} from "@/features/dashboard/types";
import { useLoaded } from "@/features/documents/use-loaded";
import { getWorkflowAgreements } from "@/features/runs/server/runs-data";
import { cn, plural } from "@/lib/utils";
import { ArchivedButton } from "./archived-button";
import { NodeTypeIcon } from "./node-type";
import { AgreementDialog, agreedShare } from "./workflow-agreement";
import { WorkflowDraftGenerationDialog } from "./workflow-draft-generation-dialog";

type WorkflowTemplate = DashboardData["workflowTemplates"][number];
type WorkflowSummary = DashboardData["workflows"][number];

function TemplateBadges({ template }: { template: WorkflowTemplate }) {
	return (
		<>
			<Badge>v{template.version}</Badge>
			<Badge>{template.visibility === "public" ? "Shared" : "Internal"}</Badge>
		</>
	);
}

function ArchiveItem({
	isArchived,
	isBusy,
	onSelect,
}: {
	isArchived: boolean;
	isBusy: boolean;
	onSelect: () => void;
}) {
	return (
		<MenuItem disabled={isBusy} onSelect={onSelect}>
			<Archive />
			{isArchived ? "Restore" : "Archive"}
		</MenuItem>
	);
}

function summarizeTemplateSearchText(template: WorkflowTemplate) {
	return [
		template.name,
		template.description,
		template.entryNode,
		template.visibility,
		...template.nodeSamples.flatMap((node) => [
			node.nodeKey,
			node.nodeType,
			...node.toolNames,
		]),
	]
		.filter(Boolean)
		.join(" ")
		.toLowerCase();
}

const nodeTypes = [
	"decision",
	"worker",
	"supervisor",
	"condition",
	"tool",
] as const;

/** How many steps of each type a graph has, with the icons of the editor. */
function StepCounts({ counts }: { counts: WorkflowSummary["nodeTypeCounts"] }) {
	const used = nodeTypes.filter((nodeType) => counts[nodeType] > 0);
	if (used.length === 0) return "No steps";
	return (
		<ul className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
			{used.map((nodeType) => (
				<li
					key={nodeType}
					title={plural(counts[nodeType], nodeType)}
					className="flex items-center gap-1"
				>
					<NodeTypeIcon nodeType={nodeType} />
					<span aria-hidden="true">{counts[nodeType]}</span>
					<span className="sr-only">{plural(counts[nodeType], nodeType)}</span>
				</li>
			))}
		</ul>
	);
}

const columnsClassName = "lg:grid-cols-[minmax(0,1fr)_12rem_7rem_7rem_6.5rem]";

function LibraryList({
	columns,
	children,
}: {
	columns: string[];
	children: ReactNode;
}) {
	return (
		<>
			<div
				aria-hidden="true"
				className={cn(
					"hidden gap-x-6 pb-2 text-sm text-muted-foreground lg:grid",
					columnsClassName,
				)}
			>
				{columns.map((column) => (
					<span key={column}>{column}</span>
				))}
			</div>
			<ul className="border-t">{children}</ul>
		</>
	);
}

/** One line for a workflow or a template: what it is, how big, and one action. */
function LibraryRow({
	name,
	badges,
	description,
	counts,
	usage,
	agreed,
	onEdit,
	children,
}: {
	name: string;
	badges: ReactNode;
	description: string | null;
	counts: WorkflowSummary["nodeTypeCounts"];
	usage: string;
	/** How often people agreed with its answers. */
	agreed?: ReactNode;
	onEdit: () => void;
	/** The items of the menu with the other actions. */
	children: ReactNode;
}) {
	return (
		<li
			className={cn(
				"grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 border-b py-3 lg:min-h-16",
				columnsClassName,
			)}
		>
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<h3 className="min-w-0 font-medium wrap-anywhere">{name}</h3>
					{badges}
				</div>
				{description ? (
					<p
						className="mt-0.5 line-clamp-2 text-sm text-muted-foreground lg:line-clamp-1"
						title={description}
					>
						{description}
					</p>
				) : null}
			</div>
			<div className="order-last col-span-full flex gap-4 text-sm text-muted-foreground lg:order-none lg:col-span-3 lg:grid lg:grid-cols-subgrid lg:gap-x-6">
				<StepCounts counts={counts} />
				<span className="tabular-nums">{usage}</span>
				{agreed}
			</div>
			<div className="flex justify-end gap-1">
				<Button variant="outline" aria-label={`Edit ${name}`} onClick={onEdit}>
					Edit
				</Button>
				<Menu>
					<MenuTrigger asChild>
						<Button variant="ghost" size="icon" aria-label={`More for ${name}`}>
							<Ellipsis />
						</Button>
					</MenuTrigger>
					<MenuContent className="w-48">{children}</MenuContent>
				</Menu>
			</div>
		</li>
	);
}

function WorkflowTemplatePicker({
	isOpen,
	workflowTemplates,
	startingTemplateId,
	onClose,
	onStartFromTemplate,
}: {
	isOpen: boolean;
	workflowTemplates: DashboardData["workflowTemplates"];
	startingTemplateId: string | null;
	onClose: () => void;
	onStartFromTemplate: (workflowTemplate: WorkflowTemplate) => Promise<void>;
}) {
	const [search, setSearch] = useState("");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const deferredSearch = useDeferredValue(search);

	useEffect(() => {
		if (!isOpen) {
			setSearch("");
			setErrorMessage(null);
		}
	}, [isOpen]);

	const filteredTemplates = useMemo(() => {
		const query = deferredSearch.trim().toLowerCase();
		if (!query) {
			return workflowTemplates;
		}

		return workflowTemplates.filter((template) =>
			summarizeTemplateSearchText(template).includes(query),
		);
	}, [deferredSearch, workflowTemplates]);

	const startTemplate = (template: WorkflowTemplate) => {
		setErrorMessage(null);
		void onStartFromTemplate(template)
			.then(() => {
				onClose();
			})
			.catch((error) => {
				setErrorMessage(
					error instanceof Error
						? error.message
						: "Failed to start a workflow from this template.",
				);
			});
	};

	return (
		<Dialog
			open={isOpen}
			onClose={onClose}
			busy={startingTemplateId !== null}
			title="Start from a template"
			titleExtra={
				<span className="text-sm text-muted-foreground tabular-nums">
					{workflowTemplates.length}
				</span>
			}
			closeLabel="Close templates"
			className="h-[calc(100dvh-40px)] max-w-3xl"
		>
			<div className="space-y-3 border-b px-4 py-3 sm:px-6">
				<div className="relative">
					<Search
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						type="search"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						placeholder="Search by name, node or tool"
						aria-label="Search templates"
						autoFocus
						className="pl-8.5"
					/>
				</div>
				{errorMessage ? <Notice tone="error">{errorMessage}</Notice> : null}
			</div>

			<DialogBody className="py-0 sm:py-0">
				{filteredTemplates.length === 0 ? (
					<div className="py-6">
						<Empty title="No template matches">Try other words.</Empty>
					</div>
				) : (
					<ul>
						{filteredTemplates.map((template) => (
							<li
								key={template.id}
								className="flex flex-col items-start gap-3 border-b py-4 last:border-b-0 sm:flex-row sm:gap-6"
							>
								<div className="min-w-0 flex-1 space-y-1">
									<div className="flex flex-wrap items-center gap-2">
										<h3 className="font-semibold">{template.name}</h3>
										<TemplateBadges template={template} />
									</div>
									{template.description ? (
										<p className="text-secondary-foreground">
											{template.description}
										</p>
									) : null}
									<div className="text-sm text-muted-foreground">
										<StepCounts counts={template.nodeTypeCounts} />
									</div>
								</div>
								<Button
									variant="outline"
									onClick={() => startTemplate(template)}
									disabled={startingTemplateId !== null}
								>
									{startingTemplateId === template.id
										? "Starting..."
										: "Use template"}
								</Button>
							</li>
						))}
					</ul>
				)}
			</DialogBody>
		</Dialog>
	);
}

function WorkflowTemplateCreateDialog({
	workflow,
	isOpen,
	savingTemplateFromWorkflowId,
	onClose,
	onCreateTemplate,
}: {
	workflow: WorkflowSummary | null;
	isOpen: boolean;
	savingTemplateFromWorkflowId: string | null;
	onClose: () => void;
	onCreateTemplate: (
		workflow: WorkflowSummary,
		templateDraft: Pick<
			WorkflowTemplateDraft,
			"name" | "description" | "visibility"
		>,
	) => Promise<unknown>;
}) {
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [visibility, setVisibility] =
		useState<WorkflowTemplateVisibility>("organization");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	useEffect(() => {
		if (!isOpen || !workflow) {
			setErrorMessage(null);
			return;
		}

		setName(workflow.name);
		setDescription(workflow.description ?? "");
		setVisibility("organization");
		setErrorMessage(null);
	}, [isOpen, workflow]);

	if (!isOpen || !workflow) {
		return null;
	}

	const isSubmitting = savingTemplateFromWorkflowId === workflow.id;

	const submitTemplate = () => {
		setErrorMessage(null);
		void onCreateTemplate(workflow, {
			name,
			description,
			visibility,
		})
			.then(() => {
				onClose();
			})
			.catch((error) => {
				setErrorMessage(
					error instanceof Error
						? error.message
						: "Failed to create workflow template.",
				);
			});
	};

	return (
		<Dialog
			open
			onClose={onClose}
			busy={isSubmitting}
			title={`New template from ${workflow.name}`}
		>
			<DialogBody className="space-y-4">
				{errorMessage ? <Notice tone="error">{errorMessage}</Notice> : null}
				<div>
					<Label htmlFor="workflow-template-name">Name</Label>
					<Input
						id="workflow-template-name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						placeholder="OCR review template"
					/>
				</div>
				<div>
					<Label htmlFor="workflow-template-description">Description</Label>
					<Textarea
						id="workflow-template-description"
						value={description}
						onChange={(event) => setDescription(event.target.value)}
						rows={4}
					/>
				</div>
				<div>
					<Label htmlFor="workflow-template-visibility">Visibility</Label>
					<Select
						value={visibility}
						onValueChange={(value) =>
							setVisibility(value as WorkflowTemplateVisibility)
						}
					>
						<SelectTrigger id="workflow-template-visibility">
							<SelectValue placeholder="Select visibility" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="organization">
								Internal to your organization
							</SelectItem>
							<SelectItem value="public">Shared with everyone</SelectItem>
						</SelectContent>
					</Select>
				</div>
			</DialogBody>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={isSubmitting}>
					Cancel
				</Button>
				<Button onClick={submitTemplate} disabled={isSubmitting}>
					{isSubmitting ? "Creating..." : "Create template"}
				</Button>
			</DialogFooter>
		</Dialog>
	);
}

export function WorkflowLibraryPanel({
	organizationId,
	workflowTemplates,
	workflows,
	showArchived,
	startingTemplateId,
	savingTemplateFromWorkflowId,
	generatingWorkflowDraft,
	settingWorkflowArchiveId,
	settingTemplateArchiveId,
	onOpenCreate,
	onOpenEdit,
	onOpenEditTemplate,
	onGenerateDraft,
	onCreateTemplateFromWorkflow,
	onStartFromTemplate,
	onToggleWorkflowArchive,
	onToggleTemplateArchive,
}: {
	organizationId: string | undefined;
	workflowTemplates: DashboardData["workflowTemplates"];
	workflows: DashboardData["workflows"];
	showArchived: boolean;
} & DashboardWorkflowLibraryController) {
	const [isTemplatePickerOpen, setIsTemplatePickerOpen] = useState(false);
	const [isDraftGenerationOpen, setIsDraftGenerationOpen] = useState(false);
	const [templateDraftWorkflowId, setTemplateDraftWorkflowId] = useState<
		string | null
	>(null);
	const fetchAgreements = useServerFn(getWorkflowAgreements);
	const { data: agreement, error: agreementError } = useLoaded(
		() => fetchAgreements({ data: { organizationId } }),
		"Not loaded",
	);
	const agreementsOf = (workflowId: string) =>
		agreement?.agreements.filter((line) => line.workflowId === workflowId) ??
		[];
	const [agreementWorkflow, setAgreementWorkflow] =
		useState<WorkflowSummary | null>(null);
	const activeWorkflows = useMemo(
		() => workflows.filter((workflow) => workflow.archivedAt === null),
		[workflows],
	);
	const archivedWorkflows = useMemo(
		() => workflows.filter((workflow) => workflow.archivedAt !== null),
		[workflows],
	);
	const visibleWorkflows = useMemo(
		() => [...activeWorkflows, ...(showArchived ? archivedWorkflows : [])],
		[activeWorkflows, archivedWorkflows, showArchived],
	);
	const activeWorkflowTemplates = useMemo(
		() => workflowTemplates.filter((template) => template.archivedAt === null),
		[workflowTemplates],
	);
	const archivedWorkflowTemplates = useMemo(
		() => workflowTemplates.filter((template) => template.archivedAt !== null),
		[workflowTemplates],
	);
	const visibleWorkflowTemplates = useMemo(
		() => [
			...activeWorkflowTemplates,
			...(showArchived ? archivedWorkflowTemplates : []),
		],
		[activeWorkflowTemplates, archivedWorkflowTemplates, showArchived],
	);
	const ownedWorkflowTemplates = useMemo(
		() => visibleWorkflowTemplates.filter((template) => template.canEdit),
		[visibleWorkflowTemplates],
	);
	const templateDraftWorkflow = templateDraftWorkflowId
		? (workflows.find((workflow) => workflow.id === templateDraftWorkflowId) ??
			null)
		: null;

	return (
		<>
			<PageHead title="Workflows">
				<ArchivedButton showArchived={showArchived} />
				<Menu>
					<MenuTrigger asChild>
						<Button>
							<Plus />
							New workflow
						</Button>
					</MenuTrigger>
					<MenuContent className="w-56">
						<MenuItem onSelect={onOpenCreate}>
							<Plus />
							Empty workflow
						</MenuItem>
						<MenuItem
							disabled={activeWorkflowTemplates.length === 0}
							onSelect={() => setIsTemplatePickerOpen(true)}
						>
							<LayoutTemplate />
							From a template
						</MenuItem>
						<MenuItem onSelect={() => setIsDraftGenerationOpen(true)}>
							<Sparkles />
							Generate with AI
						</MenuItem>
					</MenuContent>
				</Menu>
			</PageHead>

			<div className="space-y-10">
				<section>
					<PartHead title="Your workflows" count={visibleWorkflows.length} />
					{visibleWorkflows.length === 0 ? (
						<Empty title="No workflows yet">
							{activeWorkflowTemplates.length > 0 ? (
								<Button
									variant="outline"
									className="mt-2"
									onClick={() => setIsTemplatePickerOpen(true)}
								>
									Start from a template
								</Button>
							) : null}
						</Empty>
					) : (
						<LibraryList columns={["Workflow", "Steps", "Used by", "Agreed"]}>
							{visibleWorkflows.map((workflow) => (
								<LibraryRow
									key={workflow.id}
									name={workflow.name}
									badges={workflow.archivedAt ? <Badge>Archived</Badge> : null}
									description={workflow.description}
									counts={workflow.nodeTypeCounts}
									usage={plural(workflow.attachedWorkflowKeyCount, "key")}
									agreed={
										agreementsOf(workflow.id).length > 0 ? (
											<button
												type="button"
												aria-label={`${agreedShare(agreementsOf(workflow.id))} agreed with ${workflow.name}`}
												className="w-fit rounded-sm text-left tabular-nums underline hover:text-foreground"
												onClick={() => setAgreementWorkflow(workflow)}
											>
												{agreedShare(agreementsOf(workflow.id))}
												<span className="lg:sr-only"> agreed</span>
											</button>
										) : (
											<span>
												{agreementError ?? (agreement ? "No reviews" : null)}
											</span>
										)
									}
									onEdit={() => onOpenEdit(workflow)}
								>
									<MenuItem
										disabled={
											savingTemplateFromWorkflowId !== null ||
											workflow.archivedAt !== null
										}
										onSelect={() => setTemplateDraftWorkflowId(workflow.id)}
									>
										<LayoutTemplate />
										Create template
									</MenuItem>
									<ArchiveItem
										isArchived={workflow.archivedAt !== null}
										isBusy={settingWorkflowArchiveId === workflow.id}
										onSelect={() => void onToggleWorkflowArchive(workflow)}
									/>
								</LibraryRow>
							))}
						</LibraryList>
					)}
				</section>

				<section>
					<PartHead
						title="Your templates"
						count={ownedWorkflowTemplates.length}
					/>
					{ownedWorkflowTemplates.length === 0 ? (
						<Empty title="No templates yet">
							Create one from the menu of a workflow.
						</Empty>
					) : (
						<LibraryList columns={["Template", "Steps", "Used by"]}>
							{ownedWorkflowTemplates.map((template) => (
								<LibraryRow
									key={template.id}
									name={template.name}
									badges={
										<>
											<TemplateBadges template={template} />
											{template.archivedAt ? <Badge>Archived</Badge> : null}
										</>
									}
									description={template.description}
									counts={template.nodeTypeCounts}
									usage={plural(template.startedWorkflowCount, "workflow")}
									onEdit={() => onOpenEditTemplate(template)}
								>
									<ArchiveItem
										isArchived={template.archivedAt !== null}
										isBusy={settingTemplateArchiveId === template.id}
										onSelect={() => void onToggleTemplateArchive(template)}
									/>
								</LibraryRow>
							))}
						</LibraryList>
					)}
				</section>
			</div>

			{agreementWorkflow ? (
				<AgreementDialog
					workflowName={agreementWorkflow.name}
					agreements={agreementsOf(agreementWorkflow.id)}
					onClose={() => setAgreementWorkflow(null)}
				/>
			) : null}
			<WorkflowTemplatePicker
				isOpen={isTemplatePickerOpen}
				workflowTemplates={activeWorkflowTemplates}
				startingTemplateId={startingTemplateId}
				onClose={() => setIsTemplatePickerOpen(false)}
				onStartFromTemplate={onStartFromTemplate}
			/>
			<WorkflowTemplateCreateDialog
				workflow={templateDraftWorkflow}
				isOpen={templateDraftWorkflow !== null}
				savingTemplateFromWorkflowId={savingTemplateFromWorkflowId}
				onClose={() => setTemplateDraftWorkflowId(null)}
				onCreateTemplate={onCreateTemplateFromWorkflow}
			/>
			<WorkflowDraftGenerationDialog
				isOpen={isDraftGenerationOpen}
				isGenerating={generatingWorkflowDraft}
				onClose={() => setIsDraftGenerationOpen(false)}
				onGenerateDraft={onGenerateDraft}
			/>
		</>
	);
}
