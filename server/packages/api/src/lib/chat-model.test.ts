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
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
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
	GOOGLE: {
		model: "gemini-helium",
		label: "Google",
		key: "GEMINI_API_KEY",
		path: "/v1/interactions",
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
		option("GOOGLE", "gemini-4-carbon"),
		option("GOOGLE", "gemini-helium"),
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
		{ provider: "GOOGLE", name: "gemini-helium", version: "", type: "chat" },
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

describe.each(["OPENAI", "ANTHROPIC", "GOOGLE", "OPENROUTER"] as const)(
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
			expect(callTool.mock.calls[0]).toEqual([
				"org",
				"search_documents_in_scope",
				{ query: "overdue invoice", limit: 5, scope: {} },
			]);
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
				GOOGLE: [
					"Google is limiting requests. Try again later.",
					"Google is not available. Try again later.",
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

		test("document chat keeps an unexpected error's text for the log", async () => {
			const { chatModel } = start(provider, "DOCUMENT_CHAT_MODEL", []);
			const chat = buildDocumentChat(chatModel);
			const invoke = spyOn(chat.agent, "invoke").mockRejectedValue(
				new Error("connect ECONNREFUSED 10.0.0.7:3021"),
			);
			const logged = spyOn(console, "error").mockImplementation(() => {});
			stops.push(
				() => invoke.mockRestore(),
				() => logged.mockRestore(),
			);

			const response = createDocumentChatResponse({
				messages: [],
				conversationId: "conversation",
				organizationId: "org",
				userId: "user",
				scope: { kind: "organization", organizationId: "org" },
				chat,
			});
			const text = await response.text();
			expect(text).toContain("Document chat failed. Please try again.");
			expect(text).not.toContain("ECONNREFUSED");
			expect(JSON.stringify(logged.mock.calls)).toContain("ECONNREFUSED");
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
			await expect(draft(cut.chatModel)).rejects.toThrow("did not complete");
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

describe("Google", () => {
	const chat = (...replies: Parameters<typeof startFakeProvider>[1]) =>
		start("GOOGLE", "DOCUMENT_CHAT_MODEL", replies);

	test("errors that an operator can correct say how, without provider text", async () => {
		const message = `private text ${FAKE_KEY}`;
		// What the API answered to a made-up key.
		const wrongKey = {
			error: {
				code: 400,
				message,
				status: "INVALID_ARGUMENT",
				details: [{ reason: "API_KEY_INVALID" }],
			},
		};
		for (const [reply, expected] of [
			[
				{ status: 400, body: [wrongKey] },
				"Google refused the key in GEMINI_API_KEY.",
			],
			[
				{ status: 400, body: wrongKey },
				"Google refused the key in GEMINI_API_KEY.",
			],
			[
				{ status: 402, message, code: "payment_required" },
				"The Google account of GEMINI_API_KEY has no credit left.",
			],
			[
				{ status: 403, message, code: "permission_denied" },
				"Google does not allow this request with the key in GEMINI_API_KEY. Check the key and its project in Google AI Studio.",
			],
			[
				{ status: 404, message, code: "model_not_found" },
				"Google has no such model for the key in GEMINI_API_KEY.",
			],
			[
				{ status: 429, message, code: "quota_exceeded" },
				"The daily Google quota of GEMINI_API_KEY is used up.",
			],
			[
				{ status: 400, message, code: "invalid_request" },
				"Google could not process this request.",
			],
			[
				{ status: 400, message, code: "prohibited_content" },
				"Google declined this request.",
			],
		] as const) {
			const { fake, chatModel } = chat(reply);
			expect((await ask(chatModel)).error).toBe(expected);
			expect(fake.requests).toHaveLength(1);
		}
		const drafting = start("GOOGLE", "WORKFLOW_DRAFT_MODEL", [
			{ status: 400, body: [wrongKey] },
		]);
		const error = await draft(drafting.chatModel).catch((error) => error);
		expect(error).toBeInstanceOf(ServiceError);
		expect(error.message).toBe("Google refused the key in GEMINI_API_KEY.");
	});

	test("an error inside a 200 response is tried again", async () => {
		for (const away of [
			{ raw: { status: "failed", errors: [{ code: "service_unavailable" }] } },
			{ raw: { status: "failed", steps: [] } },
		]) {
			const { fake, chatModel } = chat(away, { text: "Hello." });
			expect((await ask(chatModel)).answer.trim()).toBe("Hello.");
			expect(fake.requests).toHaveLength(2);
		}
	});

	test("a finished answer is used although it lists faults", async () => {
		const { fake, chatModel } = chat({
			raw: {
				id: "v1_1",
				object: "interaction",
				model: "fake",
				status: "completed",
				steps: [
					{
						type: "model_output",
						content: [{ type: "text", text: "Hello." }],
					},
				],
				errors: [
					{
						code: "https://ai.google.dev/errors/service_unavailable",
						message: "private",
					},
				],
				usage: { total_input_tokens: 1, total_output_tokens: 1 },
			},
		});
		const { answer, error } = await ask(chatModel);
		expect(error).toBeUndefined();
		expect(answer.trim()).toBe("Hello.");
		expect(fake.requests).toHaveLength(1);
	});

	test("the key does not follow a redirect", async () => {
		for (const status of [302, 307]) {
			let asked = 0;
			let followed = 0;
			const other = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch() {
					followed++;
					return Response.json({});
				},
			});
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch() {
					asked++;
					return Response.redirect(other.url.href, status);
				},
			});
			stops.push(
				() => other.stop(true),
				() => server.stop(true),
			);
			configure({
				GEMINI_API_KEY: FAKE_KEY,
				DOCUMENT_CHAT_MODEL: "GOOGLE/gemini-helium",
			});
			const chatModel = createChatModel("DOCUMENT_CHAT_MODEL", {
				baseURL: server.url.origin,
				retryDelayMs: 1,
			});
			expect((await ask(chatModel)).error).toBe(
				"Google could not process this request.",
			);
			expect({ asked, followed }).toEqual({ asked: 1, followed: 0 });
		}
	});

	test("only GEMINI_API_KEY chooses the account", async () => {
		const fake = startFakeProvider("GOOGLE", [{ text: "Hello." }]);
		stops.push(fake.stop);
		configure({
			GEMINI_API_KEY: FAKE_KEY,
			GOOGLE_API_KEY: "another-account",
			DOCUMENT_CHAT_MODEL: "GOOGLE/gemini-helium",
		});
		await ask(
			createChatModel("DOCUMENT_CHAT_MODEL", { baseURL: fake.baseURL }),
		);
		expect(fake.requests[0]?.authorized).toBe(true);

		configure({
			GOOGLE_API_KEY: FAKE_KEY,
			DOCUMENT_CHAT_MODEL: "GOOGLE/gemini-helium",
		});
		expect(() => createChatModel("DOCUMENT_CHAT_MODEL")).toThrow(
			"GEMINI_API_KEY is not set.",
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
