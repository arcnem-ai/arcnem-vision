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
	"OPENROUTER_API_KEY",
	"OPENROUTER_DATA_POLICY",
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
	OPENROUTER: {
		model: "mistralai/mistral-5-flash",
		label: "OpenRouter",
		key: "OPENROUTER_API_KEY",
		path: "/v1/responses",
	},
} as const;

function start(
	provider: ChatModelProvider,
	setting: ChatModelSetting,
	replies: Parameters<typeof startFakeProvider>[1],
) {
	const { key, model } = PROVIDERS[provider];
	// Only this provider's key exists, so nothing can fall back to another.
	configure({ [key]: FAKE_KEY, [setting]: `${provider}/${model}` });
	const fake = startFakeProvider(provider, replies);
	stops.push(fake.stop);
	return {
		fake,
		chatModel: createChatModel(setting, {
			baseURL: fake.baseURL,
			retryDelayMs: 1,
		}),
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
		{
			...option("OPENROUTER", "mistralai/mistral-5-flash"),
			openRouter: {
				input_modalities: ["text", "image"],
				hosts: [
					{
						name: "Mistral",
						supports: ["tools" as const],
						safety_retention: false,
					},
				],
			},
		},
		{
			...option("OPENROUTER", "vendor/text-only"),
			openRouter: { input_modalities: ["text"], hosts: [] },
		},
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
		{
			provider: "OPENROUTER",
			name: "mistralai/mistral-5-flash",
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

function plan(
	provider: ChatModelProvider,
	model: string = PROVIDERS[provider].model,
) {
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
				model: `${provider} / ${model}`,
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

describe.each(["OPENAI", "ANTHROPIC", "OPENROUTER"] as const)(
	"%s",
	(provider) => {
		const { label, key, model, path } = PROVIDERS[provider];

		test("document chat searches through its subagent and cites its answer", async () => {
			const callTool = spyOn(
				ApiMcpClient.prototype,
				"callTool",
			).mockResolvedValue({
				matches: [
					{ ...citation, snippet: citation.excerpt, score: 1, citation },
				],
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
			const refused = start(provider, "DOCUMENT_CHAT_MODEL", [
				{ refusal: true },
			]);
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

		test("chat and drafting stop after a few attempts and say what to do", async () => {
			const [limited, away] = {
				OPENAI: [
					"OpenAI is limiting requests. Try again later.",
					"OpenAI is not available. Try again later.",
				],
				ANTHROPIC: [
					"Anthropic is limiting requests. Try again later.",
					"Anthropic is not available. Try again later.",
				],
				OPENROUTER: [
					"OpenRouter or the model's host is limiting requests. Try again later.",
					"The model's hosts are not available through OpenRouter, or no host follows OPENROUTER_DATA_POLICY=zdr. Try again later or choose another model.",
				],
			}[provider];
			for (const [status, expected] of [
				[429, limited],
				[503, away],
			] as const) {
				const replies = Array(9).fill({ status, message: "private" });
				const chat = start(provider, "DOCUMENT_CHAT_MODEL", replies);
				expect((await ask(chat.chatModel)).error).toBe(expected);
				expect(chat.fake.requests).toHaveLength(4);

				const drafting = start(provider, "WORKFLOW_DRAFT_MODEL", replies);
				const error = await draft(drafting.chatModel).catch((error) => error);
				expect(error).toBeInstanceOf(ServiceError);
				expect(error.message).toBe(expected);
				expect(drafting.fake.requests).toHaveLength(4);
			}
		});

		test("a provider that cannot be reached is reported as away", async () => {
			const { fake, chatModel } = start(provider, "DOCUMENT_CHAT_MODEL", []);
			await fake.stop();
			expect((await ask(chatModel)).error).toBe(
				`${label} is not available. Try again later.`,
			);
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
			expect(request).toMatchObject({
				path,
				authorized: true,
				body: { model },
			});
			const sent = JSON.stringify(request?.body);
			expect(sent).toContain(`_const:${model}`);
			expect(sent).toContain(`Choose ${provider} worker models`);
		});

		test("the draft generator reports a refusal and a cut-off", async () => {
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
		});
	},
);

describe("OpenRouter", () => {
	const chat = (...replies: Parameters<typeof startFakeProvider>[1]) =>
		start("OPENROUTER", "DOCUMENT_CHAT_MODEL", replies);

	test("every request asks for the hosts that the data policy allows", async () => {
		for (const [policy, routing] of [
			[
				undefined,
				{ require_parameters: true, data_collection: "deny", zdr: true },
			],
			["zdr", { require_parameters: true, data_collection: "deny", zdr: true }],
			["deny", { require_parameters: true, data_collection: "deny" }],
			["allow", { require_parameters: true, data_collection: "allow" }],
		] as const) {
			const fake = startFakeProvider("OPENROUTER", [{ text: "Hello." }]);
			stops.push(fake.stop);
			configure({
				OPENROUTER_API_KEY: FAKE_KEY,
				OPENROUTER_DATA_POLICY: policy,
				DOCUMENT_CHAT_MODEL: "OPENROUTER/mistralai/mistral-5-flash",
			});
			await ask(
				createChatModel("DOCUMENT_CHAT_MODEL", { baseURL: fake.baseURL }),
			);
			expect(fake.requests[0]?.body.provider).toEqual(routing);
		}
		configure({
			OPENROUTER_API_KEY: FAKE_KEY,
			OPENROUTER_DATA_POLICY: "strict",
			DOCUMENT_CHAT_MODEL: "OPENROUTER/mistralai/mistral-5-flash",
		});
		expect(() => createChatModel("DOCUMENT_CHAT_MODEL")).toThrow(
			"OPENROUTER_DATA_POLICY must be zdr, deny or allow.",
		);
	});

	test("errors that an operator can correct say how, without provider text", async () => {
		const message = `private text ${FAKE_KEY}`;
		for (const [reply, expected] of [
			[
				{ status: 402, message },
				"The OpenRouter account of OPENROUTER_API_KEY has no credit left for this request.",
			],
			[
				{
					status: 402,
					message,
					metadata: { limit_source: "openrouter_in_flight_budget" },
				},
				"Too many OpenRouter requests are running for the credit that is left. Try again later or add credit.",
			],
			[
				{
					status: 403,
					message,
					metadata: { limit_source: "openrouter_key_limit" },
				},
				"A spending limit on OPENROUTER_API_KEY is used up.",
			],
			[
				{ status: 404, message },
				"OpenRouter has no host for this model that can do what the request needs and follows OPENROUTER_DATA_POLICY=zdr.",
			],
			[{ status: 400, message }, "OpenRouter could not process this request."],
			[
				{ raw: { error: { code: 402, message } } },
				"The OpenRouter account of OPENROUTER_API_KEY has no credit left for this request.",
			],
			[
				{
					status: 403,
					message,
					metadata: { error_type: "content_policy_violation" },
				},
				"OpenRouter declined this request.",
			],
		] as const) {
			const { fake, chatModel } = chat(reply);
			expect((await ask(chatModel)).error).toBe(expected);
			expect(fake.requests).toHaveLength(1);
		}
		const drafting = start("OPENROUTER", "WORKFLOW_DRAFT_MODEL", [
			{ status: 402, message },
		]);
		const error = await draft(drafting.chatModel).catch((error) => error);
		expect(error).toBeInstanceOf(ServiceError);
		expect(error.message).toContain("no credit left");
	});

	test("a host that is away is tried again, also when the status was 200", async () => {
		const recovered = [
			{ status: 503, message: "away" },
			{ raw: { status: "failed", error_type: "provider_unavailable" } },
			{ raw: { error: { code: 502, message: "away" } } },
		].map((away) => chat(away, { text: "Hello." }));
		for (const { fake, chatModel } of recovered) {
			expect((await ask(chatModel)).answer.trim()).toBe("Hello.");
			expect(fake.requests).toHaveLength(2);
		}
	});

	test("a draft cannot use a model that cannot do what its node needs", async () => {
		const { fake, chatModel } = start("OPENROUTER", "WORKFLOW_DRAFT_MODEL", [
			{ text: plan("OPENROUTER", "vendor/text-only") },
		]);
		const error = await draft(chatModel).catch((error) => error);
		expect(error).toBeInstanceOf(ServiceError);
		expect(error.message).toBe(
			'Node "describe": OPENROUTER / vendor/text-only cannot read images, which this node needs.',
		);
		expect(JSON.stringify(fake.requests[0]?.body)).toContain(
			"OPENROUTER / vendor/text-only | cannot read images, cannot call tools, cannot run a supervisor",
		);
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
