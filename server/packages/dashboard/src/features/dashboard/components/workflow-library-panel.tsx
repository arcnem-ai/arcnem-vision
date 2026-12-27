import { Archive, Play, Plus, Search, Sparkles } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { PageHead, PartHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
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
import type { DashboardWorkflowLibraryController } from "@/features/dashboard/dashboard-page-controller.types";
import type {
	DashboardData,
	WorkflowTemplateDraft,
	WorkflowTemplateVisibility,
} from "@/features/dashboard/types";
import { plural } from "@/lib/utils";
import { ArchivedButton } from "./archived-button";
import { NodeTypeIcon } from "./node-type";
import { WorkflowDraftGenerationDialog } from "./workflow-draft-generation-dialog";

type WorkflowTemplate = DashboardData["workflowTemplates"][number];
type WorkflowSummary = DashboardData["workflows"][number];

function formatTemplateVisibilityLabel(visibility: WorkflowTemplateVisibility) {
	return visibility === "public" ? "Shared" : "Internal";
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

/** The node types that a graph has, such as "2 workers". */
function nodeTypeFacts(counts: WorkflowSummary["nodeTypeCounts"]) {
	return (
		["worker", "supervisor", "condition", "tool", "decision"] as const
	).flatMap((nodeType) =>
		counts[nodeType] > 0 ? [plural(counts[nodeType], nodeType)] : [],
	);
}

function templateFacts(template: WorkflowTemplate) {
	return [
		plural(template.versionCount, "version"),
		`${template.startedWorkflowCount} started`,
		`Entry ${template.entryNode}`,
		plural(template.edgeCount, "edge"),
		...nodeTypeFacts(template.nodeTypeCounts),
	];
}

function Facts({ facts }: { facts: string[] }) {
	return (
		<p className="text-sm wrap-anywhere text-muted-foreground tabular-nums">
			{facts.join(" · ")}
		</p>
	);
}

function NodeList({ nodes }: { nodes: WorkflowSummary["nodeSamples"] }) {
	if (nodes.length === 0) {
		return <p className="text-sm text-muted-foreground">No nodes yet.</p>;
	}
	return (
		<ul>
			{nodes.map((node) => (
				<li
					key={node.id}
					className="flex min-h-7 items-center gap-2 text-sm"
					title={node.nodeType}
				>
					<NodeTypeIcon
						nodeType={node.nodeType}
						className="text-muted-foreground"
					/>
					<span className="min-w-0 truncate">{node.nodeKey}</span>
					<span className="ml-auto min-w-0 truncate text-muted-foreground">
						{node.toolNames.length > 0
							? node.toolNames.join(", ")
							: node.nodeType}
					</span>
				</li>
			))}
		</ul>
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
						<Empty title="No templates match">
							Try a workflow name, a node or a tool.
						</Empty>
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
										<Badge>v{template.version}</Badge>
										<Badge>
											{formatTemplateVisibilityLabel(template.visibility)}
										</Badge>
									</div>
									<p className="text-secondary-foreground">
										{template.description ?? "No description yet."}
									</p>
									<Facts facts={templateFacts(template)} />
									<Facts
										facts={template.nodeSamples
											.slice(0, 3)
											.map((node) => node.nodeKey)}
									/>
								</div>
								<Button
									variant="outline"
									onClick={() => startTemplate(template)}
									disabled={startingTemplateId !== null}
								>
									<Play />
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
			title="Create template"
			description={`Copies the graph of ${workflow.name}. The workflow itself does not change.`}
		>
			<DialogBody className="space-y-4">
				{errorMessage ? <Notice tone="error">{errorMessage}</Notice> : null}
				<div>
					<Label htmlFor="workflow-template-name">Template name</Label>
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
	workflowTemplates: DashboardData["workflowTemplates"];
	workflows: DashboardData["workflows"];
	showArchived: boolean;
} & DashboardWorkflowLibraryController) {
	const [isTemplatePickerOpen, setIsTemplatePickerOpen] = useState(false);
	const [isDraftGenerationOpen, setIsDraftGenerationOpen] = useState(false);
	const [templateDraftWorkflowId, setTemplateDraftWorkflowId] = useState<
		string | null
	>(null);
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
				{activeWorkflowTemplates.length > 0 ? (
					<Button
						variant="outline"
						onClick={() => setIsTemplatePickerOpen(true)}
					>
						<Search />
						Browse templates
					</Button>
				) : null}
				<Button
					variant="outline"
					onClick={() => setIsDraftGenerationOpen(true)}
				>
					<Sparkles />
					Generate with AI
				</Button>
				<Button onClick={onOpenCreate}>
					<Plus />
					New workflow
				</Button>
			</PageHead>

			<div className="space-y-10">
				<section>
					{visibleWorkflows.length === 0 ? (
						<Empty title="No workflows yet">
							Create one or start from a template.
						</Empty>
					) : (
						<div className="grid gap-6 md:grid-cols-2">
							{visibleWorkflows.map((workflow) => (
								<Card key={workflow.id} className="flex flex-col gap-3">
									<div className="space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<h2 className="min-w-0 font-semibold wrap-anywhere">
												{workflow.name}
											</h2>
											{workflow.archivedAt ? <Badge>Archived</Badge> : null}
										</div>
										<p className="text-secondary-foreground">
											{workflow.description ?? "No description yet."}
										</p>
										<Facts
											facts={[
												plural(
													workflow.attachedWorkflowKeyCount,
													"workflow key",
												),
												`Entry ${workflow.entryNode}`,
												plural(workflow.edgeCount, "edge"),
												...nodeTypeFacts(workflow.nodeTypeCounts),
												...(workflow.template
													? [
															`From ${workflow.template.name}${
																workflow.template.version
																	? ` v${workflow.template.version}`
																	: ""
															}`,
														]
													: []),
											]}
										/>
									</div>
									<div className="border-t pt-2">
										<NodeList nodes={workflow.nodeSamples} />
									</div>
									<div className="mt-auto flex flex-wrap gap-2 pt-1">
										<Button
											variant="outline"
											onClick={() => onOpenEdit(workflow)}
										>
											Edit workflow
										</Button>
										<Button
											variant="outline"
											onClick={() => setTemplateDraftWorkflowId(workflow.id)}
											disabled={
												savingTemplateFromWorkflowId !== null ||
												workflow.archivedAt !== null
											}
										>
											{savingTemplateFromWorkflowId === workflow.id
												? "Creating..."
												: "Create template"}
										</Button>
										<Button
											variant="ghost"
											onClick={() => void onToggleWorkflowArchive(workflow)}
											disabled={settingWorkflowArchiveId === workflow.id}
										>
											<Archive />
											{settingWorkflowArchiveId === workflow.id
												? "Saving..."
												: workflow.archivedAt
													? "Restore"
													: "Archive"}
										</Button>
									</div>
								</Card>
							))}
						</div>
					)}
				</section>

				<section>
					<PartHead
						title="Templates of your organization"
						count={ownedWorkflowTemplates.length}
					/>
					{ownedWorkflowTemplates.length === 0 ? (
						<Empty title="No templates yet">
							Create one from a workflow. Shared templates are under Browse
							templates.
						</Empty>
					) : (
						<div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
							{ownedWorkflowTemplates.map((template) => (
								<Card key={template.id} className="flex flex-col gap-3">
									<div className="space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<h3 className="min-w-0 font-semibold wrap-anywhere">
												{template.name}
											</h3>
											<Badge>v{template.version}</Badge>
											<Badge>
												{formatTemplateVisibilityLabel(template.visibility)}
											</Badge>
											{template.archivedAt ? <Badge>Archived</Badge> : null}
										</div>
										<p className="text-secondary-foreground">
											{template.description ?? "No description yet."}
										</p>
										<Facts facts={templateFacts(template)} />
									</div>
									<div className="border-t pt-2">
										<NodeList nodes={template.nodeSamples.slice(0, 3)} />
									</div>
									<div className="mt-auto flex flex-wrap gap-2 pt-1">
										<Button
											variant="outline"
											onClick={() => onOpenEditTemplate(template)}
										>
											Edit template
										</Button>
										<Button
											variant="ghost"
											onClick={() => void onToggleTemplateArchive(template)}
											disabled={settingTemplateArchiveId === template.id}
										>
											<Archive />
											{settingTemplateArchiveId === template.id
												? "Saving..."
												: template.archivedAt
													? "Restore"
													: "Archive"}
										</Button>
									</div>
								</Card>
							))}
						</div>
					)}
				</section>
			</div>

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
