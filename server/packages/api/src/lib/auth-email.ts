import { Resend } from "resend";

// AUTH_EMAIL_DELIVERY decides how sign-in codes reach people:
// - "resend" emails them (RESEND_API_KEY and TRANSACTIONAL_EMAIL_ADDRESS).
// - "log" writes them to the API log. Anyone who can read the logs can sign in
//   as anyone, so use it only for local development or a single-operator
//   deployment where the operator is the only person with log access.
type AuthEmailDelivery =
	| { kind: "resend"; client: Resend; from: string }
	| { kind: "log" };

let delivery: AuthEmailDelivery | null = null;

export function requireAuthEmailDelivery(): AuthEmailDelivery {
	if (delivery) return delivery;
	const kind = process.env.AUTH_EMAIL_DELIVERY?.trim();
	if (kind === "log") {
		delivery = { kind: "log" };
		return delivery;
	}
	if (kind !== "resend") {
		throw new Error('AUTH_EMAIL_DELIVERY must be set to "resend" or "log"');
	}
	const apiKey = process.env.RESEND_API_KEY?.trim();
	const from = process.env.TRANSACTIONAL_EMAIL_ADDRESS?.trim();
	if (!apiKey || !from) {
		throw new Error(
			'AUTH_EMAIL_DELIVERY="resend" requires RESEND_API_KEY and TRANSACTIONAL_EMAIL_ADDRESS',
		);
	}
	delivery = { kind: "resend", client: new Resend(apiKey), from };
	return delivery;
}

// The colors and sizes of the dashboard (docs/dashboard-look.md). Mail programs
// read only styles that are on the elements.
function buildOTPEmailHTML(otp: string) {
	return `
		<div style="background:#ffffff;padding:40px 16px;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#15171a;">
			<div style="max-width:420px;margin:0 auto;">
				<p style="margin:0 0 32px;font-size:14px;line-height:20px;font-weight:600;">Arcnem Vision</p>
				<h1 style="margin:0 0 8px;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.01em;">Your code</h1>
				<p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#4a505a;">Enter it on the page where you asked for it.</p>
				<p style="margin:0 0 24px;padding:16px;border:1px solid #e7e9ec;border-radius:8px;text-align:center;font-size:28px;line-height:36px;font-weight:600;letter-spacing:0.2em;">${otp}</p>
				<p style="margin:0;font-size:13px;line-height:20px;color:#666c78;">It works for 5 minutes. If you did not ask for it, ignore this email.</p>
			</div>
		</div>
	`;
}

export async function sendAuthOTPEmail({
	email,
	otp,
	type,
}: {
	email: string;
	otp: string;
	type: "sign-in" | "email-verification" | "forget-password" | "change-email";
}) {
	const delivery = requireAuthEmailDelivery();
	if (delivery.kind === "log") {
		console.info(`[auth] ${type} OTP for ${email}: ${otp}`);
		return;
	}

	const subject =
		type === "sign-in"
			? "Your Arcnem Vision sign-in code"
			: "Your Arcnem Vision verification code";

	const response = await delivery.client.emails.send({
		from: delivery.from,
		to: email,
		subject,
		html: buildOTPEmailHTML(otp),
	});

	if ("error" in response && response.error) {
		throw new Error(response.error.message ?? "Failed to send OTP email.");
	}
}
