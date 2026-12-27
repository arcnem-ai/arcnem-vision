import { ChatAnthropic } from "@langchain/anthropic";
import { ChatGoogle } from "@langchain/google";
import { ChatOpenAI } from "@langchain/openai";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { createGoogleApiClient, GOOGLE_BASE_URL } from "./google";
import {
	createOpenRouterFetch,
	getOpenRouterDataPolicy,
	getOpenRouterRouting,
	OPENROUTER_BASE_URL,
} from "./openrouter";
import {
	createRetryingFetch,
	ProviderUnreachableError,
	type RetryOptions,
} from "./retrying-fetch";

export type ChatModelProvider =
	| "OPENAI"
	| "ANTHROPIC"
	| "GOOGLE"
	| "OPENROUTER";

/** The settings that choose a model, one for each feature. */
export type ChatModelSetting =
	| typeof API_ENV_VAR.DOCUMENT_CHAT_MODEL
	| typeof API_ENV_VAR.WORKFLOW_DRAFT_MODEL;

type ConnectionOptions = RetryOptions & { baseURL?: string };

type ModelOptions = ConnectionOptions & { apiKey: string; model: string };

type ProviderDefinition = {
	label: string;
	keySetting: string;
	create: (options: ModelOptions) => ChatOpenAI | ChatAnthropic | ChatGoogle;
};

// Thinking counts toward this limit. It stays below the size at which the
// Anthropic SDK insists on streaming.
const ANTHROPIC_MAX_TOKENS = 16_000;

const PROVIDERS: Record<ChatModelProvider, ProviderDefinition> = {
	OPENAI: {
		label: "OpenAI",
		keySetting: API_ENV_VAR.OPENAI_API_KEY,
		create: ({ apiKey, model, baseURL, ...retry }) =>
			new ChatOpenAI({
				useResponsesApi: true,
				zdrEnabled: true,
				modelKwargs: { include: ["reasoning.encrypted_content"] },
				apiKey,
				model,
				maxRetries: 0,
				configuration: { baseURL, fetch: createRetryingFetch(fetch, retry) },
			}),
	},
	ANTHROPIC: {
		label: "Anthropic",
		keySetting: API_ENV_VAR.ANTHROPIC_API_KEY,
		create: ({ apiKey, model, baseURL, ...retry }) =>
			new ChatAnthropic({
				apiKey,
				model,
				maxRetries: 0,
				clientOptions: { fetch: createRetryingFetch(fetch, retry) },
				maxTokens: ANTHROPIC_MAX_TOKENS,
				// Always explicit, so that no other environment variable can
				// send the key to a different address.
				anthropicApiUrl: baseURL ?? "https://api.anthropic.com",
			}),
	},
	GOOGLE: {
		label: "Google",
		keySetting: API_ENV_VAR.GEMINI_API_KEY,
		create: ({ apiKey, model, baseURL, ...retry }) =>
			new ChatGoogle({
				apiHandler: "interactions",
				// Google keeps interactions unless this is false, so the history
				// goes with each call.
				store: false,
				// Always explicit, so that no other environment variable can
				// choose Google Cloud instead.
				platformType: "gai",
				apiVersion: "v1",
				endpoint: baseURL ?? GOOGLE_BASE_URL,
				apiKey,
				model,
				maxRetries: 0,
				apiClient: createGoogleApiClient(apiKey, retry),
			}),
	},
	OPENROUTER: {
		label: "OpenRouter",
		keySetting: API_ENV_VAR.OPENROUTER_API_KEY,
		create: ({ apiKey, model, baseURL, ...retry }) => {
			const policy = getOpenRouterDataPolicy();
			return new ChatOpenAI({
				useResponsesApi: true,
				// OpenRouter stores no responses, so the history goes with each call.
				zdrEnabled: true,
				modelKwargs: { provider: getOpenRouterRouting(policy) },
				apiKey,
				model,
				maxRetries: 0,
				configuration: {
					baseURL: baseURL ?? OPENROUTER_BASE_URL,
					fetch: createRetryingFetch(createOpenRouterFetch(policy), retry),
				},
			});
		},
	},
};

/** A failure of the chat model whose message is ours, so a person may read it. */
export class ChatModelError extends Error {}

/** A chat model that cannot run until someone corrects the API's settings. */
export class ChatModelConfigurationError extends ChatModelError {
	constructor(message: string) {
		super(message);
		this.name = "ChatModelConfigurationError";
	}
}

