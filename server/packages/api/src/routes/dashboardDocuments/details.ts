import { schema } from "@arcnem-vision/db";
import {
	type DocumentFindingsResponse,
	type DocumentPublication,
	type DocumentResultsResponse,
	documentPublicationInputSchema,
} from "@arcnem-vision/shared";
import { desc, eq, sql } from "drizzle-orm";
import type { Hono } from "hono";
import {
	type DocumentOCRRow,
	type DocumentSegmentationRow,
	findDashboardDocumentById,
	listDocumentFindings,
	resolveAccessibleDashboardDocument,
	toOCRResultItem,
	toSegmentedResultItem,
} from "@/lib/dashboard-documents";
import { getPublicDocumentURL } from "@/lib/document-api";
import {
	buildDocumentProcessUploadEventData,
	DOCUMENT_PROCESS_UPLOAD_EVENT,
} from "@/lib/document-uploads/processing-event";
import { readId, readValidatedBody } from "@/lib/request-validation";
import { listDocumentResults } from "@/lib/run-results/document-results";
import { withLatestResults } from "@/lib/run-results/list-results";
import { findActiveWorkflowById } from "@/lib/workflow-run-availability";
import { requireSession } from "@/middleware/requireSession";
import type { HonoServerContext } from "@/types/serverContext";

const { documentOCRResults, documents, models } = schema;

function toPublication(document: {
	objectKey: string;
	visibility: string;
}): DocumentPublication {
	return {
		isPublished: document.visibility === "public",
		publicUrl: getPublicDocumentURL(document),
	};
}

