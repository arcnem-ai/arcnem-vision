import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { authClient, buildDashboardAuthPath, signIn } from "@/lib/auth-client";
import { errorMessage } from "@/lib/utils";

export function DashboardAuthCard({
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
	const [message, setMessage] = useState<string | null>(null);

	const normalizedEmail = email.trim().toLowerCase();

	useEffect(() => {
		if (!debugSessionBootstrapEnabled) {
			return;
		}

		let cancelled = false;
		setIsBootstrappingDebugSession(true);
		setError(null);
		setMessage("Loading local debug session…");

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
				setMessage(null);
			});

		return () => {
			cancelled = true;
		};
	}, [debugSessionBootstrapEnabled]);

	const handleSendCode = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!normalizedEmail) {
			setError("Email is required.");
			return;
		}

		setIsSubmitting(true);
		setError(null);
		setMessage(null);

		try {
			const { error: sendError } =
				await authClient.emailOtp.sendVerificationOtp({
					email: normalizedEmail,
					type: "sign-in",
				});

			if (sendError) {
				throw sendError;
			}

			setStep("otp");
			setMessage(`A sign-in code was sent to ${normalizedEmail}.`);
		} catch (caughtError) {
			setError(
				errorMessage(
					caughtError,
					"Could not send a sign-in code. Check the email setup and try again.",
				),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const handleVerifyCode = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!normalizedEmail) {
			setError("Email is required.");
			setStep("email");
			return;
		}
		if (!otp.trim()) {
			setError("Enter the 6-digit code from your email.");
			return;
		}

		setIsSubmitting(true);
		setError(null);
		setMessage(null);

		try {
			const { data, error: signInError } = await signIn.emailOtp({
				email: normalizedEmail,
				otp: otp.trim(),
			});

			if (signInError) {
				throw signInError;
			}

			if (onSignedIn) {
				onSignedIn(data);
				return;
			}
			setMessage("Signed in. Loading your dashboard…");
			if (typeof window !== "undefined") {
				window.location.replace("/");
			}
		} catch (caughtError) {
			setError(
				errorMessage(caughtError, "That code did not work. Request a new one."),
			);
		} finally {
			setIsSubmitting(false);
		}
	};

	const isBusy = isSubmitting || isBootstrappingDebugSession;

	return (
		<div className="mx-auto max-w-sm space-y-4 pt-12">
			<div className="space-y-2">
				<h1 className="text-xl font-semibold">{title}</h1>
				{hint ? <p className="text-secondary-foreground">{hint}</p> : null}
				<p className="text-secondary-foreground">
					{signUpEnabled
						? "We send a one-time code to your email. New users can sign in too."
						: "We send a one-time code to the email of your existing account."}
					{organizationCreationEnabled
						? null
						: " Someone has to add your account to an organization first."}
				</p>
			</div>
			{message ? <Notice tone="info">{message}</Notice> : null}
			{error ? <Notice tone="error">{error}</Notice> : null}

			{step === "email" ? (
				<form className="space-y-4" onSubmit={handleSendCode}>
					<div>
						<Label htmlFor="dashboard-email">Email</Label>
						<Input
							id="dashboard-email"
							type="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							placeholder="you@example.com"
							autoComplete="email"
							disabled={isBusy}
							required
						/>
					</div>
					<Button type="submit" disabled={isBusy}>
						{isBootstrappingDebugSession
							? "Loading debug session…"
							: isSubmitting
								? "Sending code…"
								: "Send sign-in code"}
					</Button>
				</form>
			) : (
				<form className="space-y-4" onSubmit={handleVerifyCode}>
					<div>
						<Label htmlFor="dashboard-otp">One-time code</Label>
						<Input
							id="dashboard-otp"
							value={otp}
							onChange={(event) =>
								setOtp(event.target.value.replace(/\s+/g, "").slice(0, 6))
							}
							inputMode="numeric"
							autoComplete="one-time-code"
							placeholder="123456"
							className="tabular-nums"
							disabled={isBusy}
							required
						/>
						<p className="mt-1 text-sm text-muted-foreground">
							Code sent to {normalizedEmail}.
						</p>
					</div>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={isBusy}>
							{isSubmitting ? "Signing in…" : "Verify and continue"}
						</Button>
						<Button
							variant="outline"
							disabled={isBusy}
							onClick={() => {
								setOtp("");
								setError(null);
								setMessage(null);
								setStep("email");
							}}
						>
							Change email
						</Button>
					</div>
				</form>
			)}
		</div>
	);
}
