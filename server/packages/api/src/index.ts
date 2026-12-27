import "zod/compile";

import { getDB } from "@arcnem-vision/db/server";
import { VISION_VERSION } from "@arcnem-vision/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import { openAPIRouteHandler } from "hono-openapi";
import { pinoLogger } from "hono-pino";
import { serve } from "inngest/hono";
import { auth } from "@/lib/auth";
import { requireAuthEmailDelivery } from "@/lib/auth-email";
import { isTrustedOrigin } from "@/lib/auth-origins";
import { handleUnexpectedError } from "@/lib/unexpected-error";
import { createWebhookDeliveryFunction } from "@/lib/webhooks/deliver";
import { requireWebhookSecretEncryptionKey } from "@/lib/webhooks/signing";
import { ackUploadRouter } from "@/routes/ackUpload";
import { authRouter } from "@/routes/auth";
import { getInngestClient } from "./clients/inngest";
import { requireMcpInternalToken } from "./clients/internalMcpAuth";
import { getS3Client } from "./clients/s3";
import { MAX_API_BODY_BYTES } from "./constants/requests";
import { getAPIEnvVar } from "./env/getAPIEnvVar";
import {
	allowsPrivateWebhookDestinations,
	assertLocalOnlySettings,
	isAPIDebugModeEnabled,
} from "./env/localOnlySettings";
import { dashboardRouter } from "./routes/dashboard";
import { dashboardDocumentsRouter } from "./routes/dashboardDocuments";
import { documentsRouter } from "./routes/documents";
import { mcpRouter } from "./routes/mcp";
import { publicDocumentsRouter } from "./routes/publicDocuments";
import { serviceRouter } from "./routes/service";
import { serviceWebhooksRouter } from "./routes/serviceWebhooks";
import { uploadRouter } from "./routes/upload";
import type { HonoServerContext } from "./types/serverContext";

const app = new Hono<HonoServerContext>({
	strict: false,
});
app.onError(handleUnexpectedError);
assertLocalOnlySettings();
const isDebugMode = isAPIDebugModeEnabled();
requireWebhookSecretEncryptionKey();
requireAuthEmailDelivery();
requireMcpInternalToken();

app.use(
	"*",
	cors({
		origin: (origin) => {
			if (!origin) return undefined;
			if (isDebugMode) return origin;
			if (isTrustedOrigin(origin)) return origin;
		},
		allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
		allowHeaders: [
			"Content-Type",
			"Authorization",
			"x-api-key",
			"MCP-Protocol-Version",
			"MCP-Session-Id",
			"DPoP",
		],
		exposeHeaders: [
			"Content-Length",
			"X-Request-Id",
			"WWW-Authenticate",
			"MCP-Protocol-Version",
			"MCP-Session-Id",
		],
		maxAge: 600,
		credentials: true,
	}),
);

app.use(requestId());

// Uploads go straight to storage, so API bodies are small JSON. Inngest's own
// callbacks carry run state and are exempt.
const apiBodyLimit = bodyLimit({
	maxSize: MAX_API_BODY_BYTES,
	onError: (c) =>
		c.json(
			{
				message: `Request body exceeds ${MAX_API_BODY_BYTES} bytes`,
				maxBytes: MAX_API_BODY_BYTES,
			},
			413,
		),
});
app.use("/api/*", (c, next) =>
	c.req.path === "/api/inngest" ? next() : apiBodyLimit(c, next),
);

app.use(
	pinoLogger({
		pino: {
			level: "debug",
			redact: [
				'req.headers["x-api-key"]',
				"req.headers.authorization",
				"req.headers.cookie",
				"req.headers.dpop",
			],
		},
	}),
);

app.use("*", async (c, next) => {
	const session = await auth.api.getSession({
		headers: c.req.raw.headers,
	});

	c.set("user", session?.user ?? null);
	c.set("session", session?.session ?? null);

	await next();
});

app.use("*", async (c, next) => {
	const s3Client = getS3Client();

	c.set("s3Client", s3Client);

	await next();
});

app.use("*", async (c, next) => {
	const inngestClient = getInngestClient();

	c.set("inngestClient", inngestClient);

	await next();
});

app.use("*", async (c, next) => {
	const dbClient = getDB();

	c.set("dbClient", dbClient);

	await next();
});

const inngestFunctions = [
	createWebhookDeliveryFunction(getInngestClient(), getDB, {
		allowPrivateHttp: allowsPrivateWebhookDestinations(),
	}),
];

// INNGEST_SERVE_ORIGIN is this API's own origin, where Inngest calls back.
const inngestHandler = serve({
	client: getInngestClient(),
	functions: inngestFunctions,
	serveOrigin: getAPIEnvVar("INNGEST_SERVE_ORIGIN"),
});

app.on(["GET", "PUT", "POST"], "/api/inngest", inngestHandler);

const routes = [
	authRouter,
	uploadRouter,
	ackUploadRouter,
	documentsRouter,
	publicDocumentsRouter,
	serviceRouter,
	serviceWebhooksRouter,
	mcpRouter,
	dashboardDocumentsRouter,
	dashboardRouter,
];

routes.forEach((route) => {
	app.basePath("/api").route("/", route);
});

// OAuth discovery is rooted at the API origin, outside the /api route group.
app.get("/.well-known/*", (c) => auth.handler(c.req.raw));

app.get(
	"/api/openapi.json",
	openAPIRouteHandler(app, {
		documentation: {
			openapi: "3.1.0",
			info: {
				title: "Arcnem Vision Service API",
				version: VISION_VERSION,
				description:
					"Project-scoped image ingestion and workflow orchestration API for service integrations.",
			},
			tags: [
				{
					name: "Service",
					description:
						"Upload images, acknowledge documents, run workflows, search documents, and manage visibility with service API keys.",
				},
			],
			security: [{ ApiKeyAuth: [] }],
			components: {
				securitySchemes: {
					ApiKeyAuth: {
						type: "apiKey",
						in: "header",
						name: "x-api-key",
					},
				},
			},
		},
		includeEmptyPaths: false,
	}),
);

app.get("/health", async (c) => c.json({ status: "ok" }));

export default app;
