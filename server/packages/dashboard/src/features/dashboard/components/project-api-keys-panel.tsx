"use client";

import { useHydrated, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Archive, Copy } from "lucide-react";
import {
	type FormEvent,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { PageHead, PartHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { Toggle } from "@/components/ui/toggle";
import {
	createProject,
	createServiceAPIKey,
	createWorkflowAPIKey,
	setProjectArchived,
	updateServiceAPIKey,
	updateWorkflowAPIKey,
} from "@/features/dashboard/server-fns";
import type {
	DashboardData,
	GeneratedAPIKey,
	ServiceAPIKey,
	StatusMessage,
	WorkflowAPIKey,
} from "@/features/dashboard/types";
import {
	useDashboardRealtime,
	withLatestUsage,
} from "@/features/realtime/dashboard-realtime-provider";
import { cn, plural } from "@/lib/utils";
import { ArchivedButton } from "./archived-button";
import { ServiceKeyWebhooks } from "./service-key-webhooks";

type WorkflowKeyDraft = {
	name: string;
	enabled: boolean;
	agentGraphId: string;
};

type ServiceKeyDraft = {
	name: string;
	enabled: boolean;
};

function workflowKeyDraft(
	apiKey: WorkflowAPIKey,
	edits: Partial<WorkflowKeyDraft> | undefined,
): WorkflowKeyDraft {
	return {
		name: apiKey.name ?? "",
		enabled: apiKey.enabled,
		agentGraphId: apiKey.agentGraphId,
		...edits,
	};
}

function serviceKeyDraft(
	apiKey: ServiceAPIKey,
	edits: Partial<ServiceKeyDraft> | undefined,
): ServiceKeyDraft {
	return { name: apiKey.name ?? "", enabled: apiKey.enabled, ...edits };
}

// Drops the saved edits of a key, but not what was typed during the save.
function withoutSavedEdits<T>(
	drafts: Record<string, T>,
	apiKeyId: string,
	savedEdits: T | undefined,
): Record<string, T> {
	if (drafts[apiKeyId] !== savedEdits) return drafts;
	const { [apiKeyId]: _, ...rest } = drafts;
	return rest;
}

type RevealedKeyKind = "workflow" | "service";

function relativeTime(iso: string): string {
	const diff = Date.now() - new Date(iso).getTime();
	const minutes = Math.floor(diff / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d ago`;
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

function formatDateTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

function formatRateLimit(
	max: number,
	windowMs: number,
	enabled: boolean,
): string {
	if (!enabled) return "Unlimited";

	const minutes = Math.round(windowMs / 60_000);
	if (minutes >= 1_440 && minutes % 1_440 === 0) {
		return `${max.toLocaleString()} / ${minutes / 1_440}d`;
	}
	if (minutes >= 60 && minutes % 60 === 0) {
		return `${max.toLocaleString()} / ${minutes / 60}h`;
	}
	return `${max.toLocaleString()} / ${minutes}m`;
}

function formatKeyLabel(
	start: string | null,
	prefix: string | null,
	id: string,
): string {
	return start ?? prefix ?? id.slice(0, 8);
}

function formatRevealedKeyLabel(
	label: string | null,
	kind: RevealedKeyKind,
): string {
	if (label && label.trim().length > 0) {
		return label.trim();
	}

	return kind === "workflow" ? "New workflow key" : "New service key";
}

function GeneratedKeyDetails({
	revealedKey,
	copiedKeyId,
	onCopy,
}: {
	revealedKey: GeneratedAPIKey;
	copiedKeyId: string | null;
	onCopy: (key: GeneratedAPIKey) => Promise<void>;
}) {
	return (
		<div className="space-y-3">
			<code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 text-sm">
				{revealedKey.value}
			</code>
			<div className="flex flex-wrap items-center gap-2">
				<Button variant="outline" onClick={() => void onCopy(revealedKey)}>
					<Copy />
					{copiedKeyId === revealedKey.id ? "Copied" : "Copy secret"}
				</Button>
				<span className="text-sm text-muted-foreground">
					{revealedKey.name ?? "Untitled"} · public id{" "}
					{formatKeyLabel(
						revealedKey.start,
						revealedKey.prefix,
						revealedKey.id,
					)}
				</span>
			</div>
		</div>
	);
}

function GeneratedKeyCard({
	kind,
	revealedKey,
	label,
	copiedKeyId,
	onCopy,
	onDismiss,
	copyFeedback,
}: {
	kind: RevealedKeyKind;
	revealedKey: GeneratedAPIKey;
	label: string | null;
	copiedKeyId: string | null;
	onCopy: (key: GeneratedAPIKey) => Promise<void>;
	onDismiss: () => void;
	copyFeedback: StatusMessage | null;
}) {
	return (
		<Card className="space-y-3">
			<div>
				<p className="font-semibold">
					{formatRevealedKeyLabel(label, kind)} is ready
				</p>
				<p className="text-sm text-secondary-foreground">
					Store the secret before you leave this screen.
				</p>
			</div>
			{copyFeedback ? (
				<Notice tone={copyFeedback.tone}>{copyFeedback.text}</Notice>
			) : null}
			<GeneratedKeyDetails
				revealedKey={revealedKey}
				copiedKeyId={copiedKeyId}
				onCopy={onCopy}
			/>
			<Button variant="ghost" onClick={onDismiss} className="-ml-3">
				Hide secret
			</Button>
		</Card>
	);
}

function GeneratedKeyDialog({
	open,
	onClose,
	kind,
	revealedKey,
	label,
	copiedKeyId,
	onCopy,
	copyFeedback,
}: {
	open: boolean;
	onClose: () => void;
	kind: RevealedKeyKind;
	revealedKey: GeneratedAPIKey;
	label: string | null;
	copiedKeyId: string | null;
	onCopy: (key: GeneratedAPIKey) => Promise<void>;
	copyFeedback: StatusMessage | null;
}) {
	return (
		<Dialog
			open={open}
			onClose={onClose}
			keepOpen
			title={
				kind === "workflow" ? "Workflow key created" : "Service key created"
			}
			description={`Store the secret of ${formatRevealedKeyLabel(label, kind)} now. It is only shown once.`}
		>
			<DialogBody className="space-y-4">
				{copyFeedback ? (
					<Notice tone={copyFeedback.tone}>{copyFeedback.text}</Notice>
				) : null}
				<GeneratedKeyDetails
					revealedKey={revealedKey}
					copiedKeyId={copiedKeyId}
					onCopy={onCopy}
				/>
			</DialogBody>
			<DialogFooter>
				<Button onClick={onClose}>Done</Button>
			</DialogFooter>
		</Dialog>
	);
}

function KeyMetaRow({
	requestCount,
	lastRequest,
	expiresAt,
	rateLimitEnabled,
	rateLimitMax,
	rateLimitTimeWindow,
	createdAt,
	updatedAt,
}: Pick<
	WorkflowAPIKey,
	| "requestCount"
	| "lastRequest"
	| "expiresAt"
	| "rateLimitEnabled"
	| "rateLimitMax"
	| "rateLimitTimeWindow"
	| "createdAt"
	| "updatedAt"
>) {
	const isHydrated = useHydrated();
	// The server does not know the time zone and the language of the reader. The
	// empty line keeps the height.
	if (!isHydrated) return <p className="text-sm">&nbsp;</p>;

	const facts = [
		plural(requestCount, "request"),
		lastRequest ? `Last used ${relativeTime(lastRequest)}` : "Never used",
		`Rate limit ${formatRateLimit(rateLimitMax, rateLimitTimeWindow, rateLimitEnabled)}`,
		expiresAt ? `Expires ${formatDateTime(expiresAt)}` : "Never expires",
		`Created ${formatDateTime(createdAt)}`,
		`Updated ${formatDateTime(updatedAt)}`,
	];
	return (
		<ul className="flex flex-wrap gap-x-4 text-sm text-muted-foreground tabular-nums">
			{facts.map((fact) => (
				<li key={fact}>{fact}</li>
			))}
		</ul>
	);
}

function KeyHead({
	apiKey,
	fallbackName,
	saving,
	onSave,
}: {
	apiKey: WorkflowAPIKey | ServiceAPIKey;
	fallbackName: string;
	saving: boolean;
	onSave: () => void;
}) {
	return (
		<div className="flex items-start gap-3">
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-1">
				<p className="min-w-0 font-medium wrap-anywhere">
					{apiKey.name ?? fallbackName}
				</p>
				<Badge>{formatKeyLabel(apiKey.start, apiKey.prefix, apiKey.id)}</Badge>
				<Status kind={apiKey.enabled ? "done" : "off"}>
					{apiKey.enabled ? "Enabled" : "Disabled"}
				</Status>
			</div>
			<Button variant="outline" onClick={onSave} disabled={saving}>
				{saving ? "Saving..." : "Save"}
			</Button>
		</div>
	);
}

export function ProjectAPIKeysPanel({
	title,
	dashboard,
	showArchived,
}: {
	title: string;
	dashboard: DashboardData;
	showArchived: boolean;
}) {
	const router = useRouter();
	const { apiKeyUsage } = useDashboardRealtime();
	const createProjectFn = useServerFn(createProject);
	const createWorkflowAPIKeyFn = useServerFn(createWorkflowAPIKey);
	const updateWorkflowAPIKeyFn = useServerFn(updateWorkflowAPIKey);
	const createServiceAPIKeyFn = useServerFn(createServiceAPIKey);
	const updateServiceAPIKeyFn = useServerFn(updateServiceAPIKey);
	const setProjectArchivedFn = useServerFn(setProjectArchived);

	const [selectedProjectId, setSelectedProjectId] = useState(
		dashboard.projects[0]?.id ?? "",
	);
	const [newProjectName, setNewProjectName] = useState("");
	const [newWorkflowKeyName, setNewWorkflowKeyName] = useState("");
	const [newWorkflowKeyWorkflowId, setNewWorkflowKeyWorkflowId] = useState(
		dashboard.workflows[0]?.id ?? "",
	);
	const [newServiceKeyName, setNewServiceKeyName] = useState("");
	// Only the fields that the operator changed and did not save yet. All other
	// fields show the loader data.
	const [workflowKeyDrafts, setWorkflowKeyDrafts] = useState<
		Record<string, Partial<WorkflowKeyDraft>>
	>({});
	const [serviceKeyDrafts, setServiceKeyDrafts] = useState<
		Record<string, Partial<ServiceKeyDraft>>
	>({});
	const [panelMessage, setPanelMessage] = useState<StatusMessage | null>(null);
	const [revealedKey, setRevealedKey] = useState<GeneratedAPIKey | null>(null);
	const [revealedKeyLabel, setRevealedKeyLabel] = useState<string | null>(null);
	const [revealedKeyKind, setRevealedKeyKind] =
		useState<RevealedKeyKind | null>(null);
	const [revealedKeyProjectId, setRevealedKeyProjectId] = useState<
		string | null
	>(null);
	const [isRevealDialogOpen, setIsRevealDialogOpen] = useState(false);
	const listedRevealedKeyIdRef = useRef<string | null>(null);
	const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);
	const [copyFeedback, setCopyFeedback] = useState<StatusMessage | null>(null);

	const [creatingProject, setCreatingProject] = useState(false);
	const [creatingWorkflowKey, setCreatingWorkflowKey] = useState(false);
	const [creatingServiceKey, setCreatingServiceKey] = useState(false);
	const [savingWorkflowKeyId, setSavingWorkflowKeyId] = useState<string | null>(
		null,
	);
	const [savingServiceKeyId, setSavingServiceKeyId] = useState<string | null>(
		null,
	);
	const [settingProjectArchiveId, setSettingProjectArchiveId] = useState<
		string | null
	>(null);
	const activeWorkflows = useMemo(
		() =>
			dashboard.workflows.filter((workflow) => workflow.archivedAt === null),
		[dashboard.workflows],
	);

	const refresh = async () => {
		await router.invalidate();
	};

	const clearRevealedKey = useEffectEvent(() => {
		setRevealedKey(null);
		setRevealedKeyLabel(null);
		setRevealedKeyKind(null);
		setRevealedKeyProjectId(null);
		setIsRevealDialogOpen(false);
		setCopiedKeyId(null);
		setCopyFeedback(null);
	});

	const showRevealedKey = (
		apiKey: GeneratedAPIKey,
		kind: RevealedKeyKind,
		projectId: string,
	) => {
		setRevealedKey(apiKey);
		setRevealedKeyLabel(apiKey.name);
		setRevealedKeyKind(kind);
		setRevealedKeyProjectId(projectId);
		setIsRevealDialogOpen(true);
		setCopiedKeyId(null);
		setCopyFeedback(null);
		void refresh();
	};

	useEffect(() => {
		setSelectedProjectId((current) =>
			dashboard.projects.some((project) => project.id === current)
				? current
				: (dashboard.projects[0]?.id ?? ""),
		);
		setNewWorkflowKeyWorkflowId((current) =>
			activeWorkflows.some((workflow) => workflow.id === current)
				? current
				: (activeWorkflows[0]?.id ?? ""),
		);
	}, [activeWorkflows, dashboard.projects]);

	useEffect(() => {
		if (!revealedKey) {
			return;
		}

		const isListed =
			dashboard.workflowApiKeys.some(
				(apiKey) => apiKey.id === revealedKey.id,
			) ||
			dashboard.serviceApiKeys.some((apiKey) => apiKey.id === revealedKey.id);
		// A new key is not in the list until the loader has run. Only a key that
		// was there and is gone takes its secret with it.
		if (isListed) {
			listedRevealedKeyIdRef.current = revealedKey.id;
		} else if (listedRevealedKeyIdRef.current === revealedKey.id) {
			clearRevealedKey();
		}
	}, [dashboard.serviceApiKeys, dashboard.workflowApiKeys, revealedKey]);

	const selectedProject =
		dashboard.projects.find((project) => project.id === selectedProjectId) ??
		null;
	const isSelectedProjectArchived = Boolean(selectedProject?.archivedAt);
	const workflowKeysForProject = useMemo(
		() =>
			dashboard.workflowApiKeys.filter(
				(apiKey) => apiKey.projectId === selectedProjectId,
			),
		[dashboard.workflowApiKeys, selectedProjectId],
	);
	const serviceKeysForProject = useMemo(
		() =>
			dashboard.serviceApiKeys.filter(
				(apiKey) => apiKey.projectId === selectedProjectId,
			),
		[dashboard.serviceApiKeys, selectedProjectId],
	);
	const workflowOptionsForKey = (apiKey: WorkflowAPIKey) => {
		const currentWorkflow = activeWorkflows.find(
			(workflow) => workflow.id === apiKey.agentGraphId,
		);
		if (currentWorkflow) {
			return activeWorkflows;
		}

		if (!apiKey.workflowArchivedAt || !apiKey.workflowName) {
			return activeWorkflows;
		}

		return [
			...activeWorkflows,
			{
				id: apiKey.agentGraphId,
				name: apiKey.workflowName,
				archivedAt: apiKey.workflowArchivedAt,
			},
		];
	};

	const copySecret = async (apiKey: GeneratedAPIKey) => {
		try {
			await navigator.clipboard.writeText(apiKey.value);
			setCopiedKeyId(apiKey.id);
			setCopyFeedback({
				tone: "success",
				text: "Secret copied to clipboard.",
			});
			window.setTimeout(() => {
				setCopiedKeyId((current) => (current === apiKey.id ? null : current));
			}, 2_000);
		} catch {
			setCopyFeedback({
				tone: "error",
				text: "Clipboard access is blocked here. Copy the secret manually before closing this view.",
			});
		}
	};

	const handleCreateProject = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const name = newProjectName.trim();
		if (!name) {
			setPanelMessage({
				tone: "error",
				text: "Enter a project name first.",
			});
			return;
		}

		setCreatingProject(true);
		setPanelMessage(null);
		try {
			const project = await createProjectFn({
				data: { name },
			});
			setNewProjectName("");
			setSelectedProjectId(project.id);
			setPanelMessage({
				tone: "success",
				text: `${project.name} is ready for workflow and service keys.`,
			});
			await refresh();
		} catch (error) {
			setPanelMessage({
				tone: "error",
				text:
					error instanceof Error ? error.message : "Failed to create project.",
			});
		} finally {
			setCreatingProject(false);
		}
	};

	const handleToggleProjectArchive = async () => {
		if (!selectedProject) {
			return;
		}

		setSettingProjectArchiveId(selectedProject.id);
		setPanelMessage(null);
		try {
			await setProjectArchivedFn({
				data: {
					projectId: selectedProject.id,
					archived: !selectedProject.archivedAt,
				},
			});
			toast.success(
				selectedProject.archivedAt
					? `${selectedProject.name} restored.`
					: `${selectedProject.name} archived.`,
			);
			await refresh();
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to update project archive state.",
			);
		} finally {
			setSettingProjectArchiveId(null);
		}
	};

	const handleCreateWorkflowKey = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!selectedProject) {
			setPanelMessage({
				tone: "error",
				text: "Choose a project before creating a workflow key.",
			});
			return;
		}
		if (selectedProject.archivedAt) {
			setPanelMessage({
				tone: "error",
				text: "Restore this project before issuing new workflow keys.",
			});
			return;
		}
		const name = newWorkflowKeyName.trim();
		if (!name || !newWorkflowKeyWorkflowId) {
			setPanelMessage({
				tone: "error",
				text: "Add a key name and choose a workflow first.",
			});
			return;
		}

		setCreatingWorkflowKey(true);
		setPanelMessage(null);
		try {
			const createdKey = await createWorkflowAPIKeyFn({
				data: {
					projectId: selectedProject.id,
					name,
					agentGraphId: newWorkflowKeyWorkflowId,
				},
			});
			setNewWorkflowKeyName("");
			showRevealedKey(createdKey, "workflow", selectedProject.id);
			setPanelMessage({
				tone: "success",
				text: `Workflow key ${createdKey.name ?? "Untitled"} created for ${selectedProject.name}.`,
			});
		} catch (error) {
			setPanelMessage({
				tone: "error",
				text:
					error instanceof Error
						? error.message
						: "Failed to create workflow API key.",
			});
		} finally {
			setCreatingWorkflowKey(false);
		}
	};

	const handleCreateServiceKey = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!selectedProject) {
			setPanelMessage({
				tone: "error",
				text: "Choose a project before creating a service key.",
			});
			return;
		}
		if (selectedProject.archivedAt) {
			setPanelMessage({
				tone: "error",
				text: "Restore this project before issuing new service keys.",
			});
			return;
		}
		const name = newServiceKeyName.trim();
		if (!name) {
			setPanelMessage({
				tone: "error",
				text: "Add a key name first.",
			});
			return;
		}

		setCreatingServiceKey(true);
		setPanelMessage(null);
		try {
			const createdKey = await createServiceAPIKeyFn({
				data: {
					projectId: selectedProject.id,
					name,
				},
			});
			setNewServiceKeyName("");
			showRevealedKey(createdKey, "service", selectedProject.id);
			setPanelMessage({
				tone: "success",
				text: `Service key ${createdKey.name ?? "Untitled"} created for ${selectedProject.name}.`,
			});
		} catch (error) {
			setPanelMessage({
				tone: "error",
				text:
					error instanceof Error
						? error.message
						: "Failed to create service API key.",
			});
		} finally {
			setCreatingServiceKey(false);
		}
	};

	const handleSaveWorkflowKey = async (apiKey: WorkflowAPIKey) => {
		const edits = workflowKeyDrafts[apiKey.id];
		const draft = workflowKeyDraft(apiKey, edits);
		if (!draft.name.trim() || !draft.agentGraphId) {
			setPanelMessage({
				tone: "error",
				text: "Workflow keys need a name and bound workflow.",
			});
			return;
		}

		setSavingWorkflowKeyId(apiKey.id);
		setPanelMessage(null);
		try {
			await updateWorkflowAPIKeyFn({
				data: {
					apiKeyId: apiKey.id,
					name: draft.name.trim(),
					enabled: draft.enabled,
					agentGraphId: draft.agentGraphId,
				},
			});
			setPanelMessage({
				tone: "success",
				text: `${draft.name.trim()} updated.`,
			});
			await refresh();
			setWorkflowKeyDrafts((current) =>
				withoutSavedEdits(current, apiKey.id, edits),
			);
		} catch (error) {
			setPanelMessage({
				tone: "error",
				text:
					error instanceof Error
						? error.message
						: "Failed to update workflow API key.",
			});
		} finally {
			setSavingWorkflowKeyId(null);
		}
	};

	const handleSaveServiceKey = async (apiKey: ServiceAPIKey) => {
		const edits = serviceKeyDrafts[apiKey.id];
		const draft = serviceKeyDraft(apiKey, edits);
		if (!draft.name.trim()) {
			setPanelMessage({
				tone: "error",
				text: "Service keys need a name.",
			});
			return;
		}

		setSavingServiceKeyId(apiKey.id);
		setPanelMessage(null);
		try {
			await updateServiceAPIKeyFn({
				data: {
					apiKeyId: apiKey.id,
					name: draft.name.trim(),
					enabled: draft.enabled,
				},
			});
			setPanelMessage({
				tone: "success",
				text: `${draft.name.trim()} updated.`,
			});
			await refresh();
			setServiceKeyDrafts((current) =>
				withoutSavedEdits(current, apiKey.id, edits),
			);
		} catch (error) {
			setPanelMessage({
				tone: "error",
				text:
					error instanceof Error
						? error.message
						: "Failed to update service API key.",
			});
		} finally {
			setSavingServiceKeyId(null);
		}
	};

	return (
		<>
			<PageHead title={title}>
				<ArchivedButton showArchived={showArchived} />
			</PageHead>
			{panelMessage ? (
				<Notice tone={panelMessage.tone} className="mb-6">
					{panelMessage.text}
				</Notice>
			) : null}
			{revealedKey && revealedKeyKind ? (
				<GeneratedKeyDialog
					open={isRevealDialogOpen}
					onClose={() => setIsRevealDialogOpen(false)}
					kind={revealedKeyKind}
					revealedKey={revealedKey}
					label={revealedKeyLabel}
					copiedKeyId={copiedKeyId}
					onCopy={copySecret}
					copyFeedback={copyFeedback}
				/>
			) : null}

			<div className="grid gap-x-12 gap-y-8 lg:grid-cols-[280px_minmax(0,1fr)]">
				<section>
					<PartHead title="Projects" count={dashboard.projects.length} />
					{dashboard.projects.length === 0 ? (
						<Empty title="No projects yet">
							Create the first project to add keys.
						</Empty>
					) : (
						<div className="-mx-2">
							{dashboard.projects.map((project) => {
								const isSelected = project.id === selectedProjectId;
								return (
									<button
										key={project.id}
										type="button"
										aria-current={isSelected}
										onClick={() => setSelectedProjectId(project.id)}
										className={cn(
											"relative block w-full rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-muted",
											isSelected &&
												"bg-muted before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:bg-here",
										)}
									>
										<span className="flex flex-wrap items-center gap-2">
											<span
												className={cn(
													"min-w-0 wrap-anywhere",
													isSelected && "font-medium",
												)}
											>
												{project.name}
											</span>
											{project.archivedAt ? <Badge>Archived</Badge> : null}
										</span>
										<span className="block text-sm text-muted-foreground tabular-nums">
											{plural(project.workflowApiKeyCount, "workflow key")},{" "}
											{plural(project.serviceApiKeyCount, "service key")}
										</span>
									</button>
								);
							})}
						</div>
					)}
					<form
						className="mt-4 flex gap-2"
						onSubmit={(event) => void handleCreateProject(event)}
					>
						<Input
							aria-label="Name of the new project"
							value={newProjectName}
							onChange={(event) => setNewProjectName(event.target.value)}
							placeholder="Warehouse intake"
						/>
						<Button type="submit" disabled={creatingProject}>
							{creatingProject ? "Creating..." : "Create project"}
						</Button>
					</form>
				</section>

				{selectedProject ? (
					<div className="min-w-0 space-y-10">
						<div className="flex flex-wrap items-center gap-2 border-b pb-3">
							<h2 className="mr-auto min-w-0 text-lg font-semibold wrap-anywhere">
								{selectedProject.name}
							</h2>
							<Button
								variant="outline"
								onClick={() => void handleToggleProjectArchive()}
								disabled={settingProjectArchiveId === selectedProject.id}
							>
								<Archive />
								{settingProjectArchiveId === selectedProject.id
									? "Saving..."
									: selectedProject.archivedAt
										? "Restore project"
										: "Archive project"}
							</Button>
							{selectedProject.archivedAt ? (
								<p className="w-full text-sm text-secondary-foreground">
									This project is archived. Restore it to add keys.
								</p>
							) : null}
						</div>

						<section>
							<PartHead
								title="Workflow keys"
								count={workflowKeysForProject.length}
							/>
							<form
								className="mb-4 flex flex-col gap-2 sm:flex-row"
								onSubmit={(event) => void handleCreateWorkflowKey(event)}
							>
								<Input
									aria-label="Name of the new workflow key"
									value={newWorkflowKeyName}
									onChange={(event) =>
										setNewWorkflowKeyName(event.target.value)
									}
									placeholder="Dock intake key"
									disabled={isSelectedProjectArchived}
								/>
								<Select
									value={newWorkflowKeyWorkflowId}
									onValueChange={setNewWorkflowKeyWorkflowId}
									disabled={
										isSelectedProjectArchived || activeWorkflows.length === 0
									}
								>
									<SelectTrigger aria-label="Workflow of the new key">
										<SelectValue placeholder="Choose a workflow" />
									</SelectTrigger>
									<SelectContent>
										{activeWorkflows.map((workflow) => (
											<SelectItem key={workflow.id} value={workflow.id}>
												{workflow.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<Button
									type="submit"
									variant="outline"
									disabled={
										isSelectedProjectArchived ||
										creatingWorkflowKey ||
										activeWorkflows.length === 0
									}
								>
									{creatingWorkflowKey ? "Creating..." : "Create workflow key"}
								</Button>
							</form>
							<div className="space-y-3">
								{revealedKey &&
								revealedKeyKind === "workflow" &&
								revealedKeyProjectId === selectedProjectId ? (
									<GeneratedKeyCard
										kind="workflow"
										revealedKey={revealedKey}
										label={revealedKeyLabel}
										copiedKeyId={copiedKeyId}
										onCopy={copySecret}
										onDismiss={clearRevealedKey}
										copyFeedback={copyFeedback}
									/>
								) : null}
								{workflowKeysForProject.length === 0 ? (
									<Empty title="No workflow keys in this project yet">
										A workflow key runs its workflow on every upload.
									</Empty>
								) : null}
								{workflowKeysForProject.map((apiKey) => {
									const edits = workflowKeyDrafts[apiKey.id];
									const draft = workflowKeyDraft(apiKey, edits);
									const edit = (changes: Partial<WorkflowKeyDraft>) =>
										setWorkflowKeyDrafts((current) => ({
											...current,
											[apiKey.id]: { ...edits, ...changes },
										}));

									return (
										<Card key={apiKey.id} className="space-y-3">
											<KeyHead
												apiKey={apiKey}
												fallbackName="Untitled workflow key"
												saving={savingWorkflowKeyId === apiKey.id}
												onSave={() => void handleSaveWorkflowKey(apiKey)}
											/>
											<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
												<Input
													aria-label="Name"
													value={draft.name}
													onChange={(event) =>
														edit({ name: event.target.value })
													}
												/>
												<Select
													value={draft.agentGraphId}
													onValueChange={(agentGraphId) =>
														edit({ agentGraphId })
													}
												>
													<SelectTrigger aria-label="Workflow">
														<SelectValue placeholder="Choose a workflow" />
													</SelectTrigger>
													<SelectContent>
														{workflowOptionsForKey(apiKey).map((workflow) => (
															<SelectItem key={workflow.id} value={workflow.id}>
																{workflow.name}
																{workflow.archivedAt ? " (archived)" : ""}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
												<Toggle
													pressed={draft.enabled}
													onPressedChange={(enabled) => edit({ enabled })}
												>
													{draft.enabled ? "Enabled" : "Disabled"}
												</Toggle>
											</div>
											<KeyMetaRow
												{...withLatestUsage(apiKey, apiKeyUsage[apiKey.id])}
											/>
										</Card>
									);
								})}
							</div>
						</section>

						<section>
							<PartHead
								title="Service keys"
								count={serviceKeysForProject.length}
							/>
							<form
								className="mb-4 flex flex-col gap-2 sm:flex-row"
								onSubmit={(event) => void handleCreateServiceKey(event)}
							>
								<Input
									aria-label="Name of the new service key"
									value={newServiceKeyName}
									onChange={(event) => setNewServiceKeyName(event.target.value)}
									placeholder="Warehouse backend"
									disabled={isSelectedProjectArchived}
								/>
								<Button
									type="submit"
									variant="outline"
									disabled={isSelectedProjectArchived || creatingServiceKey}
								>
									{creatingServiceKey ? "Creating..." : "Create service key"}
								</Button>
							</form>
							<div className="space-y-3">
								{revealedKey &&
								revealedKeyKind === "service" &&
								revealedKeyProjectId === selectedProjectId ? (
									<GeneratedKeyCard
										kind="service"
										revealedKey={revealedKey}
										label={revealedKeyLabel}
										copiedKeyId={copiedKeyId}
										onCopy={copySecret}
										onDismiss={clearRevealedKey}
										copyFeedback={copyFeedback}
									/>
								) : null}
								{serviceKeysForProject.length === 0 ? (
									<Empty title="No service keys in this project yet">
										A service key lets a trusted system use every workflow of
										the project.
									</Empty>
								) : null}
								{serviceKeysForProject.map((apiKey) => {
									const edits = serviceKeyDrafts[apiKey.id];
									const draft = serviceKeyDraft(apiKey, edits);
									const edit = (changes: Partial<ServiceKeyDraft>) =>
										setServiceKeyDrafts((current) => ({
											...current,
											[apiKey.id]: { ...edits, ...changes },
										}));

									return (
										<Card key={apiKey.id} className="space-y-3">
											<KeyHead
												apiKey={apiKey}
												fallbackName="Untitled service key"
												saving={savingServiceKeyId === apiKey.id}
												onSave={() => void handleSaveServiceKey(apiKey)}
											/>
											<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
												<Input
													aria-label="Name"
													value={draft.name}
													onChange={(event) =>
														edit({ name: event.target.value })
													}
												/>
												<Toggle
													pressed={draft.enabled}
													onPressedChange={(enabled) => edit({ enabled })}
												>
													{draft.enabled ? "Enabled" : "Disabled"}
												</Toggle>
											</div>
											<KeyMetaRow
												{...withLatestUsage(apiKey, apiKeyUsage[apiKey.id])}
											/>
											<ServiceKeyWebhooks
												apiKeyId={apiKey.id}
												readOnly={isSelectedProjectArchived}
											/>
										</Card>
									);
								})}
							</div>
						</section>
					</div>
				) : null}
			</div>
		</>
	);
}
