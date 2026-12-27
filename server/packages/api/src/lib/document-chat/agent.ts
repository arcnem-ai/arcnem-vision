import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { ChatScope, DocumentChatCitation } from "@arcnem-vision/shared";
import {
	collectionSearcherResponseSchema,
	readDocumentContextOutputSchema,
	searchDocumentsInScopeOutputSchema,
} from "@arcnem-vision/shared";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import {
	createPatchToolCallsMiddleware,
	createSubAgentMiddleware,
	type SubAgent,
} from "deepagents";
import {
	createAgent,
	providerStrategy,
	type ToolRuntime,
	tool,
} from "langchain";
import { z } from "zod";
import { getApiMcpClient } from "@/clients/apiMcpClient";
import { API_ENV_VAR } from "@/env/apiEnvVar";
import { type ChatModelProvider, createChatModel } from "@/lib/chat-model";
import {
	browseDocumentsToolInputSchema,
	searchDocumentsToolInputSchema,
} from "./schemas";

type CitationSink = {
	citations: DocumentChatCitation[];
};

type DocumentChatRuntimeContext = {
	organizationId: string;
	userId: string;
	scope: ChatScope;
	citationSink: CitationSink;
};

const runtimeContextSchema = z.object({
	organizationId: z.string().min(1),
	userId: z.string().min(1),
	scope: z.any(),
	citationSink: z.any(),
});

function toMcpScope(scope: ChatScope) {
	return {
		project_ids: scope.projectIds,
		api_key_ids: scope.apiKeyIds,
		document_ids: scope.documentIds,
	};
}

const browseDocumentsTool = tool(
	async (
		input: z.infer<typeof browseDocumentsToolInputSchema>,
		runtime: ToolRuntime<Record<string, never>, DocumentChatRuntimeContext>,
	) => {
		const response = await getApiMcpClient().callTool(
			runtime.context.scope.organizationId,
			"browse_documents_in_scope",
			{
				limit: input.limit,
				scope: toMcpScope(runtime.context.scope),
			},
		);
		const parsed = searchDocumentsInScopeOutputSchema.parse(response);
		runtime.context.citationSink.citations.push(
			...parsed.matches.map((match) => match.citation),
		);
		return parsed;
	},
	{
		name: "browse_documents_in_scope",
		description:
			"Browse recent top-level documents in the current authenticated collection. Use this for recent themes, overviews, patterns, or other open-ended questions.",
		schema: browseDocumentsToolInputSchema,
	},
);

const searchDocumentsTool = tool(
	async (
		input: z.infer<typeof searchDocumentsToolInputSchema>,
		runtime: ToolRuntime<Record<string, never>, DocumentChatRuntimeContext>,
	) => {
		const response = await getApiMcpClient().callTool(
			runtime.context.scope.organizationId,
			"search_documents_in_scope",
			{
				query: input.query,
				limit: input.limit,
				scope: toMcpScope(runtime.context.scope),
			},
		);
		const parsed = searchDocumentsInScopeOutputSchema.parse(response);
		runtime.context.citationSink.citations.push(
			...parsed.matches.map((match) => match.citation),
		);
		return parsed;
	},
	{
		name: "search_documents_in_scope",
		description:
			"Search the current authenticated document collection for the user's query. Use this first to find relevant top-level documents.",
		schema: searchDocumentsToolInputSchema,
	},
);

const readDocumentContextTool = tool(
	async (
		input: { documentIds: string[] },
		runtime: ToolRuntime<Record<string, never>, DocumentChatRuntimeContext>,
	) => {
		const response = await getApiMcpClient().callTool(
			runtime.context.scope.organizationId,
			"read_document_context",
			{
				document_ids: input.documentIds,
				scope: toMcpScope(runtime.context.scope),
			},
		);
		const parsed = readDocumentContextOutputSchema.parse(response);
		runtime.context.citationSink.citations.push(
			...parsed.documents.map((document) => document.citation),
		);
		return parsed;
	},
	{
		name: "read_document_context",
		description:
			"Read grounded context for specific top-level documents, including metadata, OCR excerpts, and related segmentation excerpts.",
		schema: z.object({
			documentIds: z
				.array(z.string().min(1))
				.min(1)
				.max(6)
				.describe(
					"Top-level document IDs returned by search_documents_in_scope.",
				),
		}),
	},
);

