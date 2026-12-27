import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { desc, eq } from "drizzle-orm";

const { documentDescriptions, documents } = schema;

// Each model can describe a document, so a plain join returns the document once
// per model. Join this laterally to get the latest description only.
export function latestDocumentDescription(db: PGDB) {
	return db
		.select({ text: documentDescriptions.text })
		.from(documentDescriptions)
		.where(eq(documentDescriptions.documentId, documents.id))
		.orderBy(desc(documentDescriptions.createdAt))
		.limit(1)
		.as("latest_description");
}
