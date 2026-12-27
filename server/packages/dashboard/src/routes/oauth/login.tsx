import { createFileRoute } from "@tanstack/react-router";
import { SignIn } from "@/features/dashboard/components/sign-in";
import { TopBar } from "@/features/dashboard/components/top-bar";
import { continueOAuthRedirect } from "@/lib/oauth-flow";

export const Route = createFileRoute("/oauth/login")({ component: OAuthLogin });

function OAuthLogin() {
	return (
		<>
			<TopBar />
			<main className="mx-auto max-w-360 px-4 pb-24 sm:px-6 lg:px-10">
				<SignIn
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