export function registerDashboardDocumentDetailRoutes(
	router: Hono<HonoServerContext>,
) {
	router.get("/dashboard/documents/:id", requireSession, async (c) => {
		const requested = readId(c, "documentId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const documentId = requested.id;

		const documentAccess = await resolveAccessibleDashboardDocument(
			c,
			documentId,
		);
		if ("message" in documentAccess) {
			return c.json({ message: documentAccess.message }, documentAccess.status);
		}

		const document = await findDashboardDocumentById(c, documentId);
		if (!document) {
			return c.json({ message: "Document not found" }, 404);
		}

		const [item] = await withLatestResults(
			c.get("dbClient"),
			c.get("s3Client"),
			documentAccess.document.organizationId,
			[document],
		);
		return c.json(item);
	});

	router.get(
		"/dashboard/documents/:id/publication",
		requireSession,
		async (c) => {
			const requested = readId(c, "documentId", c.req.param("id"));
			if (!requested.ok) return requested.response;
			const access = await resolveAccessibleDashboardDocument(c, requested.id);
			if ("message" in access) {
				return c.json({ message: access.message }, access.status);
			}

			const [document] = await c
				.get("dbClient")
				.select({
					objectKey: documents.objectKey,
					visibility: documents.visibility,
				})
				.from(documents)
				.where(eq(documents.id, requested.id));
			return document
				? c.json(toPublication(document))
				: c.json({ message: "Document not found" }, 404);
		},
	);

	// Published is the visibility "public" of the service API. A picture that is
	// taken back belongs to the organization again, like a dashboard upload. One that
	// was not published keeps its visibility: "private" must not become wider.
	router.put(
		"/dashboard/documents/:id/publication",
		requireSession,
		async (c) => {
			const requested = readId(c, "documentId", c.req.param("id"));
			if (!requested.ok) return requested.response;
			const parsed = await readValidatedBody(c, documentPublicationInputSchema);
			if (!parsed.ok) return parsed.response;
			const access = await resolveAccessibleDashboardDocument(c, requested.id);
			if ("message" in access) {
				return c.json({ message: access.message }, access.status);
			}

			const [document] = await c
				.get("dbClient")
				.update(documents)
				.set({
					visibility: parsed.data.isPublished
						? "public"
						: sql`CASE WHEN ${documents.visibility} = 'public' THEN 'org' ELSE ${documents.visibility} END`,
				})
				.where(eq(documents.id, requested.id))
				.returning({
					objectKey: documents.objectKey,
					visibility: documents.visibility,
				});
			return document
				? c.json(toPublication(document))
				: c.json({ message: "Document not found" }, 404);
		},
	);

	router.get("/dashboard/documents/:id/results", requireSession, async (c) => {
		const requested = readId(c, "documentId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const access = await resolveAccessibleDashboardDocument(c, requested.id);
		if ("message" in access) {
			return c.json({ message: access.message }, access.status);
		}

		return c.json({
			results: await listDocumentResults(c.get("dbClient"), {
				// The runs keep the ID as text, in lower case.
				documentId: requested.id.toLowerCase(),
				organizationId: access.document.organizationId,
			}),
		} satisfies DocumentResultsResponse);
	});

	router.post("/dashboard/documents/:id/run", requireSession, async (c) => {
		const requested = readId(c, "documentId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const documentId = requested.id;

		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ message: "Invalid JSON request body" }, 400);
		}

		if (!body || typeof body !== "object") {
			return c.json({ message: "Request body is required" }, 400);
		}

		const { workflowId } = body as {
			workflowId?: unknown;
		};
		if (typeof workflowId !== "string" || workflowId.trim().length === 0) {
			return c.json({ message: "workflowId is required" }, 400);
		}
		const requestedWorkflow = readId(c, "workflowId", workflowId);
		if (!requestedWorkflow.ok) return requestedWorkflow.response;

		const dbClient = c.get("dbClient");
		const inngestClient = c.get("inngestClient");
		const documentAccess = await resolveAccessibleDashboardDocument(
			c,
			documentId,
		);
		if ("message" in documentAccess) {
			return c.json({ message: documentAccess.message }, documentAccess.status);
		}
		const { document: targetDocument } = documentAccess;

		const workflow = await findActiveWorkflowById(
			dbClient,
			targetDocument.organizationId,
			requestedWorkflow.id,
		);
		if (!workflow) {
			return c.json({ message: "Workflow not found" }, 404);
		}

		try {
			await inngestClient.send({
				name: DOCUMENT_PROCESS_UPLOAD_EVENT,
				data: buildDocumentProcessUploadEventData({
					documentId: targetDocument.id,
					organizationId: targetDocument.organizationId,
					agentGraphId: workflow.id,
				}),
			});
		} catch {
			return c.json(
				{ message: "The workflow could not start. Try again in a moment." },
				502,
			);
		}

		return c.json({
			status: "queued",
			documentId: targetDocument.id,
			workflowId: workflow.id,
			workflowName: workflow.name,
		});
	});

	router.get("/dashboard/documents/:id/findings", requireSession, async (c) => {
		const requested = readId(c, "documentId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const runId = c.req.query("runId");
		const requestedRun = runId ? readId(c, "runId", runId) : null;
		if (requestedRun && !requestedRun.ok) return requestedRun.response;

		const documentAccess = await resolveAccessibleDashboardDocument(
			c,
			requested.id,
		);
		if ("message" in documentAccess) {
			return c.json({ message: documentAccess.message }, documentAccess.status);
		}

		return c.json({
			results: await listDocumentFindings(c.get("dbClient"), {
				documentId: requested.id,
				runId: requestedRun?.id,
			}),
		} satisfies DocumentFindingsResponse);
	});

	router.get("/dashboard/documents/:id/ocr", requireSession, async (c) => {
		const requested = readId(c, "documentId", c.req.param("id"));
		if (!requested.ok) return requested.response;
		const documentId = requested.id;

		const dbClient = c.get("dbClient");
		const documentAccess = await resolveAccessibleDashboardDocument(
			c,
			documentId,
		);
		if ("message" in documentAccess) {
			return c.json({ message: documentAccess.message }, documentAccess.status);
		}

		const ocrRows = await dbClient
			.select({
				ocrResultId: documentOCRResults.id,
				ocrCreatedAt: documentOCRResults.createdAt,
				modelLabel: sql<string>`CONCAT(${models.provider}, '/', ${models.name})`,
				text: documentOCRResults.text,
				avgConfidence: documentOCRResults.avgConfidence,
				result: documentOCRResults.result,
			})
			.from(documentOCRResults)
			.innerJoin(models, eq(documentOCRResults.modelId, models.id))
			.where(eq(documentOCRResults.documentId, documentId))
			.orderBy(desc(documentOCRResults.createdAt), desc(documentOCRResults.id));

		return c.json({
			ocrResults: ocrRows.map((row) => toOCRResultItem(row as DocumentOCRRow)),
		});
	});

	router.get(
		"/dashboard/documents/:id/segmentations",
		requireSession,
		async (c) => {
			const requested = readId(c, "documentId", c.req.param("id"));
			if (!requested.ok) return requested.response;
			const documentId = requested.id;

			const dbClient = c.get("dbClient");
			const documentAccess = await resolveAccessibleDashboardDocument(
				c,
				documentId,
			);
			if ("message" in documentAccess) {
				return c.json(
					{ message: documentAccess.message },
					documentAccess.status,
				);
			}
			const { document: sourceDocument } = documentAccess;

			const segmentedRows = await dbClient.execute(sql`
				SELECT
					ds.id AS "segmentationId",
					ds.created_at AS "segmentationCreatedAt",
					CONCAT(m.provider, '/', m.name) AS "modelLabel",
					COALESCE(ds.input ->> 'text_prompt', ds.input ->> 'prompt') AS prompt,
					d.id,
					d.object_key AS "objectKey",
					d.file_name AS "fileName",
					d.content_type AS "contentType",
					d.size_bytes AS "sizeBytes",
					d.created_at AS "createdAt",
					dd_latest.text AS description,
					d.project_id AS "projectId",
					d.api_key_id AS "apiKeyId"
				FROM document_segmentations ds
				INNER JOIN documents d
					ON d.id = ds.segmented_document_id
				INNER JOIN models m
					ON m.id = ds.model_id
				LEFT JOIN LATERAL (
					SELECT dd.text
					FROM document_descriptions dd
					WHERE dd.document_id = d.id
					ORDER BY dd.created_at DESC
					LIMIT 1
				) dd_latest ON TRUE
				WHERE ds.source_document_id = ${documentId}
					AND d.organization_id = ${sourceDocument.organizationId}
				ORDER BY ds.created_at DESC, d.created_at DESC
			`);

			return c.json({
				segmentedResults: segmentedRows.rows.map((row) =>
					toSegmentedResultItem(
						row as DocumentSegmentationRow,
						c.get("s3Client"),
					),
				),
			});
		},
	);
}
