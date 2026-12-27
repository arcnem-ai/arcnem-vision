import type { OAuthClient } from "@better-auth/oauth-provider";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { TopBar } from "@/features/dashboard/components/top-bar";
import { authClient } from "@/lib/auth-client";
import { continueOAuthRedirect } from "@/lib/oauth-flow";

export const Route = createFileRoute("/oauth/consent")({
	component: OAuthConsent,
});

const scopeDescriptions: Record<string, string> = {
	"projects:read": "List projects you can access",
	"workflows:read":
		"Read workflows, model and tool configuration, and execution results",
	"workflows:write": "Create and edit workflows, affecting future executions",
	"workflows:execute":
		"Run workflows on your documents, using configured model providers",
	"documents:list": "List documents in your projects",
	"documents:search": "Search documents in your projects",
	"documents:read": "Read documents and extracted content",
	"webhooks:read":
		"List service keys, webhook endpoints, and webhook delivery history",
	"webhooks:manage":
		"Register or revoke webhook endpoints and resend deliveries; receives signing secrets",
	offline_access: "Keep this connection active until you revoke it",
};

function OAuthConsent() {
	const [client, setClient] = useState<OAuthClient | null>(null);
	const [scopes, setScopes] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	useEffect(() => {
		let cancelled = false;
		const params = new URLSearchParams(window.location.search);
		const clientId = params.get("client_id");
		if (!clientId || !params.has("sig")) {
			setError(
				"This authorization request is incomplete. Restart the connection from your agent.",
			);
			return;
		}
		setScopes([
			...new Set((params.get("scope") ?? "").split(/\s+/).filter(Boolean)),
		]);
		void authClient.oauth2
			.publicClient({ query: { client_id: clientId } })
			.then(({ data, error }) => {
				if (cancelled) return;
				if (error)
					setError(error.message ?? "Sign in again to review this request.");
				else setClient(data);
			})
			.catch(() => {
				if (!cancelled)
					setError(
						"Could not load the application. Reload this page to try again.",
					);
			});
		return () => {
			cancelled = true;
		};
	}, []);
	const respond = async (accept: boolean) => {
		setPending(true);
		setError(null);
		try {
			const { data, error } = await authClient.oauth2.consent({ accept });
			if (error)
				throw new Error(error.message ?? "Could not save your decision.");
			continueOAuthRedirect(data);
		} catch (caught) {
			setError(
				caught instanceof Error
					? caught.message
					: "Could not complete authorization.",
			);
			setPending(false);
		}
	};
	return (
		<>
			<TopBar />
			<main className="mx-auto max-w-xl space-y-6 px-4 pt-12 pb-24">
				<h1 className="text-xl font-semibold">Allow access to Vision?</h1>
				{client ? (
					<>
						<div className="space-y-1">
							<p>
								<strong className="font-semibold">
									{client.client_name || "This application"}
								</strong>{" "}
								is requesting access on your behalf.
							</p>
							<p className="text-sm break-all text-muted-foreground">
								{client.client_id}
							</p>
						</div>
						<ul className="border-t">
							{scopes.map((scope) => (
								<li key={scope} className="border-b py-2">
									{scopeDescriptions[scope] ?? scope}
								</li>
							))}
						</ul>
						<p className="text-sm text-secondary-foreground">
							Access follows your current organization memberships.
						</p>
						<div className="flex gap-2">
							<Button disabled={pending} onClick={() => void respond(true)}>
								Allow access
							</Button>
							<Button
								disabled={pending}
								variant="outline"
								onClick={() => void respond(false)}
							>
								Deny
							</Button>
						</div>
					</>
				) : !error ? (
					<div aria-busy="true" className="space-y-3">
						<span className="sr-only" role="status">
							Loading
						</span>
						<Skeleton className="h-5 w-3/4" />
						<Skeleton className="h-4 w-1/2" />
						<Skeleton className="h-28 w-full" />
					</div>
				) : null}
				{error ? <Notice tone="error">{error}</Notice> : null}
			</main>
		</>
	);
}
