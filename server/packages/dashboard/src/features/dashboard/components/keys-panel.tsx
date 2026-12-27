import { useHydrated, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Archive, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHead, PartHead } from "@/components/page-head";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Status } from "@/components/ui/status";
import { setProjectArchived } from "@/features/dashboard/server-fns";
import type { DashboardData } from "@/features/dashboard/types";
import {
	useDashboardRealtime,
	withLatestUsage,
} from "@/features/realtime/dashboard-realtime-provider";
import { timeAgo } from "@/lib/time";
import { cn, errorMessage, plural } from "@/lib/utils";
import { ArchivedButton } from "./archived-button";
import {
	type APIKey,
	KeyDialog,
	NewKeyDialog,
	NewProjectDialog,
	requestWindow,
} from "./key-dialogs";

type Project = DashboardData["projects"][number];

const columnsClassName =
	"lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem_6.5rem_6rem_1rem]";

function KeyRow({ apiKey, onOpen }: { apiKey: APIKey; onOpen: () => void }) {
	// The server does not know the time of the reader.
	const isHydrated = useHydrated();
	const lastUsed = apiKey.lastRequest
		? isHydrated
			? timeAgo(apiKey.lastRequest)
			: null
		: "Never";
	const runs =
		apiKey.kind === "service"
			? "Every workflow"
			: `${apiKey.workflowName ?? "No workflow"}${apiKey.workflowArchivedAt ? " (archived)" : ""}`;
	return (
		<li className="border-b">
			<button
				type="button"
				className={cn(
					"grid w-full grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-4 rounded-sm py-2.5 text-left transition-colors hover:bg-muted",
					columnsClassName,
				)}
				onClick={onOpen}
			>
				<span className="min-w-0">
					<span className="block truncate font-medium">
						{apiKey.name ?? "Key without a name"}
					</span>
					<span className="block truncate text-sm text-muted-foreground">
						{apiKey.kind === "service" ? "Service key" : "Workflow key"} ·{" "}
						{apiKey.start ?? apiKey.prefix ?? apiKey.id.slice(0, 8)}
					</span>
					<span className="block truncate text-sm text-muted-foreground lg:hidden">
						{runs}
					</span>
					<span className="block truncate text-sm text-muted-foreground tabular-nums lg:hidden">
						{plural(apiKey.requestCount, "request")}
						{requestWindow(apiKey)}
					</span>
				</span>
				<span className="hidden truncate text-sm text-secondary-foreground lg:block">
					{runs}
				</span>
				<Status kind={apiKey.enabled ? "done" : "off"}>
					{apiKey.enabled ? "Enabled" : "Disabled"}
				</Status>
				<span className="hidden text-sm text-muted-foreground tabular-nums lg:block">
					{apiKey.requestCount.toLocaleString("en-GB")}
					{requestWindow(apiKey)}
				</span>
				<span className="hidden text-sm text-muted-foreground tabular-nums lg:block">
					{lastUsed}
				</span>
				<ChevronRight aria-hidden="true" className="text-muted-foreground" />
			</button>
		</li>
	);
}

function ProjectList({
	projects,
	selectedId,
	onSelect,
	onNew,
}: {
	projects: Project[];
	selectedId: string;
	onSelect: (projectId: string) => void;
	onNew: () => void;
}) {
	return (
		<nav aria-label="Projects">
			<PartHead title="Projects" count={projects.length}>
				<Button variant="outline" size="sm" onClick={onNew}>
					<Plus />
					New project
				</Button>
			</PartHead>
			<ul className="-mx-2">
				{projects.map((project) => {
					const isSelected = project.id === selectedId;
					return (
						<li key={project.id}>
							<button
								type="button"
								aria-current={isSelected || undefined}
								onClick={() => onSelect(project.id)}
								className={cn(
									"relative flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-muted",
									isSelected &&
										"bg-muted font-medium before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-sm before:bg-here",
								)}
							>
								<span className="min-w-0 wrap-anywhere">{project.name}</span>
								{project.archivedAt ? <Badge>Archived</Badge> : null}
								<span className="ml-auto text-sm font-normal text-muted-foreground tabular-nums">
									{project.workflowApiKeyCount + project.serviceApiKeyCount}
								</span>
							</button>
						</li>
					);
				})}
			</ul>
		</nav>
	);
}

type OpenDialog =
	| { kind: "new-project" }
	| { kind: "new-key" }
	| { kind: "key"; id: string }
	| null;

