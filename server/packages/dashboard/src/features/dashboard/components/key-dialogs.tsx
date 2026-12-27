import { useHydrated, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	createProject,
	createServiceAPIKey,
	createWorkflowAPIKey,
	updateServiceAPIKey,
	updateWorkflowAPIKey,
} from "@/features/dashboard/server-fns";
import type {
	DashboardData,
	GeneratedAPIKey,
	ServiceAPIKey,
	WorkflowAPIKey,
} from "@/features/dashboard/types";
import { fullTime } from "@/lib/time";
import { errorMessage } from "@/lib/utils";
import { SecretField } from "./secret-field";
import { ServiceKeyWebhooks } from "./service-key-webhooks";

export type APIKey = WorkflowAPIKey | ServiceAPIKey;
type Project = DashboardData["projects"][number];
type WorkflowOption = Pick<
	DashboardData["workflows"][number],
	"id" | "name" | "archivedAt"
>;

function WorkflowField({
	value,
	workflows,
	onChange,
}: {
	value: string;
	workflows: WorkflowOption[];
	onChange: (workflowId: string) => void;
}) {
	const id = useId();
	return (
		<div>
			<Label htmlFor={id}>Workflow</Label>
			<Select value={value} onValueChange={onChange}>
				<SelectTrigger id={id}>
					<SelectValue placeholder="Choose a workflow" />
				</SelectTrigger>
				<SelectContent>
					{workflows.map((workflow) => (
						<SelectItem key={workflow.id} value={workflow.id}>
							{workflow.name}
							{workflow.archivedAt ? " (archived)" : ""}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

function NameField({
	value,
	placeholder,
	onChange,
}: {
	value: string;
	placeholder?: string;
	onChange: (name: string) => void;
}) {
	const id = useId();
	return (
		<div>
			<Label htmlFor={id}>Name</Label>
			<Input
				id={id}
				value={value}
				placeholder={placeholder}
				autoComplete="off"
				onChange={(event) => onChange(event.target.value)}
			/>
		</div>
	);
}

export function NewProjectDialog({
	onCreated,
	onClose,
}: {
	onCreated: (projectId: string) => void;
	onClose: () => void;
}) {
	const router = useRouter();
	const createProjectFn = useServerFn(createProject);
	const [name, setName] = useState("");
	const [isCreating, setIsCreating] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	const create = async (event: FormEvent) => {
		event.preventDefault();
		if (!name.trim() || isCreating) return;
		setIsCreating(true);
		setProblem(null);
		try {
			const project = await createProjectFn({ data: { name: name.trim() } });
			await router.invalidate();
			onCreated(project.id);
			onClose();
		} catch (error) {
			setProblem(errorMessage(error, "The project could not be created."));
			setIsCreating(false);
		}
	};

	return (
		<Dialog open onClose={onClose} busy={isCreating} title="New project">
			<form className="contents" onSubmit={(event) => void create(event)}>
				<DialogBody className="space-y-4">
					{problem ? <Notice tone="error">{problem}</Notice> : null}
					<NameField
						value={name}
						placeholder="Warehouse intake"
						onChange={setName}
					/>
				</DialogBody>
				<DialogFooter>
					<Button variant="outline" onClick={onClose} disabled={isCreating}>
						Cancel
					</Button>
					<Button type="submit" disabled={isCreating || !name.trim()}>
						{isCreating ? "Creating..." : "Create project"}
					</Button>
				</DialogFooter>
			</form>
		</Dialog>
	);
}

const keyKinds = [
	{
		kind: "workflow",
		label: "Workflow key",
		can: "Runs one workflow on every picture it sends",
		placeholder: "Dock intake key",
	},
	{
		kind: "service",
		label: "Service key",
		can: "Uses every workflow of the project",
		placeholder: "Warehouse backend",
	},
] as const;

/** Asks for the new key, then shows its secret in the same place. */
export function NewKeyDialog({
	project,
	workflows,
	onClose,
}: {
	project: Project;
	/** The workflows that are not archived. */
	workflows: WorkflowOption[];
	onClose: () => void;
}) {
	const router = useRouter();
	const createWorkflowKeyFn = useServerFn(createWorkflowAPIKey);
	const createServiceKeyFn = useServerFn(createServiceAPIKey);
	const [kind, setKind] = useState<APIKey["kind"]>(
		workflows.length > 0 ? "workflow" : "service",
	);
	const [name, setName] = useState("");
	const [workflowId, setWorkflowId] = useState(workflows[0]?.id ?? "");
	const [isCreating, setIsCreating] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [created, setCreated] = useState<GeneratedAPIKey | null>(null);
	const isReady = Boolean(name.trim() && (kind === "service" || workflowId));

	const create = async (event: FormEvent) => {
		event.preventDefault();
		if (!isReady || isCreating) return;
		setIsCreating(true);
		setProblem(null);
		const data = { projectId: project.id, name: name.trim() };
		try {
			setCreated(
				kind === "workflow"
					? await createWorkflowKeyFn({
							data: { ...data, agentGraphId: workflowId },
						})
					: await createServiceKeyFn({ data }),
			);
			void router.invalidate();
		} catch (error) {
			setProblem(errorMessage(error, "The key could not be created."));
		} finally {
			setIsCreating(false);
		}
	};

	if (created) {
		return (
			<Dialog
				open
				onClose={onClose}
				keepOpen
				title={`${created.name ?? "The key"} is ready`}
				description="Store the secret now. It is only shown once."
			>
				<DialogBody>
					<SecretField value={created.value} />
				</DialogBody>
				<DialogFooter>
					<Button onClick={onClose}>Done</Button>
				</DialogFooter>
			</Dialog>
		);
	}

	return (
		<Dialog
			open
			onClose={onClose}
			busy={isCreating}
			keepOpen={name.trim().length > 0}
			title={`New key in ${project.name}`}
		>
			<form className="contents" onSubmit={(event) => void create(event)}>
				<DialogBody className="space-y-4">
					{problem ? <Notice tone="error">{problem}</Notice> : null}
					<fieldset className="grid gap-2 sm:grid-cols-2">
						<legend className="sr-only">Type of key</legend>
						{keyKinds.map((option) => (
							<label
								key={option.kind}
								className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors has-checked:border-foreground has-disabled:cursor-not-allowed has-disabled:opacity-50"
							>
								<input
									type="radio"
									name="kind"
									value={option.kind}
									checked={kind === option.kind}
									disabled={
										option.kind === "workflow" && workflows.length === 0
									}
									onChange={() => setKind(option.kind)}
									className="mt-0.5 size-4 shrink-0 accent-primary"
								/>
								<span>
									<span className="block font-medium">{option.label}</span>
									<span className="block text-sm text-muted-foreground">
										{option.can}
									</span>
								</span>
							</label>
						))}
					</fieldset>
					<NameField
						value={name}
						placeholder={
							keyKinds.find((option) => option.kind === kind)?.placeholder
						}
						onChange={setName}
					/>
					{kind === "workflow" ? (
						<WorkflowField
							value={workflowId}
							workflows={workflows}
							onChange={setWorkflowId}
						/>
					) : null}
				</DialogBody>
				<DialogFooter>
					<Button variant="outline" onClick={onClose} disabled={isCreating}>
						Cancel
					</Button>
					<Button type="submit" disabled={isCreating || !isReady}>
						{isCreating ? "Creating..." : "Create key"}
					</Button>
				</DialogFooter>
			</form>
		</Dialog>
	);
}

/**
 * " in 24 h". A key with a rate limit counts its requests again from 1 when its
 * window is over, so the count says which window it is about.
 */
export function requestWindow({
	rateLimitEnabled,
	rateLimitTimeWindow,
}: APIKey) {
	if (!rateLimitEnabled) return "";
	const minutes = Math.round(rateLimitTimeWindow / 60_000);
	return minutes >= 60 && minutes % 60 === 0
		? ` in ${minutes / 60} h`
		: ` in ${minutes} min`;
}

function rateLimit({
	rateLimitEnabled,
	rateLimitMax,
	rateLimitTimeWindow,
}: APIKey) {
	if (!rateLimitEnabled) return "None";
	const minutes = Math.round(rateLimitTimeWindow / 60_000);
	const [count, unit] =
		minutes >= 1_440 && minutes % 1_440 === 0
			? [minutes / 1_440, "day"]
			: minutes >= 60 && minutes % 60 === 0
				? [minutes / 60, "hour"]
				: [minutes, "minute"];
	return `${rateLimitMax.toLocaleString("en-GB")} per ${count === 1 ? unit : `${count} ${unit}s`}`;
}

function KeyFacts({ apiKey }: { apiKey: APIKey }) {
	// The server does not know the time zone of the reader.
	const isHydrated = useHydrated();
	const time = (iso: string | null, none: string) =>
		iso ? (isHydrated ? fullTime(iso) : null) : none;
	const facts: [string, ReactNode][] = [
		["Starts with", apiKey.start ?? apiKey.prefix ?? "Not known"],
		[
			"Requests",
			`${apiKey.requestCount.toLocaleString("en-GB")}${requestWindow(apiKey)}`,
		],
		["Last used", time(apiKey.lastRequest, "Never")],
		["Rate limit", rateLimit(apiKey)],
		["Created", time(apiKey.createdAt, "")],
		["Changed", time(apiKey.updatedAt, "")],
		["Expires", time(apiKey.expiresAt, "Never")],
	];
	return (
		<dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t pt-4 text-sm tabular-nums sm:grid-cols-4">
			{facts.map(([label, value]) => (
				<div key={label}>
					<dt className="text-muted-foreground">{label}</dt>
					<dd className="wrap-anywhere">{value}</dd>
				</div>
			))}
		</dl>
	);
}

type Edits = { name?: string; enabled?: boolean; agentGraphId?: string };

/** One key with everything that can change. Save is there when something did. */
export function KeyDialog({
	apiKey,
	workflows,
	isProjectArchived,
	onClose,
}: {
	apiKey: APIKey;
	/** The workflows that are not archived. */
	workflows: WorkflowOption[];
	isProjectArchived: boolean;
	onClose: () => void;
}) {
	const router = useRouter();
	const updateWorkflowKeyFn = useServerFn(updateWorkflowAPIKey);
	const updateServiceKeyFn = useServerFn(updateServiceAPIKey);
	// Only what the person changed. All other fields show the loader data.
	const [edits, setEdits] = useState<Edits>({});
	const [isSaving, setIsSaving] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [hasOpenSecret, setHasOpenSecret] = useState(false);

	const workflowId = apiKey.kind === "workflow" ? apiKey.agentGraphId : "";
	const saved = {
		name: apiKey.name ?? "",
		enabled: apiKey.enabled,
		agentGraphId: workflowId,
	};
	const draft = { ...saved, ...edits };
	const isChanged =
		draft.name.trim() !== saved.name ||
		draft.enabled !== saved.enabled ||
		draft.agentGraphId !== saved.agentGraphId;
	const edit = (changes: Edits) =>
		setEdits((current) => ({ ...current, ...changes }));

	// A key can still be bound to a workflow that was archived.
	const options =
		apiKey.kind === "workflow" &&
		apiKey.workflowName &&
		!workflows.some((workflow) => workflow.id === workflowId)
			? [
					...workflows,
					{
						id: workflowId,
						name: apiKey.workflowName,
						archivedAt: apiKey.workflowArchivedAt,
					},
				]
			: workflows;

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!isChanged || !draft.name.trim() || isSaving) return;
		setIsSaving(true);
		setProblem(null);
		const data = {
			apiKeyId: apiKey.id,
			name: draft.name.trim(),
			enabled: draft.enabled,
		};
		try {
			await (apiKey.kind === "workflow"
				? updateWorkflowKeyFn({
						data: { ...data, agentGraphId: draft.agentGraphId },
					})
				: updateServiceKeyFn({ data }));
			await router.invalidate();
			toast.success(`${data.name} saved`);
			onClose();
		} catch (error) {
			setProblem(errorMessage(error, "The key could not be saved."));
			setIsSaving(false);
		}
	};

	const formId = useId();
	return (
		<Dialog
			open
			onClose={onClose}
			busy={isSaving}
			keepOpen={isChanged || hasOpenSecret}
			title={apiKey.name ?? "Key without a name"}
			className="max-w-2xl"
		>
			<DialogBody className="space-y-6">
				<form
					id={formId}
					className="space-y-4"
					onSubmit={(event) => void save(event)}
				>
					{problem ? <Notice tone="error">{problem}</Notice> : null}
					<div className="grid gap-4 sm:grid-cols-2">
						<NameField value={draft.name} onChange={(name) => edit({ name })} />
						{apiKey.kind === "workflow" ? (
							<WorkflowField
								value={draft.agentGraphId}
								workflows={options}
								onChange={(agentGraphId) => edit({ agentGraphId })}
							/>
						) : null}
					</div>
					<label className="flex w-fit cursor-pointer items-center gap-2">
						<input
							type="checkbox"
							checked={draft.enabled}
							onChange={(event) => edit({ enabled: event.target.checked })}
							className="size-4 accent-primary"
						/>
						Enabled
					</label>
				</form>
				<KeyFacts apiKey={apiKey} />
				{apiKey.kind === "service" ? (
					<ServiceKeyWebhooks
						apiKeyId={apiKey.id}
						readOnly={isProjectArchived}
						onSecretChange={setHasOpenSecret}
					/>
				) : null}
			</DialogBody>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={isSaving}>
					{isChanged ? "Cancel" : "Close"}
				</Button>
				{isChanged ? (
					<Button
						type="submit"
						form={formId}
						disabled={isSaving || !draft.name.trim()}
					>
						{isSaving ? "Saving..." : "Save"}
					</Button>
				) : null}
			</DialogFooter>
		</Dialog>
	);
}
