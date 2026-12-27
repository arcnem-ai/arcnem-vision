import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import {
	createOpenRouterFetch,
	getOpenRouterDataPolicy,
	getOpenRouterRouting,
	OPENROUTER_BASE_URL,
} from "./openrouter";

export type ChatModelProvider = "OPENAI" | "ANTHROPIC" | "OPENROUTER";

/** The settings that choose a model, one for each feature. */
export type ChatModelSetting =
	| typeof API_ENV_VAR.DOCUMENT_CHAT_MODEL
	| typeof API_ENV_VAR.WORKFLOW_DRAFT_MODEL;

type ConnectionOptions = {
	baseURL?: string;
	maxRetries?: number;
};

type ModelOptions = ConnectionOptions & { apiKey: string; model: string };

type ProviderDefinition = {
	label: string;
	keySetting: string;
	create: (options: ModelOptions) => ChatOpenAI | ChatAnthropic;
};

// Thinking counts toward this limit. It stays below the size at which the
// Anthropic SDK insists on streaming.
const ANTHROPIC_MAX_TOKENS = 16_000;

const PROVIDERS: Record<ChatModelProvider, ProviderDefinition> = {
	OPENAI: {
		label: "OpenAI",
		keySetting: API_ENV_VAR.OPENAI_API_KEY,
		create: ({ apiKey, model, baseURL, maxRetries }) =>
			new ChatOpenAI({
				useResponsesApi: true,
				zdrEnabled: true,
				modelKwargs: { include: ["reasoning.encrypted_content"] },
				apiKey,
				model,
				maxRetries,
				...(baseURL ? { configuration: { baseURL } } : {}),
			}),
	},
	ANTHROPIC: {
		label: "Anthropic",
		keySetting: API_ENV_VAR.ANTHROPIC_API_KEY,
		create: ({ apiKey, model, baseURL, maxRetries }) =>
			new ChatAnthropic({
				apiKey,
				model,
				maxRetries,
				maxTokens: ANTHROPIC_MAX_TOKENS,
				// Always explicit, so that no other environment variable can
				// send the key to a different address.
				anthropicApiUrl: baseURL ?? "https://api.anthropic.com",
			}),
	},
	OPENROUTER: {
		label: "OpenRouter",
		keySetting: API_ENV_VAR.OPENROUTER_API_KEY,
		create: ({ apiKey, model, baseURL, maxRetries }) => {
			const policy = getOpenRouterDataPolicy();
			return new ChatOpenAI({
				useResponsesApi: true,
				// OpenRouter stores no responses, so the history goes with each call.
				zdrEnabled: true,
				modelKwargs: { provider: getOpenRouterRouting(policy) },
				apiKey,
				model,
				maxRetries,
				configuration: {
					baseURL: baseURL ?? OPENROUTER_BASE_URL,
					fetch: createOpenRouterFetch(policy),
				},
			});
		},
	},
};

/** A chat model that cannot run until someone corrects the API's settings. */
export class ChatModelConfigurationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ChatModelConfigurationError";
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
			`${setting} must be PROVIDER/model, such as OPENAI/gpt-4.1-mini, ANTHROPIC/claude-opus-5-6 or OPENROUTER/mistralai/mistral-5-flash. Providers: ${Object.keys(PROVIDERS).join(", ")}.`,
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
 * Replaces an error that an operator can correct with one that says how. The
 * provider's text for a refused key can repeat part of it, so it is never used.
 * Other errors pass through.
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
	// createOpenRouterFetch writes the messages of OpenRouter's errors.
	if (provider === "OPENROUTER") {
		const cause = findCause(
			error,
			(cause) => "status" in cause && "error" in cause && !!cause.error,
		) as { status: number; error: { message: string } } | undefined;
		if (cause) {
			const { status, error } = cause;
			return [402, 403, 404].includes(status)
				? new ChatModelConfigurationError(error.message)
				: Object.assign(new Error(error.message), { status });
		}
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
