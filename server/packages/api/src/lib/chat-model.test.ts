import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { WorkflowModelOption } from "@arcnem-vision/shared";
import { ApiMcpClient } from "@/clients/apiMcpClient";
import {
	type ChatModelProvider,
	type ChatModelSetting,
	createChatModel,
} from "./chat-model";
import { FAKE_KEY, startFakeProvider } from "./chat-model.fixture";
import { buildDocumentChat } from "./document-chat/agent";
import { toAgentMessages } from "./document-chat/helpers";
import { createDocumentChatResponse } from "./document-chat/stream";
import { ServiceError } from "./service-error";
import { generateWorkflowDraftFromDescription } from "./workflow-draft-generator";

const SETTINGS = [
	"OPENAI_API_KEY",
	"ANTHROPIC_API_KEY",
	"DOCUMENT_CHAT_MODEL",
	"WORKFLOW_DRAFT_MODEL",
] as const;
const original = Object.fromEntries(
	SETTINGS.map((name) => [name, process.env[name]]),
);
const stops: Array<() => unknown> = [];

function configure(values: Partial<Record<(typeof SETTINGS)[number], string>>) {
	for (const name of SETTINGS) {
		if (values[name] === undefined) delete process.env[name];
		else process.env[name] = values[name];
	}
}

beforeEach(() => configure({}));
afterEach(async () => {
	configure(original);
	for (const stop of stops.splice(0)) await stop();
});

const PROVIDERS = {
	OPENAI: {
		model: "gpt-4.1-mini",
		label: "OpenAI",
		key: "OPENAI_API_KEY",
		path: "/v1/responses",
	},
	ANTHROPIC: {
		model: "claude-opus-5-6",
		label: "Anthropic",
		key: "ANTHROPIC_API_KEY",
		path: "/v1/messages",
	},
} as const;

function start(
	provider: ChatModelProvider,
	setting: ChatModelSetting,
	replies: Parameters<typeof startFakeProvider>[1],
	maxRetries = 1,
) {
	const { key, model } = PROVIDERS[provider];
	// Only this provider's key exists, so nothing can fall back to another.
	configure({ [key]: FAKE_KEY, [setting]: `${provider}/${model}` });
	const fake = startFakeProvider(provider, replies);
	stops.push(fake.stop);
	return {
		fake,
		chatModel: createChatModel(setting, { baseURL: fake.baseURL, maxRetries }),
	};
}

async function ask(
	chatModel: ReturnType<typeof createChatModel>,
	messages = toAgentMessages([
		{ role: "user", content: "Which invoice is overdue?" },
	]),
) {
	const response = createDocumentChatResponse({
		messages,
		conversationId: "conversation",
		organizationId: "org",
		userId: "user",
		scope: { kind: "organization", organizationId: "org" },
		chat: buildDocumentChat(chatModel),
	});
	const events = (await response.text())
		.split("\n\n")
		.filter((line) => line.startsWith("data: {"))
		.map((line) => JSON.parse(line.slice("data: ".length)));
	return {
		answer: events
			.filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
			.map((event) => event.delta)
			.join(""),
		sources: events.find((event) => event.name === "assistant_sources")?.value
			.citations,
		error: events.find((event) => event.type === "RUN_ERROR")?.message,
	};
}

const citation = {
	documentId: "doc-1",
	projectId: "project",
	projectName: "Invoices",
	label: "Invoice 7",
	excerpt: "Overdue since May",
	matchReason: "text",
};

const evidence = {
	querySummary: "overdue invoices",
	documents: [
		{
			documentId: "doc-1",
			label: "Invoice 7",
			projectName: "Invoices",
			apiKeyName: null,
			matchReason: "text",
			snippet: "Overdue since May",
			keyFacts: ["Overdue"],
		},
	],
};

const option = (provider: string, name: string): WorkflowModelOption => ({
	id: `${provider}-${name}`,
	provider,
	name,
	type: "chat",
	label: `${provider} / ${name}`,
	decisionAdapter: null,
});
const catalog = {
	modelCatalog: [
		option("ANTHROPIC", "claude-fable-5-2"),
		option("ANTHROPIC", "claude-opus-5-6"),
		option("OPENAI", "gpt-4.1-mini"),
	],
	toolCatalog: [],
	executionModelCatalog: [
		{ provider: "OPENAI", name: "gpt-4.1-mini", version: "", type: "chat" },
		{
			provider: "ANTHROPIC",
			name: "claude-opus-5-6",
			version: "",
			type: "chat",
		},
	],
};

