import { schema } from "@arcnem-vision/db";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { PRESIGN_GET_EXPIRES_IN_SECONDS } from "@/lib/document-api";
import { readId } from "@/lib/request-validation";
import type { HonoServerContext } from "@/types/serverContext";

const { documents } = schema;

export const publicDocumentsRouter = new Hono<HonoServerContext>({
	strict: false,
});

// The only way to a picture without a key or a session. It asks the database
// every time and must not be cached, so a picture that is taken back is closed.
publicDocumentsRouter.get("/public/documents/:id", async (c) => {
	c.header("Cache-Control", "no-store");
	const requested = readId(c, "documentId", c.req.param("id"));
	if (!requested.ok) return requested.response;

	const [document] = await c
		.get("dbClient")
		.select({ objectKey: documents.objectKey })
		.from(documents)
		.where(
			and(eq(documents.id, requested.id), eq(documents.visibility, "public")),
		);
	if (!document) return c.json({ message: "Document not found" }, 404);

	return c.redirect(
		c.get("s3Client").presign(document.objectKey, {
			method: "GET",
			expiresIn: PRESIGN_GET_EXPIRES_IN_SECONDS,
		}),
		302,
	);
});
