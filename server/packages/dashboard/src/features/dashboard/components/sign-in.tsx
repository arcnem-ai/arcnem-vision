import { useEffect, useState } from "react";
import { EntryPage } from "@/components/entry-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { authClient, buildDashboardAuthPath, signIn } from "@/lib/auth-client";
import { errorMessage } from "@/lib/utils";

const textButton =
	"rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50";

const codeProblems: Record<string, string> = {
	INVALID_OTP: "That code is not right. Check the newest email.",
	OTP_EXPIRED: "That code is too old. Send a new one.",
	TOO_MANY_ATTEMPTS: "Too many tries with that code. Send a new one.",
};

function codeProblem(error: unknown) {
	const code =
		error && typeof error === "object" && "code" in error
			? String(error.code)
			: "";
	return (
		codeProblems[code] ??
		errorMessage(
			error,
			"Could not sign in. Check the connection and try again.",
		)
	);
}

/** Sign-in with a code by email, in two steps. */
export function SignIn({
	title = "Sign in",
	hint,
	signUpEnabled,
	organizationCreationEnabled,
	debugSessionBootstrapEnabled,
	onSignedIn,
}: {
	title?: string;
	hint?: string;
	signUpEnabled: boolean;
	organizationCreationEnabled: boolean;
	debugSessionBootstrapEnabled: boolean;
	onSignedIn?: (data: unknown) => void;
}) {
	const [email, setEmail] = useState("");
	const [otp, setOtp] = useState("");
	const [step, setStep] = useState<"email" | "otp">("email");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [isBootstrappingDebugSession, setIsBootstrappingDebugSession] =
		useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isSentAgain, setIsSentAgain] = useState(false);

	const normalizedEmail = email.trim().toLowerCase();

	useEffect(() => {
		if (!debugSessionBootstrapEnabled) {
			return;
		}

		let cancelled = false;
		setIsBootstrappingDebugSession(true);
		setError(null);

		void fetch(buildDashboardAuthPath("/debug/session"), {
			credentials: "include",
		})
			.then(async (response) => {
				if (!response.ok) {
					throw new Error("Debug session bootstrap is unavailable.");
				}

				if (cancelled || typeof window === "undefined") {
					return;
				}

				window.location.replace(window.location.href);
			})
			.catch(() => {
				if (cancelled) {
					return;
				}

				setIsBootstrappingDebugSession(false);
			});

		return () => {
			cancelled = true;
		};
	}, [debugSessionBootstrapEnabled]);

	const sendCode = async () => {
		setIsSubmitting(true);
		setError(null);
		setIsSentAgain(false);
		try {
			const { error: sendError } =
				await authClient.emailOtp.sendVerificationOtp({
					email: normalizedEmail,
					type: "sign-in",
				});
			if (sendError) throw sendError;
			setIsSentAgain(step === "otp");
			setOtp("");
			setStep("otp");
		} catch (caughtError) {
			setError(
				errorMessage(
					caughtError,
					"The code could not be sent. Check the connection and try again.",
				),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleVerifyCode = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setIsSubmitting(true);
		setError(null);
		setIsSentAgain(false);

		try {
			const { data, error: signInError } = await signIn.emailOtp({
				email: normalizedEmail,
				otp,
			});

			if (signInError) {
				throw signInError;
			}

			if (onSignedIn) {
				onSignedIn(data);
				return;
			}
			// The button stays busy until the dashboard is there.
			window.location.replace("/");
		} catch (caughtError) {
			setError(codeProblem(caughtError));
			setIsSubmitting(false);
		}
	};

	const isBusy = isSubmitting || isBootstrappingDebugSession;

	if (step === "otp") {
		return (
			<EntryPage
				title="Check your email"
				intro={
					<>
						We sent a 6-digit code to{" "}
						<span className="font-medium text-foreground">
							{normalizedEmail}
						</span>
						.
					</>
				}
			>
				<form className="space-y-4" onSubmit={handleVerifyCode}>
					<div>
						<Label htmlFor="dashboard-otp">Code</Label>
						<Input
							id="dashboard-otp"
							value={otp}
							onChange={(event) =>
								setOtp(event.target.value.replace(/\D+/g, "").slice(0, 6))
							}
							inputMode="numeric"
							autoComplete="one-time-code"
							pattern="[0-9]{6}"
							title="The 6 digits from the email"
							className="tabular-nums"
							aria-describedby={error ? "sign-in-problem" : undefined}
							autoFocus
							required
						/>
					</div>
					{error ? (
						<Notice id="sign-in-problem" tone="error">
							{error}
						</Notice>
					) : null}
					{isSentAgain ? (
						<Notice tone="success">A new code is on its way.</Notice>
					) : null}
					<Button type="submit" className="w-full" disabled={isBusy}>
						{isSubmitting ? "One moment..." : "Sign in"}
					</Button>
				</form>
				<p className="flex flex-wrap gap-x-4 gap-y-1">
					<button
						type="button"
						className={textButton}
						disabled={isBusy}
						onClick={() => void sendCode()}
					>
						Send a new code
					</button>
					<button
						type="button"
						className={textButton}
						disabled={isBusy}
						onClick={() => {
							setOtp("");
							setError(null);
							setIsSentAgain(false);
							setStep("email");
						}}
					>
						Use another email
					</button>
				</p>
			</EntryPage>
		);
	}

	return (
		<EntryPage
			title={title}
			intro={
				<>
					{hint ? <p>{hint}</p> : null}
					<p>
						{signUpEnabled
							? "We email you a code. New here? That works too."
							: "We email a code to the address of your account."}
						{organizationCreationEnabled
							? null
							: " Someone has to add you to an organization first."}
					</p>
				</>
			}
		>
			<form
				className="space-y-4"
				onSubmit={(event) => {
					event.preventDefault();
					void sendCode();
				}}
			>
				<div>
					<Label htmlFor="dashboard-email">Email</Label>
					<Input
						id="dashboard-email"
						type="email"
						value={email}
						onChange={(event) => setEmail(event.target.value)}
						placeholder="you@example.com"
						autoComplete="email"
						aria-describedby={error ? "sign-in-problem" : undefined}
						disabled={isBootstrappingDebugSession}
						required
					/>
				</div>
				{error ? (
					<Notice id="sign-in-problem" tone="error">
						{error}
					</Notice>
				) : null}
				<Button type="submit" className="w-full" disabled={isBusy}>
					{isBootstrappingDebugSession
						? "Opening the local session..."
						: isSubmitting
							? "Sending..."
							: "Email me a code"}
				</Button>
			</form>
		</EntryPage>
	);
}
