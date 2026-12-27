import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { createOrganization } from "@/features/dashboard/server-fns";
import { errorMessage } from "@/lib/utils";

export function DashboardCreateOrganizationCard({
	userEmail,
	organizationCreationEnabled,
}: {
	userEmail: string | null;
	organizationCreationEnabled: boolean;
}) {
	const router = useRouter();
	const createOrganizationFn = useServerFn(createOrganization);
	const [name, setName] = useState("");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setIsSubmitting(true);
		setError(null);

		try {
			await createOrganizationFn({
				data: {
					name,
				},
			});
			if (typeof window !== "undefined") {
				window.location.replace("/");
				return;
			}
			await router.invalidate();
		} catch (caughtError) {
			setError(
				errorMessage(
					caughtError,
					organizationCreationEnabled
						? "Could not create the organization. Please try again."
						: "Organization creation is disabled for this environment.",
				),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	return (
		<div className="mx-auto max-w-sm space-y-4 pt-12">
			<div className="space-y-2">
				<h1 className="text-xl font-semibold">
					{organizationCreationEnabled
						? "Create your organization"
						: "Organization required"}
				</h1>
				<p className="wrap-anywhere text-secondary-foreground">
					{userEmail ?? "This account"} is signed in and has no organization
					yet.
					{organizationCreationEnabled
						? null
						: " Ask an administrator to add you to one."}
				</p>
			</div>
			{error ? <Notice tone="error">{error}</Notice> : null}
			{organizationCreationEnabled ? (
				<form className="space-y-4" onSubmit={handleSubmit}>
					<div>
						<Label htmlFor="dashboard-organization-name">
							Organization name
						</Label>
						<Input
							id="dashboard-organization-name"
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder="Northwind Labs"
							disabled={isSubmitting}
							required
						/>
					</div>
					<Button type="submit" disabled={isSubmitting}>
						{isSubmitting ? "Creating organization…" : "Create organization"}
					</Button>
				</form>
			) : null}
		</div>
	);
}
