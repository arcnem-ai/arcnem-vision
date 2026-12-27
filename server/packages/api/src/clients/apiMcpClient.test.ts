import { afterEach, beforeEach, expect, test } from "bun:test";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { ApiMcpClient } from "./apiMcpClient";
import {
	requireMcpInternalToken,
	signedOrganizationMeta,
} from "./internalMcpAuth";

const token = "0123456789abcdef0123456789abcdef";
const names = ["MCP_SERVER_URL", "MCP_INTERNAL_TOKEN"] as const;
const previous = names.map((name) => [name, process.env[name]] as const);

beforeEach(() => {
	process.env.MCP_INTERNAL_TOKEN = token;
});
afterEach(() => {
	for (const [name, value] of previous) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

test("signs an organization as the MCP service expects it", () => {
	// models/shared/internalauth/internalauth_test.go has the same value.
	expect(signedOrganizationMeta("org-1")).toEqual({
		"arcnem-vision/organization":
			"org-1.af9df84b096d25ff4ed49aadb15eea0b5e9c8598b57a11040adb2d6238cda8d7",
	});
});

test("refuses a missing or short token", () => {
	process.env.MCP_INTERNAL_TOKEN = "short";
	expect(requireMcpInternalToken).toThrow("MCP_INTERNAL_TOKEN");
	delete process.env.MCP_INTERNAL_TOKEN;
	expect(requireMcpInternalToken).toThrow("MCP_INTERNAL_TOKEN");
});

test("sends the token with each request and the signed organization with each call", async () => {
	const authorizations = new Set<string | null>();
	const organizations: unknown[] = [];
	const handler = createMcpHandler(() => {
		const server = new McpServer({ name: "internal", version: "1" });
		server.registerTool("whose", {}, (context) => {
			organizations.push(context.mcpReq._meta?.["arcnem-vision/organization"]);
			return { content: [{ type: "text", text: '{"ok":true}' }] };
		});
		return server;
	});
	const service = Bun.serve({
		port: 0,
		fetch(request) {
			authorizations.add(request.headers.get("authorization"));
			return handler.fetch(request);
		},
	});
	process.env.MCP_SERVER_URL = service.url.href;
	const client = new ApiMcpClient();
	try {
		// One connection serves every organization, so each call names its own.
		for (const organizationId of ["org-1", "org-2"]) {
			expect(
				await client.callTool<unknown>(organizationId, "whose", {}),
			).toEqual({ ok: true });
		}
		expect([...authorizations]).toEqual([`Bearer ${token}`]);
		expect(organizations).toEqual(
			["org-1", "org-2"].map(
				(id) => signedOrganizationMeta(id)["arcnem-vision/organization"],
			),
		);
	} finally {
		await client.close();
		await service.stop(true);
	}
});

test("connects again after the service refused the first connection", async () => {
	const handler = createMcpHandler(() => {
		const server = new McpServer({ name: "internal", version: "1" });
		server.registerTool("ping", {}, () => ({
			content: [{ type: "text", text: '{"ok":true}' }],
		}));
		return server;
	});
	let refuses = true;
	const service = Bun.serve({
		port: 0,
		fetch: (request) =>
			refuses
				? new Response("unavailable", { status: 503 })
				: handler.fetch(request),
	});
	process.env.MCP_SERVER_URL = service.url.href;
	const client = new ApiMcpClient();
	const ping = () => client.callTool<unknown>("org-1", "ping", {});
	try {
		await expect(ping()).rejects.toThrow();
		refuses = false;
		// Two calls at once share the new connection.
		expect(await Promise.all([ping(), ping()])).toEqual([
			{ ok: true },
			{ ok: true },
		]);
	} finally {
		await client.close();
		await service.stop(true);
	}
});
