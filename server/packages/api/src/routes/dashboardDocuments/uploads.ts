import type { Hono } from "hono";
import {
	findDashboardProjectUploadTarget,
	findIssuedDashboardUpload,
	findOrganizationDocumentItem,
	hasDashboardOrganizationAccess,
} from "@/lib/dashboard-documents";
import {
	acknowledgeDashboardUpload,
	isDocumentVisibility,
	issuePresignedUpload,
	parseAckRequestBody,
	parsePresignRequestBody,
	readJSONBody,
	respondWithAcknowledgement,
	toDocumentUploadErrorResponse,
} from "@/lib/document-uploads";
import { readId } from "@/lib/request-validation";
import { requireSession } from "@/middleware/requireSession";
import type { HonoServerContext } from "@/types/serverContext";

export function registerDashboardDocumentUploadRoutes(
	router: Hono<HonoServerContext>,
) {
	router.post(
		"/dashboard/documents/uploads/presign",
		requireSession,
		async (c) => {
			try {
				const body = await readJSONBody(c.req);
				const { projectId } = body as {
					projectId?: unknown;
				};
				if (typeof projectId !== "string" || projectId.trim().length === 0) {
					return c.json({ message: "projectId is required" }, 400);
				}
				const requestedProject = readId(c, "projectId", projectId);
				if (!requestedProject.ok) return requestedProject.response;

				const { contentType, size, fileName } = parsePresignRequestBody(body);
				const dbClient = c.get("dbClient");
				const uploadTarget = await findDashboardProjectUploadTarget(
					dbClient,
					requestedProject.id,
				);

				if (!uploadTarget) {
					return c.json({ message: "Project not found" }, 404);
				}

				if (
					!(await hasDashboardOrganizationAccess(
						c,
						uploadTarget.organizationId,
					))
				) {
					return c.json(
						{ message: "projectId is not available for this session" },
						403,
					);
				}

				return c.json(
					await issuePresignedUpload({
						dbClient,
						target: {
							...uploadTarget,
							apiKeyId: null,
							objectKeySource: "dashboard",
						},
						contentType,
						size,
						fileName,
						documentVisibility: "org",
					}),
				);
			} catch (error) {
				return toDocumentUploadErrorResponse(
					c,
					error,
					"Failed to create presigned upload",
				);
			}
		},
	);

	router.post("/dashboard/documents/uploads/ack", requireSession, async (c) => {
		try {
			const dbClient = c.get("dbClient");
			const body = await readJSONBody(c.req);
			const { objectKey } = parseAckRequestBody(body);
			const uploadForKey = await findIssuedDashboardUpload(dbClient, objectKey);

			if (!uploadForKey) {
				return c.json({ message: "Upload objectKey is not valid" }, 404);
			}

			if (
				!(await hasDashboardOrganizationAccess(c, uploadForKey.organizationId))
			) {
				return c.json(
					{ message: "objectKey is not available for this session" },
					403,
				);
			}

			if (!isDocumentVisibility(uploadForKey.visibility)) {
				return c.json({ message: "Upload has invalid visibility" }, 500);
			}

			return await respondWithAcknowledgement(
				c,
				acknowledgeDashboardUpload({
					...uploadForKey,
					visibility: uploadForKey.visibility,
				}),
				async (acknowledgedUpload) => {
					const document = await findOrganizationDocumentItem(
						dbClient,
						c.get("s3Client"),
						{
							documentId: acknowledgedUpload.documentId,
							organizationId: uploadForKey.organizationId,
						},
					);
					if (!document) {
						return c.json(
							{
								message:
									"Upload was acknowledged but the document could not be loaded",
							},
							500,
						);
					}
					return c.json({ ...acknowledgedUpload, document });
				},
			);
		} catch (error) {
			return toDocumentUploadErrorResponse(
				c,
				error,
				"Failed to acknowledge upload",
			);
		}
	});
}
