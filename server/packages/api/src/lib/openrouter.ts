import { API_ENV_VAR } from "@/env/apiEnvVar";
import { ServiceError } from "@/lib/service-error";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const DATA_POLICIES = ["zdr", "deny", "allow"] as const;
export type OpenRouterDataPolicy = (typeof DATA_POLICIES)[number];

/** Which hosts may see a request. An unset policy is the strictest one. */
export function getOpenRouterDataPolicy(): OpenRouterDataPolicy {
	const value = process.env[API_ENV_VAR.OPENROUTER_DATA_POLICY]?.trim();
	if (!value) return "zdr";
	const policy = DATA_POLICIES.find((candidate) => candidate === value);
	if (!policy) {
		throw new ServiceError(
			502,
			`${API_ENV_VAR.OPENROUTER_DATA_POLICY} must be zdr, deny or allow.`,
		);
	}
	return policy;
}

/**
 * OpenRouter's routing preferences for a policy. The Go runtime has the same map
 * in models/agents/clients/openrouter_client.go. Without require_parameters, a
 * host may ignore tools or a schema that it does not support.
 */
export function getOpenRouterRouting(policy: OpenRouterDataPolicy) {
	return {
		require_parameters: true,
		data_collection: policy === "allow" ? "allow" : "deny",
		...(policy === "zdr" ? { zdr: true } : {}),
	};
}

type OpenRouterErrorBody = {
	status?: string;
	error_type?: string;
	error?: {
		code?: unknown;
		metadata?: {
			error_type?: string;
			limit_source?: string;
			flagged_input?: string;
		};
	} | null;
};

// The HTTP status of an error that arrives in a 200 response, because the
// status is sent before the host answers.
const ERROR_STATUSES: Record<string, number> = {
	authentication: 401,
	payment_required: 402,
	permission_denied: 403,
	not_found: 404,
	rate_limit_exceeded: 429,
	provider_unavailable: 502,
	provider_overloaded: 503,
	timeout: 504,
	server: 500,
	unmapped: 500,
};

function readErrorStatus(
	body: OpenRouterErrorBody,
	errorType: string | undefined,
) {
	const code = body.error?.code;
	if (typeof code === "number" && code >= 400 && code <= 599) return code;
	if (!errorType) return 502;
	return ERROR_STATUSES[errorType] ?? 400;
}

function describeError(
	status: number,
	limitSource: string | undefined,
	policy: OpenRouterDataPolicy,
) {
	const key = API_ENV_VAR.OPENROUTER_API_KEY;
	if (limitSource === "openrouter_in_flight_budget")
		return "Too many OpenRouter requests are running for the credit that is left. Try again later or add credit.";
	switch (status) {
		case 402:
			return `The OpenRouter account of ${key} has no credit left for this request.`;
		case 403:
			return limitSource
				? `A spending limit on ${key} is used up.`
				: "OpenRouter did not allow this request.";
		case 404:
			return `OpenRouter has no host for this model that can do what the request needs and follows ${API_ENV_VAR.OPENROUTER_DATA_POLICY}=${policy}.`;
		case 429:
			return "OpenRouter or the model's host is limiting requests. Try again later.";
		case 503:
			return `The model's hosts are not available through OpenRouter, or no host follows ${API_ENV_VAR.OPENROUTER_DATA_POLICY}=${policy}. Try again later or choose another model.`;
		default:
			return status >= 500
				? "The model's host is not available through OpenRouter. Try again later."
				: "OpenRouter could not process this request.";
	}
}

// Replaces an error with one that has its real status and no provider text,
// which can repeat the input. A content filter becomes a refused answer.
function toFailure(
	body: OpenRouterErrorBody,
	httpStatus: number | null,
	policy: OpenRouterDataPolicy,
	headers: Headers,
) {
	const metadata = body.error?.metadata;
	const errorType = body.error_type ?? metadata?.error_type;
	if (
		errorType === "refusal" ||
		errorType === "content_policy_violation" ||
		metadata?.flagged_input
	) {
		return Response.json({
			id: "refused",
			object: "response",
			status: "incomplete",
			incomplete_details: { reason: "content_filter" },
			output: [],
		});
	}
	const status = httpStatus ?? readErrorStatus(body, errorType);
	const retryAfter = headers.get("retry-after");
	return Response.json(
		{
			error: {
				code: status,
				message: describeError(status, metadata?.limit_source, policy),
			},
		},
		{ status, headers: retryAfter ? { "retry-after": retryAfter } : {} },
	);
}

type InputItem = {
	type?: string;
	role?: string;
	content?: unknown;
	[key: string]: unknown;
};

// OpenRouter needs an id and a status on assistant messages in the history, and
// a detail on images. OpenAI does not.
function prepareInputItem(item: InputItem, index: number): InputItem {
	if (item.role === "assistant") {
		return {
			...item,
			type: "message",
			id: item.id ?? `msg_${index}`,
			status: item.status ?? "completed",
			content:
				typeof item.content === "string"
					? [{ type: "output_text", text: item.content, annotations: [] }]
					: item.content,
		};
	}
	if (!Array.isArray(item.content)) return item;
	return {
		...item,
		content: item.content.map((part) =>
			part?.type === "input_image" && !part.detail
				? { ...part, detail: "auto" }
				: part,
		),
	};
}

/** A fetch for OpenAI's client that covers where OpenRouter's Responses API differs. */
export function createOpenRouterFetch(policy: OpenRouterDataPolicy) {
	return async (url: string | URL | Request, init?: RequestInit) => {
		let body = init?.body;
		if (typeof body === "string") {
			const request = JSON.parse(body);
			if (Array.isArray(request.input))
				request.input = request.input.map(prepareInputItem);
			body = JSON.stringify(request);
		}
		const response = await fetch(url, { ...init, body });
		const text = await response.text();
		let reply: OpenRouterErrorBody | null = null;
		try {
			reply = JSON.parse(text);
		} catch {
			// A gateway can answer with a page instead of JSON.
		}
		if (!response.ok)
			return toFailure(reply ?? {}, response.status, policy, response.headers);
		if (!reply || reply.error || reply.status === "failed")
			return toFailure(reply ?? {}, null, policy, response.headers);
		return Response.json(reply);
	};
}