/** A provider that did not answer after the retries. Its message is ours. */
export class ChatModelUnavailableError extends ChatModelError {
	constructor(message: string) {
		super(message);
		this.name = "ChatModelUnavailableError";
	}
}

export function chatModelProviderLabel(provider: ChatModelProvider) {
	return PROVIDERS[provider].label;
}

function parseChatModelSetting(setting: ChatModelSetting) {
	const value = process.env[setting]?.trim() ?? "";
	const separator = value.indexOf("/");
	const provider = value.slice(0, Math.max(separator, 0));
	const model = value.slice(separator + 1);
	if (!Object.hasOwn(PROVIDERS, provider) || !model) {
		throw new ChatModelConfigurationError(
			`${setting} must be PROVIDER/model, such as OPENAI/gpt-4.1-mini, ANTHROPIC/claude-opus-5-6, GOOGLE/gemini-helium or OPENROUTER/mistralai/mistral-5-flash. Providers: ${Object.keys(PROVIDERS).join(", ")}.`,
		);
	}
	return { provider: provider as ChatModelProvider, model };
}

/**
 * Builds the model that `setting` names. A missing setting or key is an error;
 * another provider is never used in its place.
 */
export function createChatModel(
	setting: ChatModelSetting,
	options: ConnectionOptions = {},
) {
	const { provider, model } = parseChatModelSetting(setting);
	const { label, keySetting, create } = PROVIDERS[provider];
	const apiKey = process.env[keySetting]?.trim();
	if (!apiKey) {
		throw new ChatModelConfigurationError(
			`${keySetting} is not set. ${setting} selects a model from ${label}, which needs it.`,
		);
	}
	return { provider, model: create({ ...options, apiKey, model }) };
}

/**
 * Replaces an error that an operator can correct, or that needs a later try, with
 * one that says so. The provider's text for a refused key can repeat part of it,
 * so it is never used. Other errors pass through.
 */
export function describeChatModelError(
	error: unknown,
	provider: ChatModelProvider,
): unknown {
	const { label, keySetting } = PROVIDERS[provider];
	// LangChain marks a provider's 401 with this code.
	if (
		findCause(
			error,
			(cause) =>
				"lc_error_code" in cause &&
				cause.lc_error_code === "MODEL_AUTHENTICATION",
		)
	) {
		return new ChatModelConfigurationError(
			`${label} refused the key in ${keySetting}.`,
		);
	}
	// Our own fetch for these providers writes the messages of their errors.
	if (provider === "OPENROUTER" || provider === "GOOGLE") {
		const cause = findCause(
			error,
			(cause) => "status" in cause && "error" in cause && !!cause.error,
		) as { status: number; error: { message: string } } | undefined;
		if (cause) {
			const { status, error } = cause;
			if ([401, 402, 403, 404].includes(status))
				return new ChatModelConfigurationError(error.message);
			return status === 429 || status >= 500
				? new ChatModelUnavailableError(error.message)
				: Object.assign(new ChatModelError(error.message), { status });
		}
	}
	if (
		findCause(
			error,
			(cause) => "code" in cause && cause.code === "insufficient_quota",
		)
	) {
		return new ChatModelConfigurationError(
			`The ${label} account of ${keySetting} has no credit left.`,
		);
	}
	const failed = findCause(
		error,
		// The headers tell a provider SDK's error from one of our own services.
		(cause) =>
			"headers" in cause &&
			"status" in cause &&
			typeof cause.status === "number",
	) as { status: number } | undefined;
	if (failed?.status === 429) {
		return new ChatModelUnavailableError(
			`${label} is limiting requests. Try again later.`,
		);
	}
	if (
		(failed && (failed.status === 408 || failed.status >= 500)) ||
		findCause(error, (cause) => cause instanceof ProviderUnreachableError)
	) {
		return new ChatModelUnavailableError(
			`${label} is not available. Try again later.`,
		);
	}
	return error;
}

// LangChain's agents wrap a provider's error in others that repeat its message.
function findCause(error: unknown, matches: (cause: Error) => boolean) {
	const seen = new Set<unknown>();
	for (
		let current = error;
		current instanceof Error && !seen.has(current);
		current = current.cause
	) {
		if (matches(current)) return current;
		seen.add(current);
	}
	return undefined;
}
