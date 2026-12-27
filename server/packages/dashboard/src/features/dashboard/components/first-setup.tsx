import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { EntryPage } from "@/components/entry-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import {
	createOrganization,
	createProject,
} from "@/features/dashboard/server-fns";
import { errorMessage } from "@/lib/utils";

/** The organization and its first project, so that the first picture has a place. */
export function FirstSetup({
	userEmail,
	organizationCreationEnabled,
}: {
	userEmail: string | null;
	organizationCreationEnabled: boolean;
}) {
	const createOrganizationFn = useServerFn(createOrganization);
	const createProjectFn = useServerFn(createProject);
	const [name, setName] = useState("");
	const [projectName, setProjectName] = useState("");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!organizationCreationEnabled) {
		return (
			<EntryPage
				title="You are not in an organization yet"
				intro={
					<>
						Ask an administrator to add {userEmail ?? "your account"}, then load
						this page again.
					</>
				}
			>
				<Button onClick={() => window.location.reload()}>Load again</Button>
			</EntryPage>
		);
	}

	const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setIsSubmitting(true);
		setError(null);

		try {
			await createOrganizationFn({ data: { name } });
		} catch (caughtError) {
			setError(
				errorMessage(
					caughtError,
					"The organization could not be created. Try again.",
				),
			);
			setIsSubmitting(false);
			return;
		}
		// The organization is there now. Without a project the overview asks for one.
		await createProjectFn({ data: { name: projectName } }).catch(() => null);
		window.location.replace("/");
	};

	return (
		<EntryPage
			title="Set up your workspace"
			intro="Pictures are kept in projects. You can add more later."
		>
			<form className="space-y-4" onSubmit={handleSubmit}>
				<div>
					<Label htmlFor="dashboard-organization-name">Organization</Label>
					<Input
						id="dashboard-organization-name"
						value={name}
						onChange={(event) => setName(event.target.value)}
						placeholder="Northwind Labs"
						autoComplete="organization"
						disabled={isSubmitting}
						autoFocus
						required
					/>
				</div>
				<div>
					<Label htmlFor="dashboard-project-name">First project</Label>
					<Input
						id="dashboard-project-name"
						value={projectName}
						onChange={(event) => setProjectName(event.target.value)}
						placeholder="Warehouse intake"
						autoComplete="off"
						disabled={isSubmitting}
						required
					/>
				</div>
				{error ? <Notice tone="error">{error}</Notice> : null}
				<Button type="submit" className="w-full" disabled={isSubmitting}>
					{isSubmitting ? "One moment..." : "Continue"}
				</Button>
			</form>
		</EntryPage>
	);
}