function draft(chatModel: ReturnType<typeof createChatModel>) {
	return generateWorkflowDraftFromDescription({
		workflowDescription: "Describe the document.",
		catalog,
		chatModel,
	});
}

function plan(provider: ChatModelProvider) {
	return JSON.stringify({
		impossibleReason: "",
		name: "Describe",
		description: "",
		entryNode: "describe",
		nodes: [
			{
				nodeKey: "describe",
				nodeType: "worker",
				inputKey: "temp_url",
				outputKey: "description",
				model: `${provider} / ${PROVIDERS[provider].model}`,
				tools: [],
				systemMessage: "Describe the document.",
				maxIterations: 1,
				inputMode: "image_url",
				inputPrompt: "Describe.",
				members: [],
				finishTarget: "",
				sourceKey: "",
				operator: "",
				value: "",
				caseSensitive: false,
				trueTarget: "",
				falseTarget: "",
				inputMappingEntries: [],
				inputParamEntries: [],
				outputMappingEntries: [],
			},
		],
		edges: [{ fromNode: "describe", toNode: "END" }],
	});
}

describe.each(["OPENAI", "ANTHROPIC"] as const)("%s", (provider) => {
	const { label, key, model, path } = PROVIDERS[provider];

	test("document chat searches through its subagent and cites its answer", async () => {
		const callTool = spyOn(
			ApiMcpClient.prototype,
			"callTool",
		).mockResolvedValue({
			matches: [{ ...citation, snippet: citation.excerpt, score: 1, citation }],
		});
		stops.push(() => callTool.mockRestore());
		const { fake, chatModel } = start(provider, "DOCUMENT_CHAT_MODEL", [
			{
				tool: "task",
				input: {
					description: "Find overdue invoices",
					subagent_type: "collection_searcher",
				},
			},
			{
				tool: "search_documents_in_scope",
				input: { query: "overdue invoice", limit: 5 },
			},
			{ text: JSON.stringify(evidence) },
			{ text: "Invoice 7 is overdue." },
		]);

		const result = await ask(chatModel);
		expect(result.error).toBeUndefined();
		expect(result.answer.trim()).toBe("Invoice 7 is overdue.");
		expect(result.sources).toEqual([citation]);
		expect(callTool.mock.calls[0]?.[1]).toEqual({
			query: "overdue invoice",
			limit: 5,
			scope: { organization_id: "org" },
		});
		expect(fake.requests).toHaveLength(4);
		for (const request of fake.requests) {
			expect(request).toMatchObject({
				path,
				authorized: true,
				body: { model },
			});
		}
		// The evidence reaches the parent agent.
		expect(JSON.stringify(fake.requests[3]?.body)).toContain(
			"Overdue since May",
		);
	});

	test("document chat reports a refusal and a cut-off answer", async () => {
		const refused = start(provider, "DOCUMENT_CHAT_MODEL", [{ refusal: true }]);
		expect((await ask(refused.chatModel)).error).toBe(
			`${label} declined this request.`,
		);
		const cut = start(provider, "DOCUMENT_CHAT_MODEL", [
			{ truncated: "Invoice" },
		]);
		const result = await ask(cut.chatModel);
		expect(result.error).toBe(
			`${label} did not complete the response. Please retry.`,
		);
		expect(result.answer).toBe("");
	});

	test("document chat retries a rate limit", async () => {
		const { fake, chatModel } = start(provider, "DOCUMENT_CHAT_MODEL", [
			{ status: 429, message: "slow down" },
			{ text: "Hello." },
		]);
		expect((await ask(chatModel)).answer.trim()).toBe("Hello.");
		expect(fake.requests).toHaveLength(2);
	});

	test("document chat continues after an answer that failed", async () => {
		const { chatModel } = start(provider, "DOCUMENT_CHAT_MODEL", [
			{ text: "Hello." },
		]);
		const result = await ask(
			chatModel,
			toAgentMessages([
				{ role: "user", content: "Hi" },
				{ role: "assistant", content: "" },
				{ role: "user", content: "Hi again" },
			]),
		);
		expect(result.error).toBeUndefined();
		expect(result.answer.trim()).toBe("Hello.");
	});

	test("a refused key names the setting and never repeats the key", async () => {
		const refusal = {
			status: 401,
			message: `Incorrect API key provided: ${FAKE_KEY}`,
		};
		const chat = start(provider, "DOCUMENT_CHAT_MODEL", [refusal]);
		expect((await ask(chat.chatModel)).error).toBe(
			`${label} refused the key in ${key}.`,
		);
		expect(chat.fake.requests).toHaveLength(1);

		const drafting = start(provider, "WORKFLOW_DRAFT_MODEL", [refusal]);
		const error = await draft(drafting.chatModel).catch((error) => error);
		expect(error).toBeInstanceOf(ServiceError);
		expect(error.message).toBe(`${label} refused the key in ${key}.`);
	});

	test("the draft generator writes a draft with its own provider's models", async () => {
		const { fake, chatModel } = start(provider, "WORKFLOW_DRAFT_MODEL", [
			{ text: plan(provider) },
		]);
		const result = await draft(chatModel);
		expect(result.nodes[0]?.modelId).toBe(`${provider}-${model}`);
		const request = fake.requests[0];
		expect(request).toMatchObject({ path, authorized: true, body: { model } });
		const sent = JSON.stringify(request?.body);
		expect(sent).toContain(`_const:${model}`);
		expect(sent).toContain(`Choose ${provider} worker models`);
	});

	test("the draft generator reports a refusal, a cut-off and a rate limit", async () => {
		const refused = start(provider, "WORKFLOW_DRAFT_MODEL", [
			{ refusal: true },
		]);
		const refusal = await draft(refused.chatModel).catch((error) => error);
		expect(refusal).toBeInstanceOf(ServiceError);
		expect(refusal.message).toBe(`${label} declined this request.`);

		const cut = start(provider, "WORKFLOW_DRAFT_MODEL", [
			{ truncated: '{"name":' },
		]);
		expect(draft(cut.chatModel)).rejects.toThrow("did not complete");

		const limited = start(
			provider,
			"WORKFLOW_DRAFT_MODEL",
			[{ status: 429, message: "slow down" }],
			0,
		);
		const error = await draft(limited.chatModel).catch((error) => error);
		expect(error).not.toBeInstanceOf(ServiceError);
		expect(error.status).toBe(429);
	});
});