export function KeysPanel({
	dashboard,
	showArchived,
}: {
	dashboard: DashboardData;
	showArchived: boolean;
}) {
	const router = useRouter();
	const { apiKeyUsage } = useDashboardRealtime();
	const setProjectArchivedFn = useServerFn(setProjectArchived);
	const { projects } = dashboard;
	const [chosenProjectId, setChosenProjectId] = useState<string | null>(null);
	const [openDialog, setOpenDialog] = useState<OpenDialog>(null);
	const [isArchiving, setIsArchiving] = useState(false);

	const project =
		projects.find(({ id }) => id === chosenProjectId) ?? projects[0] ?? null;
	const isArchived = Boolean(project?.archivedAt);
	const workflows = dashboard.workflows.filter(
		(workflow) => workflow.archivedAt === null,
	);
	const apiKeys = [...dashboard.workflowApiKeys, ...dashboard.serviceApiKeys]
		.filter((apiKey) => apiKey.projectId === project?.id)
		.map((apiKey): APIKey => withLatestUsage(apiKey, apiKeyUsage[apiKey.id]));
	const openKey =
		openDialog?.kind === "key"
			? apiKeys.find((apiKey) => apiKey.id === openDialog.id)
			: undefined;
	const closeDialog = () => setOpenDialog(null);

	const toggleArchive = async (target: Project) => {
		setIsArchiving(true);
		try {
			await setProjectArchivedFn({
				data: { projectId: target.id, archived: !target.archivedAt },
			});
			toast.success(
				`${target.name} ${target.archivedAt ? "restored" : "archived"}`,
			);
			await router.invalidate();
		} catch (error) {
			toast.error(errorMessage(error, "The project could not be changed."));
		} finally {
			setIsArchiving(false);
		}
	};

	return (
		<>
			<PageHead title="Keys">
				<ArchivedButton showArchived={showArchived} />
				{project ? (
					<Button
						disabled={isArchived}
						title={isArchived ? "Restore the project first" : undefined}
						onClick={() => setOpenDialog({ kind: "new-key" })}
					>
						<Plus />
						New key
					</Button>
				) : null}
			</PageHead>

			{project ? (
				<div className="grid gap-x-12 gap-y-8 lg:grid-cols-[256px_minmax(0,1fr)]">
					<ProjectList
						projects={projects}
						selectedId={project.id}
						onSelect={setChosenProjectId}
						onNew={() => setOpenDialog({ kind: "new-project" })}
					/>
					<section className="min-w-0">
						<PartHead title={project.name} count={apiKeys.length}>
							<Button
								variant="ghost"
								size="sm"
								className="-mr-2"
								disabled={isArchiving}
								onClick={() => void toggleArchive(project)}
							>
								<Archive />
								{isArchived ? "Restore project" : "Archive project"}
							</Button>
						</PartHead>
						{apiKeys.length === 0 ? (
							<Empty title="No keys yet">
								{isArchived ? null : (
									<Button
										variant="outline"
										className="mt-2"
										onClick={() => setOpenDialog({ kind: "new-key" })}
									>
										Create the first key
									</Button>
								)}
							</Empty>
						) : (
							<>
								<div
									aria-hidden="true"
									className={cn(
										"hidden gap-x-4 pb-2 text-sm text-muted-foreground lg:grid",
										columnsClassName,
									)}
								>
									<span>Key</span>
									<span>Workflow</span>
									<span>State</span>
									<span>Requests</span>
									<span>Last used</span>
								</div>
								<ul className="border-t">
									{apiKeys.map((apiKey) => (
										<KeyRow
											key={apiKey.id}
											apiKey={apiKey}
											onOpen={() =>
												setOpenDialog({ kind: "key", id: apiKey.id })
											}
										/>
									))}
								</ul>
							</>
						)}
					</section>
				</div>
			) : (
				<Empty title="No projects yet">
					<Button
						className="mt-2"
						onClick={() => setOpenDialog({ kind: "new-project" })}
					>
						<Plus />
						New project
					</Button>
				</Empty>
			)}

			{openDialog?.kind === "new-project" ? (
				<NewProjectDialog
					onCreated={setChosenProjectId}
					onClose={closeDialog}
				/>
			) : null}
			{openDialog?.kind === "new-key" && project ? (
				<NewKeyDialog
					project={project}
					workflows={workflows}
					onClose={closeDialog}
				/>
			) : null}
			{openKey ? (
				<KeyDialog
					key={openKey.id}
					apiKey={openKey}
					workflows={workflows}
					isProjectArchived={isArchived}
					onClose={closeDialog}
				/>
			) : null}
		</>
	);
}