const collectionSearcherSubagent = {
	name: "collection_searcher",
	description:
		"Searches the authenticated document collection and returns a concise evidence bundle for the parent agent.",
	systemPrompt: [
		"You are a retrieval specialist for a dashboard document collection.",
		"Always ground your work in the available tools.",
		"For open-ended questions about recent documents, themes, summaries, patterns, relevance, or what stands out across the collection, start with browse_documents_in_scope.",
		"For targeted questions about specific phrases, entities, topics, or document types, start with search_documents_in_scope.",
		"After browsing or searching, use read_document_context on the best candidate documents before finalizing your result.",
		"When calling search_documents_in_scope, always include a numeric limit. Use 5 unless the user clearly asks for broader or narrower coverage.",
		"When calling browse_documents_in_scope, always include a numeric limit. Use 5 unless the user clearly asks for broader or narrower coverage.",
		"In your structured response, always include apiKeyName. Use null when an API key name is unavailable.",
		"Return concise evidence, not polished end-user prose.",
		"Keep the result compact and focus on the strongest 3 to 6 documents.",
	].join("\n"),
	tools: [browseDocumentsTool, searchDocumentsTool, readDocumentContextTool],
} satisfies SubAgent;

// Claude's current models reject the forced tool call LangChain uses for a
// schema by default, and Claude's structured output rejects some JSON Schema
// limits. So Claude gets native structured output with those limits described.
// OpenRouter can serve Claude and other models with either limit, so it gets the
// same, and so does Google, whose advice for large schemas is the same.
function searcherResponseFormat(
	provider: ChatModelProvider,
): SubAgent["responseFormat"] {
	if (provider === "OPENAI") return collectionSearcherResponseSchema;
	return providerStrategy(
		transformJSONSchema(toJsonSchema(collectionSearcherResponseSchema)) as {
			type: "object";
			[key: string]: unknown;
		},
	);
}

export type DocumentChat = ReturnType<typeof buildDocumentChat>;

let cachedChat: DocumentChat | undefined;

export function getDocumentChat() {
	cachedChat ??= buildDocumentChat(
		createChatModel(API_ENV_VAR.DOCUMENT_CHAT_MODEL),
	);
	return cachedChat;
}

export function createCitationSink(): CitationSink {
	return { citations: [] };
}

export function buildDocumentChat({
	provider,
	model,
}: ReturnType<typeof createChatModel>) {
	const agent = createAgent({
		name: "document_collection_chat",
		model,
		contextSchema: runtimeContextSchema,
		systemPrompt: [
			"You are the document collection assistant for the dashboard.",
			"Answer questions about the authenticated document collection clearly and concisely.",
			"For any question that depends on document contents, OCR, descriptions, recency, or collection patterns, use the task tool with the collection_searcher subagent before answering.",
			"Do not mention internal tools, MCP, or subagents in the final answer.",
			"Stay grounded in the retrieved evidence. If the evidence is insufficient, say what you could not verify.",
		].join("\n"),
		middleware: [
			createSubAgentMiddleware({
				defaultModel: model,
				defaultTools: [],
				defaultMiddleware: [createPatchToolCallsMiddleware()],
				subagents: [
					{
						...collectionSearcherSubagent,
						responseFormat: searcherResponseFormat(provider),
					},
				],
				generalPurposeAgent: false,
			}),
			createPatchToolCallsMiddleware(),
		],
	});
	return { agent, provider };
}