describe("settings", () => {
	test("a missing or malformed model setting names itself", () => {
		for (const value of [undefined, "claude-opus-5-6", "OPENAI/", "GEMINI/x"]) {
			configure({ DOCUMENT_CHAT_MODEL: value, OPENAI_API_KEY: FAKE_KEY });
			expect(() => createChatModel("DOCUMENT_CHAT_MODEL")).toThrow(
				/^DOCUMENT_CHAT_MODEL must be PROVIDER\/model/,
			);
		}
	});

	test("a missing key names its setting and never uses the other provider", async () => {
		configure({
			OPENAI_API_KEY: FAKE_KEY,
			WORKFLOW_DRAFT_MODEL: "ANTHROPIC/claude-opus-5-6",
		});
		const error = await generateWorkflowDraftFromDescription({
			workflowDescription: "Describe the document.",
			catalog,
		}).catch((error) => error);
		expect(error).toBeInstanceOf(ServiceError);
		expect(error.message).toBe(
			"ANTHROPIC_API_KEY is not set. WORKFLOW_DRAFT_MODEL selects a model from Anthropic, which needs it.",
		);
	});

	test("each feature has its own model", () => {
		configure({
			OPENAI_API_KEY: FAKE_KEY,
			ANTHROPIC_API_KEY: FAKE_KEY,
			DOCUMENT_CHAT_MODEL: "ANTHROPIC/claude-haiku-5-5",
			WORKFLOW_DRAFT_MODEL: "OPENAI/gpt-4.1-mini",
		});
		expect(createChatModel("DOCUMENT_CHAT_MODEL").model.model).toBe(
			"claude-haiku-5-5",
		);
		expect(createChatModel("WORKFLOW_DRAFT_MODEL").model.model).toBe(
			"gpt-4.1-mini",
		);
	});
});
