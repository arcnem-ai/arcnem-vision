import { createFileRoute } from "@tanstack/react-router";
import { DashboardAuthCard } from "@/features/dashboard/components/dashboard-auth-card";
import { TopBar } from "@/features/dashboard/components/top-bar";
import { continueOAuthRedirect } from "@/lib/oauth-flow";

export const Route = createFileRoute("/oauth/login")({ component: OAuthLogin });

function OAuthLogin() {
	return (
		<>
			<TopBar />
			<main className="px-4 pb-24">
				<DashboardAuthCard
					title="Connect your agent"
					hint="Sign in to review the access this application is requesting."
					signUpEnabled={false}
					organizationCreationEnabled={false}
					debugSessionBootstrapEnabled={false}
					onSignedIn={continueOAuthRedirect}
				/>
			</main>
		</>
	);
}
