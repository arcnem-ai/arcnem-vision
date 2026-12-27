import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import type {
	AddOpenRouterModelResponse,
	ModelHostCapability,
	OpenRouterModelRecord,
} from "@arcnem-vision/shared";
import { z } from "zod";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import {
	getOpenRouterDataPolicy,
	OPENROUTER_BASE_URL,
	type OpenRouterDataPolicy,
} from "./openrouter";
import { ServiceError } from "./service-error";

// OpenRouter's public model data. No key is needed or sent.

const LOOKUP_TIMEOUT_MS = 20_000;

const modelSchema = z.object({
	data: z.object({
		id: z.string().min(1),
		architecture: z.object({
			input_modalities: z.array(z.string()),
			output_modalities: z.array(z.string()),
		}),
		endpoints: z.array(z.string()),
	}),
});

const hostSchema = z.object({
	provider_name: z.string().min(1),
	supported_parameters: z.array(z.string()),
	supports_tool_choice: z
		.object({ auto: z.boolean(), function: z.boolean() })
		.nullish(),
	safety_retention: z.boolean().nullish(),
});
type Host = z.infer<typeof hostSchema>;

const hostsSchema = z.object({
	data: z.object({ endpoints: z.array(hostSchema) }),
});
const zdrHostsSchema = z.object({
	data: z.array(hostSchema.extend({ model_id: z.string() })),
});

async function read<T>(
	path: string,
	responseSchema: z.ZodType<T>,
	baseURL: string,
): Promise<T | null> {
	try {
		const response = await fetch(`${baseURL}${path}`, {
			signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
		});
		if (response.status === 404) return null;
		if (response.ok) return responseSchema.parse(await response.json());
	} catch {
		// Reported below, without the response text.
	}
	throw new ServiceError(
		502,
		"OpenRouter's model data could not be read. Please try again.",
	);
}

function readCapabilities(host: Host): ModelHostCapability[] {
	const has = (parameter: string) =>
		host.supported_parameters.includes(parameter);
	const choice = host.supports_tool_choice;
	const supports: ModelHostCapability[] = [];
	if (has("tools") && choice?.auto !== false) supports.push("tools");
	if (has("tools") && has("tool_choice") && choice?.function)
		supports.push("forced_tool");
	if (has("structured_outputs")) supports.push("structured_output");
	if (has("reasoning")) supports.push("reasoning");
	return supports;
}

// A model can have several offers from one host. Equal ones are listed once.
function toHostRecords(hosts: Host[]): OpenRouterModelRecord["hosts"] {
	const records = hosts.map((host) => ({
		name: host.provider_name,
		supports: readCapabilities(host),
		safety_retention: host.safety_retention === true,
	}));
	return [
		...new Map(
			records.map((record) => [JSON.stringify(record), record]),
		).values(),
	];
}

/** Reads what a model can do on the hosts that the data policy allows. */
export async function describeOpenRouterModel(
	modelId: string,
	policy: OpenRouterDataPolicy,
	baseURL = OPENROUTER_BASE_URL,
) {
	const model = await read(`/model/${modelId}`, modelSchema, baseURL);
	if (!model)
		throw new ServiceError(404, `OpenRouter has no model named ${modelId}.`);
	const { id, architecture, endpoints } = model.data;
	if (
		!endpoints.includes("/api/v1/responses") ||
		!architecture.output_modalities.includes("text")
	) {
		throw new ServiceError(
			400,
			`${id} does not answer with text through OpenRouter's Responses API, which nodes need.`,
		);
	}

	const hosts =
		policy === "zdr"
			? (await read("/endpoints/zdr", zdrHostsSchema, baseURL))?.data.filter(
					(host) => host.model_id === id,
				)
			: (await read(`/models/${id}/endpoints`, hostsSchema, baseURL))?.data
					.endpoints;
	if (!hosts?.length) {
		throw new ServiceError(
			400,
			policy === "zdr"
				? `${id} has no host with zero data retention, which ${API_ENV_VAR.OPENROUTER_DATA_POLICY}=zdr needs. Choose another model.`
				: `OpenRouter lists no hosts for ${id}. Choose a model with a fixed name.`,
		);
	}
	return {
		id,
		record: {
			input_modalities: architecture.input_modalities,
			hosts: toHostRecords(hosts),
		} satisfies OpenRouterModelRecord,
	};
}

/** Adds one model to the catalog, or refreshes what is known about it. */
export async function addOpenRouterModel(
	db: PGDB,
	modelId: string,
	baseURL?: string,
): Promise<AddOpenRouterModelResponse> {
	const { id: name, record } = await describeOpenRouterModel(
		modelId,
		getOpenRouterDataPolicy(),
		baseURL,
	);
	const values = { type: "chat", config: { openrouter: record } };
	const [model] = await db
		.insert(schema.models)
		.values({ provider: "OPENROUTER", name, ...values })
		.onConflictDoUpdate({
			target: [
				schema.models.provider,
				schema.models.name,
				schema.models.version,
				schema.models.type,
			],
			set: { ...values, updatedAt: new Date() },
		})
		.returning({ id: schema.models.id });
	if (!model) throw new Error("Failed to add the model.");
	return { id: model.id, name, openRouter: record };
}
