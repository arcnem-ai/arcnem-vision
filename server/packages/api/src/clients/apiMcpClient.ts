import { VISION_VERSION } from "@arcnem-vision/shared";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { getAPIEnvVar } from "@/env/getAPIEnvVar";
import {
	requireMcpInternalToken,
	signedOrganizationMeta,
} from "./internalMcpAuth";

async function openClient() {
	const client = new Client(
		{
			name: "arcnem-vision-api",
			version: VISION_VERSION,
		},
		{
			capabilities: {},
			supportedProtocolVersions: ["2026-07-28", "2025-11-25"],
			versionNegotiation: { mode: "auto" },
		},
	);
	await client.connect(
		new StreamableHTTPClientTransport(
			new URL(getAPIEnvVar(API_ENV_VAR.MCP_SERVER_URL)),
			{
				requestInit: {
					headers: { Authorization: `Bearer ${requireMcpInternalToken()}` },
				},
			},
		),
	);
	return client;
}

export class ApiMcpClient {
	private client: Promise<Client> | undefined;

	/** Calls at the same time share one connection. */
	connect() {
		this.client ??= openClient().catch((error) => {
			// A transport starts only once, so the next call needs a new client.
			this.client = undefined;
			throw error;
		});
		return this.client;
	}

	/** Calls a tool for one organization; no argument can name another one. */
	async callTool<TOutput>(
		organizationId: string,
		name: string,
		args: Record<string, unknown>,
	): Promise<TOutput> {
		const client = await this.connect();

		const result = await client.callTool({
			name,
			arguments: args,
			_meta: signedOrganizationMeta(organizationId),
		});

		const content = (result as { content?: unknown }).content;
		if (!Array.isArray(content)) {
			throw new Error(`MCP tool ${name} returned no content payload.`);
		}

		const textContent = content.find(
			(item): item is { type: "text"; text: string } =>
				typeof item === "object" &&
				item !== null &&
				"type" in item &&
				item.type === "text" &&
				"text" in item &&
				typeof item.text === "string",
		);

		if (!textContent) {
			throw new Error(`MCP tool ${name} returned no text content.`);
		}

		try {
			return JSON.parse(textContent.text) as TOutput;
		} catch (error) {
			throw new Error(
				error instanceof Error
					? `MCP tool ${name} returned invalid JSON: ${error.message}`
					: `MCP tool ${name} returned invalid JSON.`,
			);
		}
	}

	async close() {
		const client = this.client;
		this.client = undefined;
		await (await client)?.close();
	}
}

let cachedApiMcpClient: ApiMcpClient | undefined;

export function getApiMcpClient() {
	cachedApiMcpClient ??= new ApiMcpClient();
	return cachedApiMcpClient;
}
