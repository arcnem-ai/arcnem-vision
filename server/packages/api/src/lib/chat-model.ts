import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import { API_ENV_VAR } from "@/env/apiEnvVar";

export type ChatModelProvider = "OPENAI" | "ANTHROPIC";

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
			`${setting} must be PROVIDER/model, such as OPENAI/gpt-4.1-mini or ANTHROPIC/claude-opus-5-6. Providers: ${Object.keys(PROVIDERS).join(", ")}.`,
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
 * Replaces a refused key's error, whose provider text can repeat part of the
 * key, with one that names the setting. Other errors pass through.
 */
export function describeChatModelError(
	error: unknown,
	provider: ChatModelProvider,
): unknown {
	if (!isAuthenticationError(error)) return error;
	const { label, keySetting } = PROVIDERS[provider];
	return new ChatModelConfigurationError(
		`${label} refused the key in ${keySetting}.`,
	);
}

// LangChain marks a provider's 401 with this code, and its agents wrap the
// marked error in others that repeat its message.
function isAuthenticationError(error: unknown) {
	const seen = new Set<unknown>();
	for (
		let current = error;
		current instanceof Error && !seen.has(current);
		current = current.cause
	) {
		if (
			"lc_error_code" in current &&
			current.lc_error_code === "MODEL_AUTHENTICATION"
		)
			return true;
		seen.add(current);
	}
	return false;
}
