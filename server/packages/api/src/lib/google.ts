import { API_ENV_VAR } from "@/env/apiEnvVar";
import { createRetryingFetch, type RetryOptions } from "./retrying-fetch";

export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com";

type GoogleError = {
	/** A name such as "safety", or a number in the older error format. */
	code?: unknown;
	status?: string;
	details?: Array<{ reason?: string }>;
};

type GoogleReply = {
	status?: string;
	error?: GoogleError | null;
	errors?: GoogleError[];
};

// A filter stopped the request or the answer. The Go runtime has the same list
// and the same statuses in models/agents/clients/google_api.go.
const BLOCKED_CODES = [
	"safety",
	"recitation",
	"language",
	"prohibited_content",
	"spii",
	"blocklist",
	"image_safety",
	"image_prohibited_content",
	"image_recitation",
	"image_other",
	"content_blocked",
];

// The HTTP status of an error that arrives in a 200 response.
const ERROR_STATUSES: Record<string, number> = {
	authentication: 401,
	payment_required: 402,
	permission_denied: 403,
	not_found: 404,
	model_not_found: 404,
	rate_limit_exceeded: 429,
	quota_exceeded: 429,
	too_many_requests: 429,
	api_error: 500,
	service_unavailable: 503,
	deadline_exceeded: 504,
};

/** The status of the answer that stands for a blocked one. Google has no such status. */
export const GOOGLE_BLOCKED_STATUS = "blocked";

function readErrorName(error: GoogleError | undefined) {
	const reason = error?.details?.find((detail) => detail.reason)?.reason;
	if (reason) return reason;
	return typeof error?.code === "string" ? error.code : "";
}

function describeError(status: number, name: string) {
	const key = API_ENV_VAR.GEMINI_API_KEY;
	if (name === "quota_exceeded")
		return `The daily Google quota of ${key} is used up.`;
	switch (status) {
		case 401:
			return `Google refused the key in ${key}.`;
		case 402:
			return `The Google account of ${key} has no credit left.`;
		case 403:
			return `Google does not allow this request with the key in ${key}. Check the key and its project in Google AI Studio.`;
		case 404:
			return `Google has no such model for the key in ${key}.`;
		case 429:
			return "Google is limiting requests. Try again later.";
		default:
			return status >= 500
				? "Google is not available. Try again later."
				: "Google could not process this request.";
	}
}

// Replaces an error with one that has its real status and no provider text,
// which can repeat the input. A filter's block becomes an answer.
function toFailure(
	error: GoogleError | undefined,
	httpStatus: number | null,
	headers: Headers,
) {
	const name = readErrorName(error);
	if (BLOCKED_CODES.includes(name)) {
		return Response.json({
			id: "blocked",
			status: GOOGLE_BLOCKED_STATUS,
			steps: [],
		});
	}
	const status =
		// Google answers a wrong key with a 400.
		name === "API_KEY_INVALID"
			? 401
			: (httpStatus ?? ERROR_STATUSES[name] ?? (name ? 400 : 502));
	const retryAfter = headers.get("retry-after");
	return Response.json(
		{ error: { code: name, message: describeError(status, name) } },
		{ status, headers: retryAfter ? { "retry-after": retryAfter } : {} },
	);
}

async function send(url: string | URL | Request, init?: RequestInit) {
	// A redirect would take the key to the host it names, so it is an error.
	const response = await fetch(url, { ...init, redirect: "manual" });
	const text = await response.text();
	let reply: GoogleReply | null = null;
	try {
		const parsed = JSON.parse(text);
		// The Interactions API puts some errors in a list with one entry.
		reply = Array.isArray(parsed) ? parsed[0] : parsed;
	} catch {
		// A gateway can answer with a page instead of JSON.
	}
	// Faults that Google recorded on the way do not undo a finished answer.
	const isFinished =
		reply?.status === "completed" || reply?.status === "requires_action";
	const error = reply?.error ?? (isFinished ? undefined : reply?.errors?.[0]);
	if (!response.ok) return toFailure(error, response.status, response.headers);
	if (!reply || error || reply.status === "failed")
		return toFailure(error, null, response.headers);
	return Response.json(reply);
}

// LangChain sends a schema as it is. The stable API documents only this form.
function prepareBody(text: string) {
	const body = JSON.parse(text);
	const format = body.response_format;
	if (format && !format.mime_type) {
		body.response_format = {
			type: "text",
			mime_type: "application/json",
			schema: format,
		};
	}
	return JSON.stringify(body);
}

/**
 * The connection of LangChain's Google model to the Interactions API with a
 * plain key. LangChain's own client also reads GOOGLE_API_KEY and Google Cloud
 * credentials from the environment, which could send requests to another account.
 */
export function createGoogleApiClient(apiKey: string, retry: RetryOptions) {
	const retryingFetch = createRetryingFetch(send, retry);
	return {
		hasApiKey: () => true,
		getProjectId: async () => "",
		async fetch(request: Request) {
			const response = await retryingFetch(request.url, {
				method: request.method,
				headers: {
					"content-type": "application/json",
					"x-goog-api-key": apiKey,
				},
				body: prepareBody(await request.text()),
				signal: request.signal,
			});
			if (response.ok) return response;
			const { error } = (await response.json()) as {
				error: { message: string };
			};
			// The same fields as the errors of OpenAI's client.
			throw Object.assign(new Error(error.message), {
				status: response.status,
				error,
			});
		},
	};
}
