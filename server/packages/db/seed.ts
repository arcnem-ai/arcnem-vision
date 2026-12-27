import { createCipheriv, randomBytes } from "node:crypto";
import { extname } from "node:path";
import {
	createEnvVarGetter,
	createWorkflowTemplateSnapshot,
	DEFAULT_SERVICE_API_KEY_PERMISSIONS,
	DEFAULT_WORKFLOW_API_KEY_PERMISSIONS,
	hashAPIKey,
} from "@arcnem-vision/shared";
import { S3Client } from "bun";
import { eq, sql } from "drizzle-orm";
import { type CatalogIds, ensureCatalog } from "./src/catalog";
import { DB_ENV_VAR } from "./src/env/dbEnvVar";
import { getDBEnvVar } from "./src/env/getDBEnvVar";
import {
	agentGraphRunSteps,
	agentGraphRuns,
	agentGraphs,
	apikeys,
	documentDescriptionEmbeddings,
	documentDescriptions,
	documentEmbeddings,
	documentOCRResults,
	documents,
	members,
	organizations,
	projects,
	sessions,
	users,
	webhookDeliveries,
	webhookDeliveryAttempts,
	webhookEndpoints,
} from "./src/schema";
import { assertSeedTargetAllowed } from "./src/seed-target";
import { getDB } from "./src/server";
import {
	buildWorkflowDraft,
	EXAMPLE_WORKFLOWS,
	imageQualityGateQuestions,
	type WorkflowDefinitionKey,
} from "./src/workflow-definitions";
import {
	insertWorkflowGraphFromSnapshot,
	insertWorkflowTemplate,
} from "./src/workflow-graph";

const db = getDB();
type SeedTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const now = new Date();
const plainPipelineApiKey =
	"seed_X9x8U7v6W5u4T3s2R1q0P9o8N7m6L5k4J3i2H1g0F9e8D7c6B5a4Z3y2X1w0";
const plainQualityReviewApiKey =
	"seed_Q7p6N5m4L3k2J1h0G9f8D7s6A5z4X3c2V1b0N9m8K7j6H5g4F3d2S1a0P9o8";
const plainSegmentationApiKey =
	"seed_seg_G4m2L8p1Q7r9S3t5U6v0W2x4Y8z1A3b5C7d9E0f2H4j6K8m0N2p4";
const plainSemanticSegmentationApiKey =
	"seed_sem_H6n3P8q2R5s9T1u4V7w0X3y6Z8a2B4c6D9e1F3g5J7k9M0n2P4";
const plainOCRConditionApiKey =
	"seed_ocr_cond_D9m2P5q8R1s4T7u0V3w6X9y2Z5a8B1c4D7e0F3g6H9j2";
const plainOCRSupervisorApiKey =
	"seed_ocr_sup_G7n4Q1r8S5t2U9v6W3x0Y7z4A1b8C5d2E9f6G3h0J7k4";
const plainServiceApiKey =
	"seed_srv_J5m8Q2r6S9t3U7v1W4x8Y2z6A9b3C7d1E4f8G2h6J9k3L7m1P4";
// Local demo receiver. Run any Standard Webhooks receiver on this URL with the
// secret below to watch deliveries; API_DEBUG allows local http destinations.
// Docker setups point it at host.docker.internal so the API container can reach it.
const seedWebhookReceiverURL =
	process.env.SEED_WEBHOOK_RECEIVER_URL?.trim() ||
	"http://localhost:3999/webhooks/vision";
const seedWebhookSigningSecret =
	"whsec_c2VlZC13ZWJob29rLXNpZ25pbmctc2VjcmV0LTMyYnk=";
const seedDashboardSessionToken =
	"seed_dashboard_session_s4M8xR2vJ7nK1qP5wL9cD3fH6tY0uB4";
const seededDashboardUserEmail =
	process.env.SEED_DASHBOARD_USER_EMAIL?.trim().toLowerCase() ?? "";
const seedDocumentEmbeddingDim = 768;
const workflowAPIKeyPermissionsJSON = JSON.stringify(
	DEFAULT_WORKFLOW_API_KEY_PERMISSIONS,
);
const serviceAPIKeyPermissionsJSON = JSON.stringify(
	DEFAULT_SERVICE_API_KEY_PERMISSIONS,
);

const S3_ENV_VAR = {
	S3_ACCESS_KEY_ID: "S3_ACCESS_KEY_ID",
	S3_SECRET_ACCESS_KEY: "S3_SECRET_ACCESS_KEY",
	S3_BUCKET: "S3_BUCKET",
	S3_ENDPOINT: "S3_ENDPOINT",
	S3_REGION: "S3_REGION",
} as const;

const getS3EnvVar = createEnvVarGetter(S3_ENV_VAR);

// Must match the API's value so the API can decrypt the seeded signing secret.
const WEBHOOK_ENV_VAR = {
	WEBHOOK_SECRET_ENCRYPTION_KEY: "WEBHOOK_SECRET_ENCRYPTION_KEY",
} as const;

const getWebhookEnvVar = createEnvVarGetter(WEBHOOK_ENV_VAR);

type SeedDocumentInput = {
	slug: string;
	fileName: string;
	description: string;
};

type SeedOCRDocumentInput = SeedDocumentInput & {
	ocrText: string;
	savedSummary: string;
	avgConfidence?: number;
};

const seedDocumentInputs = [
	{
		slug: "mountain-vista",
		fileName: "mountain-vista.jpg",
		description:
			"Snowy mountain valley with rugged peaks, bright sky, and a broad view across the ridgeline.",
	},
	{
		slug: "vintage-car",
		fileName: "vintage-car.jpg",
		description:
			"Low-angle photograph of a vintage black car parked on a city street with warm sepia tones.",
	},
	{
		slug: "brown-dogs",
		fileName: "brown-dogs.jpg",
		description:
			"Two reddish-brown dogs sniffing bright green grass with a blue fence softly blurred behind them.",
	},
] as const satisfies ReadonlyArray<SeedDocumentInput>;

const seedQualityReviewDocumentInputs = [
	{
		slug: "soft-focus-cat",
		fileName: "soft-focus-cat.jpg",
		description:
			"Extreme close-up of a cat's nose with shallow depth of field that leaves most of the frame softly out of focus.",
	},
	{
		slug: "sharp-puppy",
		fileName: "sharp-puppy.jpg",
		description:
			"Sharp, well-exposed portrait of a black puppy sitting on weathered wooden planks and looking up at the camera.",
	},
	{
		slug: "washed-out-shoreline",
		fileName: "washed-out-shoreline.jpg",
		description:
			"Hazy shoreline scene with rocks in the foreground, pale sky, and muted contrast across the water.",
	},
] as const satisfies ReadonlyArray<SeedDocumentInput>;

const seedLanguageSegmentationDocumentInputs = [
	{
		slug: "language-balloon-segmentation",
		fileName: "language-balloon.png",
		description:
			"Centered red balloon on a clean background used for the seeded language-prompted segmentation demo.",
	},
] as const satisfies ReadonlyArray<SeedDocumentInput>;

const seedSemanticSegmentationDocumentInputs = [
	{
		slug: "semantic-square-segmentation",
		fileName: "semantic-square.png",
		description:
			"Centered square-on-square composition used for the seeded semantic segmentation demo.",
	},
] as const satisfies ReadonlyArray<SeedDocumentInput>;

const seedConditionOCRDocumentInputs = [
	{
		slug: "ocr-urgent-notice",
		fileName: "ocr-urgent-notice.png",
		description:
			"Printed urgent warehouse notice with a bold red heading and short handling instructions.",
		ocrText: "URGENT\nDock 3 temperature alert\nInspect pallet 7 before 5 PM.",
		savedSummary:
			"Urgent warehouse notice calling out a temperature alert at Dock 3 and directing staff to inspect pallet 7 before 5 PM.",
	},
	{
		slug: "ocr-general-notice",
		fileName: "ocr-general-notice.png",
		description:
			"Routine schedule update posted on a clean blue-and-white operations sheet.",
		ocrText:
			"SCHEDULE UPDATE\nNext pickup window: Tuesday 10:30 AM\nBring badge and packing list.",
		savedSummary:
			"Routine schedule notice announcing the next pickup window on Tuesday at 10:30 AM and reminding staff to bring a badge and packing list.",
	},
] as const satisfies ReadonlyArray<SeedOCRDocumentInput>;

const seedSupervisorOCRDocumentInputs = [
	{
		slug: "ocr-invoice-review",
		fileName: "ocr-invoice-review.png",
		description:
			"Compact invoice layout with vendor, invoice number, total due, and due date.",
		ocrText:
			"INVOICE\nNorthwind Supply\nInvoice #1048\nTotal Due: $482.15\nDue Date: May 12",
		savedSummary:
			"Billing OCR review summarizing a Northwind Supply invoice numbered 1048 with a total due of $482.15 and a due date of May 12.",
		avgConfidence: 94,
	},
	{
		slug: "ocr-operations-review",
		fileName: "ocr-operations-review.png",
		description:
			"Operations memo listing an opening time, inspection task, and named shift lead.",
		ocrText:
			"OPERATIONS MEMO\nOpen lobby at 8:30 AM\nInspect cold storage seals\nShift lead: Maya Chen",
		savedSummary:
			"Operations OCR review highlighting a memo to open the lobby at 8:30 AM, inspect cold storage seals, and coordinate with shift lead Maya Chen.",
		avgConfidence: 89,
	},
] as const satisfies ReadonlyArray<SeedOCRDocumentInput>;

type UploadedSeedDocument = {
	slug: string;
	objectKey: string;
	contentType: string;
	eTag: string;
	sizeBytes: number;
	lastModifiedAt: Date;
	description: string;
};

const getSeedImageContentType = (fileName: string): string => {
	switch (extname(fileName).toLowerCase()) {
		case ".jpg":
		case ".jpeg":
			return "image/jpeg";
		case ".png":
			return "image/png";
		case ".webp":
			return "image/webp";
		default:
			throw new Error(`Unsupported seed image extension: ${fileName}`);
	}
};

// Same v1 format as the API's encryptSigningSecret (AES-256-GCM, iv:tag:ciphertext).
const encryptSeedSigningSecret = (secret: string, keyValue: string) => {
	const key = Buffer.from(keyValue, "base64");
	if (key.byteLength !== 32)
		throw new Error(
			"WEBHOOK_SECRET_ENCRYPTION_KEY must be 32 bytes encoded as base64",
		);
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(secret, "utf8"),
		cipher.final(),
	]);
	return [
		"v1",
		iv.toString("base64"),
		cipher.getAuthTag().toString("base64"),
		ciphertext.toString("base64"),
	].join(":");
};

// Same frozen body the Go finalizer writes for a terminal run.
const seedWebhookBody = (run: {
	id: string;
	workflowId: string;
	projectId: string;
	status: "completed" | "failed";
	finishedAt: Date;
}) =>
	JSON.stringify({
		type: `workflow.${run.status}`,
		timestamp: run.finishedAt.toISOString(),
		data: {
			executionId: run.id,
			workflowId: run.workflowId,
			projectId: run.projectId,
			status: run.status,
			finishedAt: run.finishedAt.toISOString(),
			execution: `/service/workflow-executions/${run.id}`,
		},
	});

const createDeterministicEmbedding = (
	seed: string,
	dim = seedDocumentEmbeddingDim,
): number[] => {
	let state = 2166136261;
	for (const character of seed) {
		state ^= character.charCodeAt(0);
		state = Math.imul(state, 16777619) >>> 0;
	}

	const embedding = new Array<number>(dim);
	for (let index = 0; index < dim; index += 1) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		const normalized = (state / 4294967295) * 2 - 1;
		embedding[index] = Number(normalized.toFixed(6));
	}

	return embedding;
};

const getSeedS3Client = (): { bucket: string; client: S3Client } => {
	const bucket = getS3EnvVar("S3_BUCKET");

	return {
		bucket,
		client: new S3Client({
			accessKeyId: getS3EnvVar("S3_ACCESS_KEY_ID"),
			secretAccessKey: getS3EnvVar("S3_SECRET_ACCESS_KEY"),
			bucket,
			endpoint: getS3EnvVar("S3_ENDPOINT"),
			region: getS3EnvVar("S3_REGION"),
		}),
	};
};

const uploadSeedDocumentsToS3 = async (
	s3Client: S3Client,
	inputs: ReadonlyArray<SeedDocumentInput>,
	pathPrefix: string,
): Promise<UploadedSeedDocument[]> => {
	return Promise.all(
		inputs.map(async (seedDocumentInput) => {
			const imageExtension = extname(seedDocumentInput.fileName).toLowerCase();
			if (imageExtension.length === 0) {
				throw new Error(
					`Seed image is missing an extension: ${seedDocumentInput.fileName}`,
				);
			}

			const sourceFile = Bun.file(
				new URL(`./seed-images/${seedDocumentInput.fileName}`, import.meta.url),
			);
			if (!(await sourceFile.exists())) {
				throw new Error(`Missing seed image: ${seedDocumentInput.fileName}`);
			}

			const sourceContentType =
				sourceFile.type.trim().toLowerCase() ||
				getSeedImageContentType(seedDocumentInput.fileName);
			const sourceImage = Buffer.from(await sourceFile.arrayBuffer());
			if (sourceImage.byteLength === 0) {
				throw new Error(`Seed image is empty: ${seedDocumentInput.fileName}`);
			}

			const objectKey = `${pathPrefix}/${seedDocumentInput.slug}${imageExtension}`;
			await Bun.write(s3Client.file(objectKey), sourceImage);
			const stats = await s3Client.stat(objectKey);

			const lastModifiedAt =
				stats.lastModified instanceof Date &&
				!Number.isNaN(stats.lastModified.getTime())
					? stats.lastModified
					: new Date();
			const eTag =
				typeof stats.etag === "string" && stats.etag.length > 0
					? stats.etag
					: `seed-${seedDocumentInput.slug}`;
			const contentType =
				typeof stats.type === "string" && stats.type.length > 0
					? stats.type.toLowerCase()
					: sourceContentType;

			return {
				slug: seedDocumentInput.slug,
				objectKey,
				contentType,
				eTag,
				sizeBytes:
					Number.isInteger(stats.size) && stats.size > 0
						? stats.size
						: sourceImage.byteLength,
				lastModifiedAt,
				description: seedDocumentInput.description,
			};
		}),
	);
};

// Creates a workflow from its definition, with its fixed ID when it has one.
const insertWorkflow = async (
	tx: SeedTransaction,
	organizationId: string,
	catalog: CatalogIds,
	key: WorkflowDefinitionKey,
) => {
	const snapshot = createWorkflowTemplateSnapshot(
		buildWorkflowDraft(key, catalog),
	);
	const [workflow] = await tx
		.insert(agentGraphs)
		.values({
			id: EXAMPLE_WORKFLOWS.find((example) => example.key === key)?.id,
			name: snapshot.name,
			description: snapshot.description,
			entryNode: snapshot.entryNode,
			stateSchema: snapshot.stateSchema,
			organizationId,
		})
		.returning({ id: agentGraphs.id });
	if (!workflow) throw new Error(`Failed to create workflow ${snapshot.name}`);
	await insertWorkflowGraphFromSnapshot(tx, {
		workflowId: workflow.id,
		snapshot,
	});
	return { id: workflow.id, snapshot };
};

const shareAsTemplate = async (
	tx: SeedTransaction,
	workflow: Awaited<ReturnType<typeof insertWorkflow>>,
	organizationId: string,
	visibility: "organization" | "public",
) => {
	const template = await insertWorkflowTemplate(tx, {
		organizationId,
		visibility,
		snapshot: workflow.snapshot,
	});
	await tx
		.update(agentGraphs)
		.set({
			agentGraphTemplateId: template.id,
			agentGraphTemplateVersionId: template.versionId,
		})
		.where(eq(agentGraphs.id, workflow.id));
	return {
		id: template.id,
		name: workflow.snapshot.name,
		version: 1,
		sourceWorkflowId: workflow.id,
	};
};

const seed = async () => {
	// Before the first write: the storage uploads come before the database.
	assertSeedTargetAllowed(getDBEnvVar(DB_ENV_VAR.DATABASE_URL));

	const hashedPipelineApiKey = await hashAPIKey(plainPipelineApiKey);
	const hashedQualityReviewApiKey = await hashAPIKey(plainQualityReviewApiKey);
	const hashedSegmentationApiKey = await hashAPIKey(plainSegmentationApiKey);
	const hashedSemanticSegmentationApiKey = await hashAPIKey(
		plainSemanticSegmentationApiKey,
	);
	const hashedOCRConditionApiKey = await hashAPIKey(plainOCRConditionApiKey);
	const hashedOCRSupervisorApiKey = await hashAPIKey(plainOCRSupervisorApiKey);
	const hashedServiceApiKey = await hashAPIKey(plainServiceApiKey);
	const { bucket, client: s3Client } = getSeedS3Client();
	const seedWebhookSigningSecretCiphertext = encryptSeedSigningSecret(
		seedWebhookSigningSecret,
		getWebhookEnvVar("WEBHOOK_SECRET_ENCRYPTION_KEY"),
	);
	const uploadedSeedDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedDocumentInputs,
		"seed/documents",
	);
	const uploadedQualityReviewDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedQualityReviewDocumentInputs,
		"seed/quality-review",
	);
	const uploadedLanguageSegmentationDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedLanguageSegmentationDocumentInputs,
		"seed/language-segmentations",
	);
	const uploadedSemanticSegmentationDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedSemanticSegmentationDocumentInputs,
		"seed/semantic-segmentations",
	);
	const uploadedConditionOCRDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedConditionOCRDocumentInputs,
		"seed/ocr-condition",
	);
	const uploadedSupervisorOCRDocuments = await uploadSeedDocumentsToS3(
		s3Client,
		seedSupervisorOCRDocumentInputs,
		"seed/ocr-supervisor",
	);

	const result = await db.transaction(async (tx) => {
		await tx.execute(sql`
			TRUNCATE TABLE
				"webhook_delivery_attempts",
				"webhook_deliveries",
				"webhook_endpoints",
				"agent_graph_run_steps",
				"agent_graph_runs",
				"agent_graph_template_versions",
				"agent_graph_templates",
				"agent_graph_edges",
				"agent_graph_node_tools",
				"agent_graph_nodes",
				"agent_graphs",
				"tools",
				"document_segmentations",
				"document_description_embeddings",
				"document_descriptions",
				"document_ocr_results",
				"document_embeddings",
				"documents",
				"presigned_uploads",
				"models",
				"apikeys",
				"invitations",
				"members",
				"projects",
				"accounts",
				"sessions",
				"verifications",
				"organizations",
				"users"
			RESTART IDENTITY CASCADE
		`);

		// ── Auth / Org / Project ──

		const [user] = await tx
			.insert(users)
			.values({
				name: "Seed User",
				email: "seed.user@arcnem.local",
				emailVerified: true,
				role: "admin",
			})
			.returning({
				id: users.id,
				email: users.email,
			});
		if (!user) throw new Error("Failed to create seed user");

		const [organization] = await tx
			.insert(organizations)
			.values({
				name: "Seed Organization",
				slug: "seed-organization",
				createdAt: now,
			})
			.returning({
				id: organizations.id,
				name: organizations.name,
				slug: organizations.slug,
			});
		if (!organization) throw new Error("Failed to create seed organization");

		const [secondaryOrganization] = await tx
			.insert(organizations)
			.values({
				name: "Seed Ventures",
				slug: "seed-ventures",
				createdAt: now,
			})
			.returning({
				id: organizations.id,
				name: organizations.name,
				slug: organizations.slug,
			});
		if (!secondaryOrganization) {
			throw new Error("Failed to create secondary seed organization");
		}

		await tx.insert(members).values([
			{
				organizationId: organization.id,
				userId: user.id,
				role: "owner",
				createdAt: now,
			},
			{
				organizationId: secondaryOrganization.id,
				userId: user.id,
				role: "owner",
				createdAt: now,
			},
		]);

		let seededLoginUser: {
			id: string;
			email: string;
		} | null = null;
		if (seededDashboardUserEmail && seededDashboardUserEmail !== user.email) {
			const [insertedSeededLoginUser] = await tx
				.insert(users)
				.values({
					name: "Seeded Dashboard User",
					email: seededDashboardUserEmail,
					emailVerified: true,
				})
				.returning({
					id: users.id,
					email: users.email,
				});
			if (!insertedSeededLoginUser) {
				throw new Error("Failed to create seeded dashboard login user");
			}

			await tx.insert(members).values([
				{
					organizationId: organization.id,
					userId: insertedSeededLoginUser.id,
					role: "owner",
					createdAt: now,
				},
				{
					organizationId: secondaryOrganization.id,
					userId: insertedSeededLoginUser.id,
					role: "owner",
					createdAt: now,
				},
			]);

			seededLoginUser = insertedSeededLoginUser;
		}

		const sessionExpiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 30);

		const [dashboardSession] = await tx
			.insert(sessions)
			.values({
				token: seedDashboardSessionToken,
				userId: user.id,
				expiresAt: sessionExpiresAt,
				ipAddress: "127.0.0.1",
				userAgent: "seed-dashboard-session",
				activeOrganizationId: organization.id,
				createdAt: now,
				updatedAt: now,
			})
			.returning({
				id: sessions.id,
				token: sessions.token,
				expiresAt: sessions.expiresAt,
			});
		if (!dashboardSession)
			throw new Error("Failed to create seed dashboard session");

		const [project] = await tx
			.insert(projects)
			.values({
				name: "Seed Project",
				slug: "seed-project",
				organizationId: organization.id,
			})
			.returning({
				id: projects.id,
				name: projects.name,
				organizationId: projects.organizationId,
				slug: projects.slug,
			});
		if (!project) throw new Error("Failed to create seed project");

		const [secondaryProject] = await tx
			.insert(projects)
			.values({
				name: "Seed Ventures Project",
				slug: "seed-ventures-project",
				organizationId: secondaryOrganization.id,
			})
			.returning({
				id: projects.id,
				name: projects.name,
				organizationId: projects.organizationId,
				slug: projects.slug,
			});
		if (!secondaryProject) {
			throw new Error("Failed to create secondary seed project");
		}

		// ── Models and tools (shared catalog) ──

		const catalog = await ensureCatalog(tx);
		const clipModel = { id: catalog.models.clip };
		const gpt41MiniModel = { id: catalog.models.gpt41Mini };
		const gpt56LunaModel = { id: catalog.models.gpt56Luna };
		const gpt6LunaDecisionsModel = {
			id: catalog.models.gpt6LunaDecisions,
		};
		const jev116DecisionsModel = { id: catalog.models.jev116Decisions };
		const semanticSegmentationModel = {
			id: catalog.models.semanticSegmentation,
		};
		const langSegmentationModel = { id: catalog.models.langSegmentation };
		const deepseekOCRModel = { id: catalog.models.deepseekOCR };
		const dotsOCRModel = { id: catalog.models.dotsOCR };

		const [serviceApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed Service API Key",
				start: plainServiceApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedServiceApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "service",
				agentGraphId: null,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10_000,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: serviceAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					role: "service",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!serviceApiKey) {
			throw new Error("Failed to create seed service API key");
		}

		// ── Agent Graph (workflow 1: describe → save → embed → find similar) ──

		const pipelineGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"documentProcessingPipeline",
		);

		// ── Workflow API Key (workflow 1) ──

		const [pipelineApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed Pipeline Workflow Key",
				start: plainPipelineApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedPipelineApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: pipelineGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({ source: "seed.ts" }),
			})
			.returning({
				id: apikeys.id,
			});
		if (!pipelineApiKey)
			throw new Error("Failed to create seed pipeline API key");

		// ── Seed documents, descriptions, and embeddings ──

		const insertedDocuments = await tx
			.insert(documents)
			.values(
				uploadedSeedDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: pipelineApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});

		if (insertedDocuments.length !== uploadedSeedDocuments.length) {
			throw new Error("Failed to insert all seed documents");
		}

		const documentIdByObjectKey = new Map(
			insertedDocuments.map((document) => [document.objectKey, document.id]),
		);

		const seedDocumentsWithIds = uploadedSeedDocuments.map((seedDocument) => {
			const documentId = documentIdByObjectKey.get(seedDocument.objectKey);
			if (!documentId) {
				throw new Error(
					`Failed to resolve document id for ${seedDocument.objectKey}`,
				);
			}

			return {
				...seedDocument,
				documentId,
			};
		});

		const insertedDescriptions = await tx
			.insert(documentDescriptions)
			.values(
				seedDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: gpt41MiniModel.id,
					text: seedDocument.description,
				})),
			)
			.returning({
				id: documentDescriptions.id,
				documentId: documentDescriptions.documentId,
				text: documentDescriptions.text,
			});

		if (insertedDescriptions.length !== seedDocumentsWithIds.length) {
			throw new Error("Failed to insert all seed document descriptions");
		}

		await tx.insert(documentEmbeddings).values(
			seedDocumentsWithIds.map((seedDocument) => ({
				documentId: seedDocument.documentId,
				modelId: clipModel.id,
				embeddingDim: seedDocumentEmbeddingDim,
				embedding: createDeterministicEmbedding(
					`document:${seedDocument.objectKey}`,
				),
			})),
		);

		await tx.insert(documentDescriptionEmbeddings).values(
			insertedDescriptions.map((description) => ({
				documentDescriptionId: description.id,
				modelId: clipModel.id,
				embeddingDim: seedDocumentEmbeddingDim,
				embedding: createDeterministicEmbedding(
					`description:${description.documentId}:${description.text}`,
				),
			})),
		);

		// ── Agent Graph (workflow 2: supervisor routes to good vs bad image-quality workers) ──

		const qualityReviewGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"imageQualityReview",
		);

		// No edges needed for supervisor graphs — BuildGraph auto-wires:
		// - supervisor -> members (conditional edge from routing decision)
		// - members -> supervisor (static edges back)
		// - supervisor -> END (conditional edge when FINISH)

		// ── Workflow API key (workflow 2 graph) ──

		const [qualityReviewApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed Quality Review Workflow Key",
				start: plainQualityReviewApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedQualityReviewApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: qualityReviewGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					workflow: "quality-review",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!qualityReviewApiKey)
			throw new Error("Failed to create seed quality review API key");

		// ── Seed documents for quality review workflow key ──

		const insertedQRDocuments = await tx
			.insert(documents)
			.values(
				uploadedQualityReviewDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: qualityReviewApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});

		if (insertedQRDocuments.length !== uploadedQualityReviewDocuments.length) {
			throw new Error("Failed to insert all quality review seed documents");
		}

		const qrDocumentIdByObjectKey = new Map(
			insertedQRDocuments.map((document) => [document.objectKey, document.id]),
		);

		const qrSeedDocumentsWithIds = uploadedQualityReviewDocuments.map(
			(seedDocument) => {
				const documentId = qrDocumentIdByObjectKey.get(seedDocument.objectKey);
				if (!documentId) {
					throw new Error(
						`Failed to resolve document id for ${seedDocument.objectKey}`,
					);
				}

				return {
					...seedDocument,
					documentId,
				};
			},
		);

		const insertedQRDescriptions = await tx
			.insert(documentDescriptions)
			.values(
				qrSeedDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: gpt41MiniModel.id,
					text: seedDocument.description,
				})),
			)
			.returning({
				id: documentDescriptions.id,
				documentId: documentDescriptions.documentId,
				text: documentDescriptions.text,
			});

		if (insertedQRDescriptions.length !== qrSeedDocumentsWithIds.length) {
			throw new Error(
				"Failed to insert all quality review seed document descriptions",
			);
		}

		await tx.insert(documentEmbeddings).values(
			qrSeedDocumentsWithIds.map((seedDocument) => ({
				documentId: seedDocument.documentId,
				modelId: clipModel.id,
				embeddingDim: seedDocumentEmbeddingDim,
				embedding: createDeterministicEmbedding(
					`document:${seedDocument.objectKey}`,
				),
			})),
		);

		await tx.insert(documentDescriptionEmbeddings).values(
			insertedQRDescriptions.map((description) => ({
				documentDescriptionId: description.id,
				modelId: clipModel.id,
				embeddingDim: seedDocumentEmbeddingDim,
				embedding: createDeterministicEmbedding(
					`description:${description.documentId}:${description.text}`,
				),
			})),
		);

		// ── Example Agent Graph Runs (quality review supervisor workflow) ──

		const runBaseTime = new Date(now.getTime() - 1000 * 60 * 10); // 10 min ago

		// Run 1: sharp-puppy → routed to GOOD worker (completed)
		const goodRunStarted = new Date(runBaseTime.getTime());
		const goodRunFinished = new Date(runBaseTime.getTime() + 1000 * 12); // 12s

		const sharpPuppyDoc = qrSeedDocumentsWithIds.find(
			(d) => d.slug === "sharp-puppy",
		);
		if (!sharpPuppyDoc)
			throw new Error("Failed to find sharp-puppy seed document");

		const [goodRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: qualityReviewGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${sharpPuppyDoc.objectKey}`,
					document_id: sharpPuppyDoc.documentId,
				},
				finalState: {
					temp_url: `https://s3.example.com/${sharpPuppyDoc.objectKey}`,
					document_id: sharpPuppyDoc.documentId,
					quality_review:
						"The puppy portrait is sharp and evenly exposed with crisp fur detail around the face and clear catchlights in the eyes. Subject separation is strong, framing is intentional, and the wooden background adds texture without distracting from the subject. Minor vignette styling is present but does not reduce readability of the main subject. Verdict: GOOD",
					routed_to: "image_quality_good_worker",
				},
				startedAt: goodRunStarted,
				finishedAt: goodRunFinished,
			})
			.returning({ id: agentGraphRuns.id });
		if (!goodRun) throw new Error("Failed to create good quality run");

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: goodRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 1,
				stateDelta: {
					routing_decision: "image_quality_good_worker",
					reasoning:
						"Image is sharp, well-exposed, and clearly framed. Routing to good-quality specialist.",
				},
				startedAt: new Date(goodRunStarted.getTime()),
				finishedAt: new Date(goodRunStarted.getTime() + 1000 * 3),
			},
			{
				runId: goodRun.id,
				nodeKey: "image_quality_good_worker",
				stepOrder: 2,
				stateDelta: {
					quality_review:
						"The puppy portrait is sharp and evenly exposed with crisp fur detail around the face and clear catchlights in the eyes. Subject separation is strong, framing is intentional, and the wooden background adds texture without distracting from the subject. Minor vignette styling is present but does not reduce readability of the main subject. Verdict: GOOD",
				},
				startedAt: new Date(goodRunStarted.getTime() + 1000 * 3),
				finishedAt: new Date(goodRunStarted.getTime() + 1000 * 9),
			},
			{
				runId: goodRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 3,
				stateDelta: {
					decision: "FINISH",
					routed_to: "image_quality_good_worker",
				},
				startedAt: new Date(goodRunStarted.getTime() + 1000 * 9),
				finishedAt: new Date(goodRunStarted.getTime() + 1000 * 12),
			},
		]);

		// Run 2: soft-focus-cat → routed to BAD worker (completed)
		const badRunStarted = new Date(runBaseTime.getTime() + 1000 * 30);
		const badRunFinished = new Date(badRunStarted.getTime() + 1000 * 14);

		const softFocusCatDoc = qrSeedDocumentsWithIds.find(
			(d) => d.slug === "soft-focus-cat",
		);
		if (!softFocusCatDoc)
			throw new Error("Failed to find soft-focus-cat seed document");

		const [badRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: qualityReviewGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${softFocusCatDoc.objectKey}`,
					document_id: softFocusCatDoc.documentId,
				},
				finalState: {
					temp_url: `https://s3.example.com/${softFocusCatDoc.objectKey}`,
					document_id: softFocusCatDoc.documentId,
					quality_review:
						"The cat close-up uses such a shallow depth of field that only the nose is sharply rendered while the rest of the frame falls off into blur. That makes the subject poorly documented for review or downstream extraction tasks. Remediation: step back slightly, increase depth of field, and ensure the full face stays in focus before capture. Verdict: BAD",
					routed_to: "image_quality_bad_worker",
				},
				startedAt: badRunStarted,
				finishedAt: badRunFinished,
			})
			.returning({ id: agentGraphRuns.id });
		if (!badRun) throw new Error("Failed to create bad quality run");

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: badRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 1,
				stateDelta: {
					routing_decision: "image_quality_bad_worker",
					reasoning:
						"Image has severe focus falloff and poor overall subject coverage. Routing to bad-quality specialist.",
				},
				startedAt: new Date(badRunStarted.getTime()),
				finishedAt: new Date(badRunStarted.getTime() + 1000 * 3),
			},
			{
				runId: badRun.id,
				nodeKey: "image_quality_bad_worker",
				stepOrder: 2,
				stateDelta: {
					quality_review:
						"The cat close-up uses such a shallow depth of field that only the nose is sharply rendered while the rest of the frame falls off into blur. That makes the subject poorly documented for review or downstream extraction tasks. Remediation: step back slightly, increase depth of field, and ensure the full face stays in focus before capture. Verdict: BAD",
				},
				startedAt: new Date(badRunStarted.getTime() + 1000 * 3),
				finishedAt: new Date(badRunStarted.getTime() + 1000 * 11),
			},
			{
				runId: badRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 3,
				stateDelta: {
					decision: "FINISH",
					routed_to: "image_quality_bad_worker",
				},
				startedAt: new Date(badRunStarted.getTime() + 1000 * 11),
				finishedAt: new Date(badRunStarted.getTime() + 1000 * 14),
			},
		]);

		// Run 3: washed-out-shoreline → routed to BAD worker (completed)
		const washedOutRunStarted = new Date(runBaseTime.getTime() + 1000 * 60);
		const washedOutRunFinished = new Date(
			washedOutRunStarted.getTime() + 1000 * 15,
		);

		const washedOutShorelineDoc = qrSeedDocumentsWithIds.find(
			(d) => d.slug === "washed-out-shoreline",
		);
		if (!washedOutShorelineDoc)
			throw new Error("Failed to find washed-out-shoreline seed document");

		const [washedOutRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: qualityReviewGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${washedOutShorelineDoc.objectKey}`,
					document_id: washedOutShorelineDoc.documentId,
				},
				finalState: {
					temp_url: `https://s3.example.com/${washedOutShorelineDoc.objectKey}`,
					document_id: washedOutShorelineDoc.documentId,
					quality_review:
						"The shoreline image is washed out by haze and flat lighting, leaving weak separation between the rocks, water, and sky. Fine detail is muted and the overall scene lacks the contrast needed for reliable visual inspection. Remediation: retake in clearer light, reduce overexposure, and increase local contrast so subject boundaries remain distinct. Verdict: BAD",
					routed_to: "image_quality_bad_worker",
				},
				startedAt: washedOutRunStarted,
				finishedAt: washedOutRunFinished,
			})
			.returning({ id: agentGraphRuns.id });
		if (!washedOutRun)
			throw new Error("Failed to create washed-out shoreline run");

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: washedOutRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 1,
				stateDelta: {
					routing_decision: "image_quality_bad_worker",
					reasoning:
						"Image has low contrast, muted detail, and weak subject separation. Routing to bad-quality specialist.",
				},
				startedAt: new Date(washedOutRunStarted.getTime()),
				finishedAt: new Date(washedOutRunStarted.getTime() + 1000 * 4),
			},
			{
				runId: washedOutRun.id,
				nodeKey: "image_quality_bad_worker",
				stepOrder: 2,
				stateDelta: {
					quality_review:
						"The shoreline image is washed out by haze and flat lighting, leaving weak separation between the rocks, water, and sky. Fine detail is muted and the overall scene lacks the contrast needed for reliable visual inspection. Remediation: retake in clearer light, reduce overexposure, and increase local contrast so subject boundaries remain distinct. Verdict: BAD",
				},
				startedAt: new Date(washedOutRunStarted.getTime() + 1000 * 4),
				finishedAt: new Date(washedOutRunStarted.getTime() + 1000 * 12),
			},
			{
				runId: washedOutRun.id,
				nodeKey: "quality_review_supervisor",
				stepOrder: 3,
				stateDelta: {
					decision: "FINISH",
					routed_to: "image_quality_bad_worker",
				},
				startedAt: new Date(washedOutRunStarted.getTime() + 1000 * 12),
				finishedAt: new Date(washedOutRunStarted.getTime() + 1000 * 15),
			},
		]);

		// ── Agent Graph (workflow 3: language-prompted segmentation) ──

		const segmentationGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"documentSegmentation",
		);

		const [segmentationApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed Segmentation Workflow Key",
				start: plainSegmentationApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedSegmentationApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: segmentationGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					workflow: "segmentation-showcase",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!segmentationApiKey) {
			throw new Error("Failed to create segmentation API key");
		}

		const insertedSegmentationDocuments = await tx
			.insert(documents)
			.values(
				uploadedLanguageSegmentationDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: segmentationApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});
		if (
			insertedSegmentationDocuments.length !==
			uploadedLanguageSegmentationDocuments.length
		) {
			throw new Error("Failed to insert segmentation seed documents");
		}

		const segmentationDocumentIdByObjectKey = new Map(
			insertedSegmentationDocuments.map((document) => [
				document.objectKey,
				document.id,
			]),
		);

		const segmentationSeedDocumentsWithIds =
			uploadedLanguageSegmentationDocuments.map((seedDocument) => {
				const documentId = segmentationDocumentIdByObjectKey.get(
					seedDocument.objectKey,
				);
				if (!documentId) {
					throw new Error(
						`Failed to resolve segmentation document id for ${seedDocument.objectKey}`,
					);
				}

				return {
					...seedDocument,
					documentId,
				};
			});

		// ── Agent Graph (workflow 4: semantic segmentation) ──

		const semanticSegmentationGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"semanticDocumentSegmentation",
		);

		const [semanticSegmentationApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed Semantic Segmentation Workflow Key",
				start: plainSemanticSegmentationApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedSemanticSegmentationApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: semanticSegmentationGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					workflow: "semantic-segmentation-showcase",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!semanticSegmentationApiKey) {
			throw new Error("Failed to create semantic segmentation API key");
		}

		const insertedSemanticSegmentationDocuments = await tx
			.insert(documents)
			.values(
				uploadedSemanticSegmentationDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: semanticSegmentationApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});
		if (
			insertedSemanticSegmentationDocuments.length !==
			uploadedSemanticSegmentationDocuments.length
		) {
			throw new Error("Failed to insert semantic segmentation seed documents");
		}

		const semanticSegmentationDocumentIdByObjectKey = new Map(
			insertedSemanticSegmentationDocuments.map((document) => [
				document.objectKey,
				document.id,
			]),
		);

		const semanticSegmentationSeedDocumentsWithIds =
			uploadedSemanticSegmentationDocuments.map((seedDocument) => {
				const documentId = semanticSegmentationDocumentIdByObjectKey.get(
					seedDocument.objectKey,
				);
				if (!documentId) {
					throw new Error(
						`Failed to resolve semantic segmentation document id for ${seedDocument.objectKey}`,
					);
				}

				return {
					...seedDocument,
					documentId,
				};
			});

		// ── Agent Graph (workflow 5: deterministic OCR keyword routing) ──

		const ocrConditionGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"ocrKeywordRouter",
		);

		const [ocrConditionApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed OCR Condition Workflow Key",
				start: plainOCRConditionApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedOCRConditionApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: ocrConditionGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					workflow: "ocr-condition",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!ocrConditionApiKey) {
			throw new Error("Failed to create OCR condition API key");
		}

		const insertedConditionOCRDocuments = await tx
			.insert(documents)
			.values(
				uploadedConditionOCRDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: ocrConditionApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});
		if (
			insertedConditionOCRDocuments.length !==
			uploadedConditionOCRDocuments.length
		) {
			throw new Error("Failed to insert OCR condition documents");
		}

		const conditionOCRDocumentIdByObjectKey = new Map(
			insertedConditionOCRDocuments.map((document) => [
				document.objectKey,
				document.id,
			]),
		);

		const conditionOCRDocumentsWithIds = uploadedConditionOCRDocuments.map(
			(seedDocument) => {
				const documentId = conditionOCRDocumentIdByObjectKey.get(
					seedDocument.objectKey,
				);
				if (!documentId) {
					throw new Error(
						`Failed to resolve OCR condition document id for ${seedDocument.objectKey}`,
					);
				}

				const seedInput = seedConditionOCRDocumentInputs.find(
					(input) => input.slug === seedDocument.slug,
				);
				if (!seedInput) {
					throw new Error(
						`Missing OCR condition seed input for ${seedDocument.slug}`,
					);
				}

				return {
					...seedDocument,
					documentId,
					ocrText: seedInput.ocrText,
					savedSummary: seedInput.savedSummary,
				};
			},
		);

		const insertedConditionDescriptions = await tx
			.insert(documentDescriptions)
			.values(
				conditionOCRDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: gpt41MiniModel.id,
					text: seedDocument.savedSummary,
				})),
			)
			.returning({
				id: documentDescriptions.id,
				documentId: documentDescriptions.documentId,
			});
		if (
			insertedConditionDescriptions.length !==
			conditionOCRDocumentsWithIds.length
		) {
			throw new Error("Failed to insert OCR condition descriptions");
		}

		const insertedConditionOCRResults = await tx
			.insert(documentOCRResults)
			.values(
				conditionOCRDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: deepseekOCRModel.id,
					input: {
						task_type: "Convert to Markdown",
					},
					text: seedDocument.ocrText,
					result: {
						markdown: seedDocument.ocrText,
					},
				})),
			)
			.returning({
				id: documentOCRResults.id,
				documentId: documentOCRResults.documentId,
			});

		const conditionOCRResultIdByDocumentId = new Map(
			insertedConditionOCRResults.map((row) => [row.documentId, row.id]),
		);
		const conditionDescriptionIdByDocumentId = new Map(
			insertedConditionDescriptions.map((row) => [row.documentId, row.id]),
		);

		// ── Agent Graph (workflow 6: OCR supervisor review) ──

		const ocrSupervisorGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"ocrReviewSupervisor",
		);

		const [ocrSupervisorApiKey] = await tx
			.insert(apikeys)
			.values({
				name: "Seed OCR Supervisor Workflow Key",
				start: plainOCRSupervisorApiKey.slice(0, 6),
				prefix: "seed",
				key: hashedOCRSupervisorApiKey,
				userId: user.id,
				organizationId: organization.id,
				projectId: project.id,
				kind: "workflow",
				agentGraphId: ocrSupervisorGraph.id,
				enabled: true,
				rateLimitEnabled: true,
				rateLimitTimeWindow: 86_400_000,
				rateLimitMax: 10,
				requestCount: 0,
				createdAt: now,
				updatedAt: now,
				permissions: workflowAPIKeyPermissionsJSON,
				metadata: JSON.stringify({
					source: "seed.ts",
					workflow: "ocr-supervisor",
				}),
			})
			.returning({
				id: apikeys.id,
			});
		if (!ocrSupervisorApiKey) {
			throw new Error("Failed to create OCR supervisor API key");
		}

		const insertedSupervisorOCRDocuments = await tx
			.insert(documents)
			.values(
				uploadedSupervisorOCRDocuments.map((seedDocument) => ({
					bucket,
					objectKey: seedDocument.objectKey,
					contentType: seedDocument.contentType,
					eTag: seedDocument.eTag,
					sizeBytes: seedDocument.sizeBytes,
					lastModifiedAt: seedDocument.lastModifiedAt,
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
					apiKeyId: ocrSupervisorApiKey.id,
				})),
			)
			.returning({
				id: documents.id,
				objectKey: documents.objectKey,
			});
		if (
			insertedSupervisorOCRDocuments.length !==
			uploadedSupervisorOCRDocuments.length
		) {
			throw new Error("Failed to insert OCR supervisor documents");
		}

		const supervisorOCRDocumentIdByObjectKey = new Map(
			insertedSupervisorOCRDocuments.map((document) => [
				document.objectKey,
				document.id,
			]),
		);

		const supervisorOCRDocumentsWithIds = uploadedSupervisorOCRDocuments.map(
			(seedDocument) => {
				const documentId = supervisorOCRDocumentIdByObjectKey.get(
					seedDocument.objectKey,
				);
				if (!documentId) {
					throw new Error(
						`Failed to resolve OCR supervisor document id for ${seedDocument.objectKey}`,
					);
				}

				const seedInput = seedSupervisorOCRDocumentInputs.find(
					(input) => input.slug === seedDocument.slug,
				);
				if (!seedInput) {
					throw new Error(
						`Missing OCR supervisor seed input for ${seedDocument.slug}`,
					);
				}

				return {
					...seedDocument,
					documentId,
					ocrText: seedInput.ocrText,
					savedSummary: seedInput.savedSummary,
					avgConfidence: seedInput.avgConfidence ?? null,
				};
			},
		);

		const insertedSupervisorDescriptions = await tx
			.insert(documentDescriptions)
			.values(
				supervisorOCRDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: gpt56LunaModel.id,
					text: seedDocument.savedSummary,
				})),
			)
			.returning({
				id: documentDescriptions.id,
				documentId: documentDescriptions.documentId,
			});
		if (
			insertedSupervisorDescriptions.length !==
			supervisorOCRDocumentsWithIds.length
		) {
			throw new Error("Failed to insert OCR supervisor descriptions");
		}

		const insertedSupervisorOCRResults = await tx
			.insert(documentOCRResults)
			.values(
				supervisorOCRDocumentsWithIds.map((seedDocument) => ({
					documentId: seedDocument.documentId,
					modelId: dotsOCRModel.id,
					input: {
						return_confidence: true,
						confidence_threshold: 0.7,
					},
					text: seedDocument.ocrText,
					avgConfidence: seedDocument.avgConfidence,
					result: {
						text: seedDocument.ocrText,
						avg_confidence: seedDocument.avgConfidence,
						low_confidence_count: 0,
						word_confidences: [],
					},
				})),
			)
			.returning({
				id: documentOCRResults.id,
				documentId: documentOCRResults.documentId,
			});

		const supervisorOCRResultIdByDocumentId = new Map(
			insertedSupervisorOCRResults.map((row) => [row.documentId, row.id]),
		);
		const supervisorDescriptionIdByDocumentId = new Map(
			insertedSupervisorDescriptions.map((row) => [row.documentId, row.id]),
		);

		const ocrRunBaseTime = new Date(runBaseTime.getTime() + 1000 * 120);

		const urgentConditionDoc = conditionOCRDocumentsWithIds.find(
			(document) => document.slug === "ocr-urgent-notice",
		);
		const generalConditionDoc = conditionOCRDocumentsWithIds.find(
			(document) => document.slug === "ocr-general-notice",
		);
		const invoiceOCRDoc = supervisorOCRDocumentsWithIds.find(
			(document) => document.slug === "ocr-invoice-review",
		);
		const operationsOCRDoc = supervisorOCRDocumentsWithIds.find(
			(document) => document.slug === "ocr-operations-review",
		);
		if (
			!urgentConditionDoc ||
			!generalConditionDoc ||
			!invoiceOCRDoc ||
			!operationsOCRDoc
		) {
			throw new Error("Failed to resolve OCR seed documents");
		}

		const [urgentConditionRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: ocrConditionGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${urgentConditionDoc.objectKey}`,
					document_id: urgentConditionDoc.documentId,
				},
				finalState: {
					document_id: urgentConditionDoc.documentId,
					ocr_result_id:
						conditionOCRResultIdByDocumentId.get(
							urgentConditionDoc.documentId,
						) ?? null,
					ocr_text: urgentConditionDoc.ocrText,
					contains_urgent: true,
					notice_summary: urgentConditionDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime()),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 9),
			})
			.returning({ id: agentGraphRuns.id });
		if (!urgentConditionRun) {
			throw new Error("Failed to create urgent OCR condition run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: urgentConditionRun.id,
				nodeKey: "extract_ocr",
				stepOrder: 1,
				stateDelta: {
					ocr_result_id:
						conditionOCRResultIdByDocumentId.get(
							urgentConditionDoc.documentId,
						) ?? null,
					ocr_text: urgentConditionDoc.ocrText,
				},
				startedAt: new Date(ocrRunBaseTime.getTime()),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 2),
			},
			{
				runId: urgentConditionRun.id,
				nodeKey: "route_keyword",
				stepOrder: 2,
				stateDelta: {
					contains_urgent: true,
					branch: "urgent_notice_specialist",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 2),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 3),
			},
			{
				runId: urgentConditionRun.id,
				nodeKey: "urgent_notice_specialist",
				stepOrder: 3,
				stateDelta: {
					notice_summary: urgentConditionDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 3),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 6),
			},
			{
				runId: urgentConditionRun.id,
				nodeKey: "save_notice_summary",
				stepOrder: 4,
				stateDelta: {
					document_description_id:
						conditionDescriptionIdByDocumentId.get(
							urgentConditionDoc.documentId,
						) ?? null,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 6),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 9),
			},
		]);

		const [generalConditionRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: ocrConditionGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${generalConditionDoc.objectKey}`,
					document_id: generalConditionDoc.documentId,
				},
				finalState: {
					document_id: generalConditionDoc.documentId,
					ocr_result_id:
						conditionOCRResultIdByDocumentId.get(
							generalConditionDoc.documentId,
						) ?? null,
					ocr_text: generalConditionDoc.ocrText,
					contains_urgent: false,
					notice_summary: generalConditionDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 15),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 24),
			})
			.returning({ id: agentGraphRuns.id });
		if (!generalConditionRun) {
			throw new Error("Failed to create general OCR condition run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: generalConditionRun.id,
				nodeKey: "extract_ocr",
				stepOrder: 1,
				stateDelta: {
					ocr_result_id:
						conditionOCRResultIdByDocumentId.get(
							generalConditionDoc.documentId,
						) ?? null,
					ocr_text: generalConditionDoc.ocrText,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 15),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 17),
			},
			{
				runId: generalConditionRun.id,
				nodeKey: "route_keyword",
				stepOrder: 2,
				stateDelta: {
					contains_urgent: false,
					branch: "general_notice_specialist",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 17),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 18),
			},
			{
				runId: generalConditionRun.id,
				nodeKey: "general_notice_specialist",
				stepOrder: 3,
				stateDelta: {
					notice_summary: generalConditionDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 18),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 21),
			},
			{
				runId: generalConditionRun.id,
				nodeKey: "save_notice_summary",
				stepOrder: 4,
				stateDelta: {
					document_description_id:
						conditionDescriptionIdByDocumentId.get(
							generalConditionDoc.documentId,
						) ?? null,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 21),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 24),
			},
		]);

		const [invoiceSupervisorRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: ocrSupervisorGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${invoiceOCRDoc.objectKey}`,
					document_id: invoiceOCRDoc.documentId,
				},
				finalState: {
					document_id: invoiceOCRDoc.documentId,
					ocr_result_id:
						supervisorOCRResultIdByDocumentId.get(invoiceOCRDoc.documentId) ??
						null,
					ocr_text: invoiceOCRDoc.ocrText,
					ocr_avg_confidence: invoiceOCRDoc.avgConfidence,
					ocr_review_summary: invoiceOCRDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 30),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 44),
			})
			.returning({ id: agentGraphRuns.id });
		if (!invoiceSupervisorRun) {
			throw new Error("Failed to create invoice OCR supervisor run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: invoiceSupervisorRun.id,
				nodeKey: "extract_ocr_confident",
				stepOrder: 1,
				stateDelta: {
					ocr_result_id:
						supervisorOCRResultIdByDocumentId.get(invoiceOCRDoc.documentId) ??
						null,
					ocr_text: invoiceOCRDoc.ocrText,
					ocr_avg_confidence: invoiceOCRDoc.avgConfidence,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 30),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 33),
			},
			{
				runId: invoiceSupervisorRun.id,
				nodeKey: "ocr_review_supervisor",
				stepOrder: 2,
				stateDelta: {
					routing_decision: "billing_ocr_specialist",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 33),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 35),
			},
			{
				runId: invoiceSupervisorRun.id,
				nodeKey: "billing_ocr_specialist",
				stepOrder: 3,
				stateDelta: {
					ocr_review_summary: invoiceOCRDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 35),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 39),
			},
			{
				runId: invoiceSupervisorRun.id,
				nodeKey: "ocr_review_supervisor",
				stepOrder: 4,
				stateDelta: {
					decision: "FINISH",
					finish_target: "save_review_summary",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 39),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 41),
			},
			{
				runId: invoiceSupervisorRun.id,
				nodeKey: "save_review_summary",
				stepOrder: 5,
				stateDelta: {
					document_description_id:
						supervisorDescriptionIdByDocumentId.get(invoiceOCRDoc.documentId) ??
						null,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 41),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 44),
			},
		]);

		const [operationsSupervisorRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: ocrSupervisorGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${operationsOCRDoc.objectKey}`,
					document_id: operationsOCRDoc.documentId,
				},
				finalState: {
					document_id: operationsOCRDoc.documentId,
					ocr_result_id:
						supervisorOCRResultIdByDocumentId.get(
							operationsOCRDoc.documentId,
						) ?? null,
					ocr_text: operationsOCRDoc.ocrText,
					ocr_avg_confidence: operationsOCRDoc.avgConfidence,
					ocr_review_summary: operationsOCRDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 50),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 64),
			})
			.returning({ id: agentGraphRuns.id });
		if (!operationsSupervisorRun) {
			throw new Error("Failed to create operations OCR supervisor run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: operationsSupervisorRun.id,
				nodeKey: "extract_ocr_confident",
				stepOrder: 1,
				stateDelta: {
					ocr_result_id:
						supervisorOCRResultIdByDocumentId.get(
							operationsOCRDoc.documentId,
						) ?? null,
					ocr_text: operationsOCRDoc.ocrText,
					ocr_avg_confidence: operationsOCRDoc.avgConfidence,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 50),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 53),
			},
			{
				runId: operationsSupervisorRun.id,
				nodeKey: "ocr_review_supervisor",
				stepOrder: 2,
				stateDelta: {
					routing_decision: "operations_ocr_specialist",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 53),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 55),
			},
			{
				runId: operationsSupervisorRun.id,
				nodeKey: "operations_ocr_specialist",
				stepOrder: 3,
				stateDelta: {
					ocr_review_summary: operationsOCRDoc.savedSummary,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 55),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 59),
			},
			{
				runId: operationsSupervisorRun.id,
				nodeKey: "ocr_review_supervisor",
				stepOrder: 4,
				stateDelta: {
					decision: "FINISH",
					finish_target: "save_review_summary",
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 59),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 61),
			},
			{
				runId: operationsSupervisorRun.id,
				nodeKey: "save_review_summary",
				stepOrder: 5,
				stateDelta: {
					document_description_id:
						supervisorDescriptionIdByDocumentId.get(
							operationsOCRDoc.documentId,
						) ?? null,
				},
				startedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 61),
				finishedAt: new Date(ocrRunBaseTime.getTime() + 1000 * 64),
			},
		]);

		// ── Agent Graph (workflow 7: decision quality gate before OCR) ──

		const imageQualityGateGraph = await insertWorkflow(
			tx,
			organization.id,
			catalog,
			"imageQualityGate",
		);

		// ── Example Agent Graph Runs (image quality gate workflow) ──

		const qualityGateRunBaseTime = new Date(runBaseTime.getTime() + 1000 * 240);
		const qualityGateProvenance = (inputTokens: number, latencyMs: number) => ({
			provider: "OPENAI",
			model: "gpt-6-luna",
			adapter: "openai_decisions",
			input_mode: "image_url",
			questions: imageQualityGateQuestions,
			usage: {
				input_tokens: inputTokens,
				cached_input_tokens: 0,
				cache_write_tokens: 0,
			},
			latency_ms: latencyMs,
		});

		const sharpPuppyOCRText =
			"No printed text found. Photo of a black puppy sitting on weathered wooden planks.";
		const [sharpPuppyOCRResult] = await tx
			.insert(documentOCRResults)
			.values({
				documentId: sharpPuppyDoc.documentId,
				modelId: deepseekOCRModel.id,
				input: {
					task_type: "Convert to Markdown",
				},
				text: sharpPuppyOCRText,
				result: {
					markdown: sharpPuppyOCRText,
				},
			})
			.returning({ id: documentOCRResults.id });
		if (!sharpPuppyOCRResult) {
			throw new Error("Failed to create image quality gate OCR result");
		}

		// Run 1: sharp-puppy → sharp enough, continues to OCR (completed)
		const passedGateQuality = {
			sharp: { type: "predicate", probability: 0.94 },
		};
		const passedGateProvenance = qualityGateProvenance(1184, 412);
		const passedGateStarted = new Date(qualityGateRunBaseTime.getTime());

		const [passedGateRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: imageQualityGateGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${sharpPuppyDoc.objectKey}`,
					document_id: sharpPuppyDoc.documentId,
				},
				finalState: {
					temp_url: `https://s3.example.com/${sharpPuppyDoc.objectKey}`,
					document_id: sharpPuppyDoc.documentId,
					quality: passedGateQuality,
					"__decision:quality_gate": passedGateProvenance,
					"__condition_next:route_quality": "extract_ocr",
					ocr_result_id: sharpPuppyOCRResult.id,
					ocr_text: sharpPuppyOCRText,
				},
				startedAt: passedGateStarted,
				finishedAt: new Date(passedGateStarted.getTime() + 1000 * 5),
			})
			.returning({ id: agentGraphRuns.id });
		if (!passedGateRun) {
			throw new Error("Failed to create passed image quality gate run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: passedGateRun.id,
				nodeKey: "quality_gate",
				stepOrder: 1,
				stateDelta: {
					quality: passedGateQuality,
					"__decision:quality_gate": passedGateProvenance,
				},
				startedAt: new Date(passedGateStarted.getTime()),
				finishedAt: new Date(passedGateStarted.getTime() + 500),
			},
			{
				runId: passedGateRun.id,
				nodeKey: "route_quality",
				stepOrder: 2,
				stateDelta: {
					"__condition_next:route_quality": "extract_ocr",
				},
				startedAt: new Date(passedGateStarted.getTime() + 500),
				finishedAt: new Date(passedGateStarted.getTime() + 600),
			},
			{
				runId: passedGateRun.id,
				nodeKey: "extract_ocr",
				stepOrder: 3,
				stateDelta: {
					ocr_result_id: sharpPuppyOCRResult.id,
					ocr_text: sharpPuppyOCRText,
				},
				startedAt: new Date(passedGateStarted.getTime() + 600),
				finishedAt: new Date(passedGateStarted.getTime() + 1000 * 5),
			},
		]);

		// Run 2: soft-focus-cat → below the threshold, stops at END (completed)
		const stoppedGateQuality = {
			sharp: { type: "predicate", probability: 0.31 },
		};
		const stoppedGateProvenance = qualityGateProvenance(1176, 388);
		const stoppedGateStarted = new Date(
			qualityGateRunBaseTime.getTime() + 1000 * 20,
		);

		const [stoppedGateRun] = await tx
			.insert(agentGraphRuns)
			.values({
				agentGraphId: imageQualityGateGraph.id,
				status: "completed",
				initialState: {
					temp_url: `https://s3.example.com/${softFocusCatDoc.objectKey}`,
					document_id: softFocusCatDoc.documentId,
				},
				finalState: {
					temp_url: `https://s3.example.com/${softFocusCatDoc.objectKey}`,
					document_id: softFocusCatDoc.documentId,
					quality: stoppedGateQuality,
					"__decision:quality_gate": stoppedGateProvenance,
					"__condition_next:route_quality": "END",
				},
				startedAt: stoppedGateStarted,
				finishedAt: new Date(stoppedGateStarted.getTime() + 600),
			})
			.returning({ id: agentGraphRuns.id });
		if (!stoppedGateRun) {
			throw new Error("Failed to create stopped image quality gate run");
		}

		await tx.insert(agentGraphRunSteps).values([
			{
				runId: stoppedGateRun.id,
				nodeKey: "quality_gate",
				stepOrder: 1,
				stateDelta: {
					quality: stoppedGateQuality,
					"__decision:quality_gate": stoppedGateProvenance,
				},
				startedAt: new Date(stoppedGateStarted.getTime()),
				finishedAt: new Date(stoppedGateStarted.getTime() + 500),
			},
			{
				runId: stoppedGateRun.id,
				nodeKey: "route_quality",
				stepOrder: 2,
				stateDelta: {
					"__condition_next:route_quality": "END",
				},
				startedAt: new Date(stoppedGateStarted.getTime() + 500),
				finishedAt: new Date(stoppedGateStarted.getTime() + 600),
			},
		]);

		// Seed a mix of organization-only and organization-owned public templates.
		// Public templates remain owned by Seed Organization so the data matches
		// the intended sharing model in the dashboard.
		const workflowTemplates = [
			await shareAsTemplate(tx, pipelineGraph, organization.id, "public"),
			await shareAsTemplate(tx, qualityReviewGraph, organization.id, "public"),
			await shareAsTemplate(
				tx,
				segmentationGraph,
				organization.id,
				"organization",
			),
			await shareAsTemplate(
				tx,
				semanticSegmentationGraph,
				organization.id,
				"organization",
			),
			await shareAsTemplate(tx, ocrConditionGraph, organization.id, "public"),
			await shareAsTemplate(tx, ocrSupervisorGraph, organization.id, "public"),
			await shareAsTemplate(
				tx,
				imageQualityGateGraph,
				organization.id,
				"public",
			),
		];

		// ── Workflow webhooks: service-key executions with delivery history ──

		const minutesAgo = (minutes: number) =>
			new Date(now.getTime() - minutes * 60_000);
		const serviceRunInputs = [
			{ status: "completed", minutes: 95, verdict: "GOOD", slug: "brown-dogs" },
			{ status: "completed", minutes: 40, verdict: "BAD", slug: "vintage-car" },
			{ status: "failed", minutes: 12, verdict: null, slug: "mountain-vista" },
		] as const;
		const serviceRuns = await tx
			.insert(agentGraphRuns)
			.values(
				serviceRunInputs.map((run) => ({
					agentGraphId: qualityReviewGraph.id,
					projectId: project.id,
					apiKeyId: serviceApiKey.id,
					status: run.status,
					// The shape of a service run: the pages of the pictures read
					// the documents from the scope.
					initialState: {
						source: "seed service integration",
						project_id: project.id,
						scope: {
							documentIds: seedDocumentsWithIds
								.filter((document) => document.slug === run.slug)
								.map((document) => document.documentId),
						},
					},
					finalState: run.verdict
						? { quality_review: `Verdict: ${run.verdict}` }
						: null,
					error:
						run.status === "failed"
							? "error in node quality_review_supervisor: model provider unavailable"
							: null,
					startedAt: minutesAgo(run.minutes + 1),
					finishedAt: minutesAgo(run.minutes),
				})),
			)
			.returning({
				id: agentGraphRuns.id,
				status: agentGraphRuns.status,
				finishedAt: agentGraphRuns.finishedAt,
			});

		const [revokedEndpoint, endpoint] = await tx
			.insert(webhookEndpoints)
			.values([
				{
					apiKeyId: serviceApiKey.id,
					projectId: project.id,
					url: "https://old-receiver.example.com/webhooks/vision",
					signingSecretCiphertext: seedWebhookSigningSecretCiphertext,
					status: "revoked",
					createdAt: minutesAgo(180),
					revokedAt: minutesAgo(120),
				},
				{
					apiKeyId: serviceApiKey.id,
					projectId: project.id,
					url: seedWebhookReceiverURL,
					signingSecretCiphertext: seedWebhookSigningSecretCiphertext,
					createdAt: minutesAgo(110),
				},
			])
			.returning({ id: webhookEndpoints.id });
		if (!revokedEndpoint || !endpoint) {
			throw new Error("Failed to create seed webhook endpoints");
		}

		// Oldest first, so UUIDv7 order matches delivery time.
		const deliveryStatuses = ["delivered", "delivered", "failed"] as const;
		const deliveries = await tx
			.insert(webhookDeliveries)
			.values(
				serviceRuns.map((run, index) => {
					const status = run.status === "failed" ? "failed" : "completed";
					const finishedAt = run.finishedAt ?? now;
					return {
						endpointId: endpoint.id,
						runId: run.id,
						eventId: `evt_${run.id}`,
						eventType: `workflow.${status}`,
						body: seedWebhookBody({
							id: run.id,
							workflowId: qualityReviewGraph.id,
							projectId: project.id,
							status,
							finishedAt,
						}),
						status: deliveryStatuses[index],
						createdAt: finishedAt,
						updatedAt: finishedAt,
					};
				}),
			)
			.returning({ id: webhookDeliveries.id });

		const attemptsByDelivery = [
			[{ outcome: "succeeded", httpStatus: 204, errorCategory: null }],
			[
				{ outcome: "retryable", httpStatus: 502, errorCategory: null },
				{ outcome: "succeeded", httpStatus: 200, errorCategory: null },
			],
			[
				{ outcome: "retryable", httpStatus: 503, errorCategory: null },
				{ outcome: "retryable", httpStatus: null, errorCategory: "timeout" },
				{ outcome: "retryable", httpStatus: 503, errorCategory: null },
				{ outcome: "retryable", httpStatus: 503, errorCategory: null },
			],
		];
		await tx.insert(webhookDeliveryAttempts).values(
			deliveries.flatMap((delivery, index) => {
				const finishedAt = serviceRuns[index]?.finishedAt ?? now;
				return (attemptsByDelivery[index] ?? []).map((attempt, n) => {
					const at = new Date(finishedAt.getTime() + n * 90_000);
					return {
						deliveryId: delivery.id,
						attemptNumber: n + 1,
						...attempt,
						startedAt: at,
						finishedAt: at,
					};
				});
			}),
		);
		const webhookDemo = {
			endpointId: endpoint.id,
			deliveries: deliveries.length,
		};

		return {
			webhookDemo,
			user,
			seededLoginUser,
			dashboardSession,
			organization,
			secondaryOrganization,
			project,
			secondaryProject,
			serviceApiKey,
			pipelineApiKey,
			pipelineGraph,
			qualityReviewApiKey,
			qualityReviewGraph,
			segmentationApiKey,
			segmentationGraph,
			semanticSegmentationApiKey,
			semanticSegmentationGraph,
			ocrConditionApiKey,
			ocrConditionGraph,
			ocrSupervisorApiKey,
			ocrSupervisorGraph,
			imageQualityGateGraph,
			clipModel,
			gpt41MiniModel,
			gpt56LunaModel,
			gpt6LunaDecisionsModel,
			jev116DecisionsModel,
			semanticSegmentationModel,
			langSegmentationModel,
			deepseekOCRModel,
			dotsOCRModel,
			workflowTemplates,
			seededDocuments: seedDocumentsWithIds,
			seededDescriptionCount: insertedDescriptions.length,
			seededQRDocuments: qrSeedDocumentsWithIds,
			seededQRDescriptionCount: insertedQRDescriptions.length,
			seededSegmentationDocuments: segmentationSeedDocumentsWithIds,
			seededSemanticSegmentationDocuments:
				semanticSegmentationSeedDocumentsWithIds,
			seededConditionOCRDocuments: conditionOCRDocumentsWithIds,
			seededSupervisorOCRDocuments: supervisorOCRDocumentsWithIds,
			agentRuns: {
				goodRun: {
					id: goodRun.id,
					document: "sharp-puppy",
					verdict: "GOOD",
				},
				badRun: { id: badRun.id, document: "soft-focus-cat", verdict: "BAD" },
				washedOutRun: {
					id: washedOutRun.id,
					document: "washed-out-shoreline",
					verdict: "BAD",
				},
				urgentConditionRun: {
					id: urgentConditionRun.id,
					document: "ocr-urgent-notice",
					verdict: "URGENT",
				},
				generalConditionRun: {
					id: generalConditionRun.id,
					document: "ocr-general-notice",
					verdict: "ROUTINE",
				},
				invoiceSupervisorRun: {
					id: invoiceSupervisorRun.id,
					document: "ocr-invoice-review",
					verdict: "BILLING",
				},
				operationsSupervisorRun: {
					id: operationsSupervisorRun.id,
					document: "ocr-operations-review",
					verdict: "OPERATIONS",
				},
				passedQualityGateRun: {
					id: passedGateRun.id,
					document: "sharp-puppy",
					verdict: "SHARP",
				},
				stoppedQualityGateRun: {
					id: stoppedGateRun.id,
					document: "soft-focus-cat",
					verdict: "NOT_SHARP",
				},
			},
		};
	});

	console.log("\nSeed complete\n");
	console.log(`User: ${result.user.email} (${result.user.id})`);
	console.log(`Session ID: ${result.dashboardSession.id}`);
	console.log(`Session Token (dashboard): ${result.dashboardSession.token}`);
	console.log(
		`Session Expires At: ${result.dashboardSession.expiresAt.toISOString()}`,
	);
	console.log(
		`Organization: ${result.organization.slug} (${result.organization.id})`,
	);
	console.log(`Project: ${result.project.slug} (${result.project.id})`);
	console.log(
		`Organization (secondary): ${result.secondaryOrganization.slug} (${result.secondaryOrganization.id})`,
	);
	console.log(
		`Project (secondary): ${result.secondaryProject.slug} (${result.secondaryProject.id})`,
	);
	if (result.seededLoginUser) {
		console.log(
			`Seeded OTP Login User: ${result.seededLoginUser.email} (${result.seededLoginUser.id})`,
		);
	} else if (seededDashboardUserEmail) {
		console.log(
			`Seeded OTP Login User: skipped because ${seededDashboardUserEmail} already matches the primary seed user`,
		);
	} else {
		console.log(
			"Seeded OTP Login User: not created (set SEED_DASHBOARD_USER_EMAIL to enable)",
		);
	}
	console.log(`Service API Key ID: ${result.serviceApiKey.id}`);
	console.log(`Service API Key (plain): ${plainServiceApiKey}`);
	console.log(
		`Webhook endpoint (service key): ${seedWebhookReceiverURL} (${result.webhookDemo.endpointId}), with ${result.webhookDemo.deliveries} sample deliveries and one revoked endpoint`,
	);
	console.log(
		`Webhook signing secret (local demo): ${seedWebhookSigningSecret}`,
	);
	console.log(`API Key ID (workflow 1): ${result.pipelineApiKey.id}`);
	console.log(`API Key (plain, workflow 1): ${plainPipelineApiKey}`);
	console.log(`API Key ID (workflow 2): ${result.qualityReviewApiKey.id}`);
	console.log(`API Key (plain, workflow 2): ${plainQualityReviewApiKey}`);
	console.log(`API Key ID (workflow 3): ${result.segmentationApiKey.id}`);
	console.log(`API Key (plain, workflow 3): ${plainSegmentationApiKey}`);
	console.log(
		`API Key ID (workflow 4): ${result.semanticSegmentationApiKey.id}`,
	);
	console.log(
		`API Key (plain, workflow 4): ${plainSemanticSegmentationApiKey}`,
	);
	console.log(`API Key ID (workflow 5): ${result.ocrConditionApiKey.id}`);
	console.log(`API Key (plain, workflow 5): ${plainOCRConditionApiKey}`);
	console.log(`API Key ID (workflow 6): ${result.ocrSupervisorApiKey.id}`);
	console.log(`API Key (plain, workflow 6): ${plainOCRSupervisorApiKey}`);
	console.log(`Agent Graph (workflow 1): ${result.pipelineGraph.id}`);
	console.log(`Agent Graph (workflow 2): ${result.qualityReviewGraph.id}`);
	console.log(
		`Agent Graph (workflow 3, language segmentation): ${result.segmentationGraph.id}`,
	);
	console.log(
		`Agent Graph (workflow 4, semantic segmentation): ${result.semanticSegmentationGraph.id}`,
	);
	console.log(
		`Agent Graph (workflow 5, OCR condition): ${result.ocrConditionGraph.id}`,
	);
	console.log(
		`Agent Graph (workflow 6, OCR supervisor): ${result.ocrSupervisorGraph.id}`,
	);
	console.log(
		`Agent Graph (workflow 7, image quality gate): ${result.imageQualityGateGraph.id}`,
	);
	console.log("\nSeeded workflow templates:");
	for (const workflowTemplate of result.workflowTemplates) {
		console.log(
			`  ${workflowTemplate.name} v${workflowTemplate.version}: ${workflowTemplate.id} (source workflow ${workflowTemplate.sourceWorkflowId})`,
		);
	}
	console.log(`CLIP Model: ${result.clipModel.id}`);
	console.log(`GPT-4.1 Mini Model: ${result.gpt41MiniModel.id}`);
	console.log(`GPT-5.6 Luna Model: ${result.gpt56LunaModel.id}`);
	console.log(
		`GPT-6 Luna Decisions Model: ${result.gpt6LunaDecisionsModel.id}`,
	);
	console.log(`Jev 1.16 Decisions Model: ${result.jev116DecisionsModel.id}`);
	console.log(
		`Semantic segmentation model: ${result.semanticSegmentationModel.id}`,
	);
	console.log(
		`Language segmentation model: ${result.langSegmentationModel.id}`,
	);
	console.log(`DeepSeek OCR model: ${result.deepseekOCRModel.id}`);
	console.log(`DOTS OCR model: ${result.dotsOCRModel.id}`);
	console.log(`Seeded documents (pipeline): ${result.seededDocuments.length}`);
	console.log(
		`Seeded descriptions (pipeline): ${result.seededDescriptionCount}`,
	);
	for (const seededDocument of result.seededDocuments) {
		console.log(
			`  Pipeline doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log(
		`Seeded documents (quality review): ${result.seededQRDocuments.length}`,
	);
	console.log(
		`Seeded descriptions (quality review): ${result.seededQRDescriptionCount}`,
	);
	for (const seededDocument of result.seededQRDocuments) {
		console.log(
			`  QR doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log(
		`Seeded documents (language segmentation): ${result.seededSegmentationDocuments.length}`,
	);
	for (const seededDocument of result.seededSegmentationDocuments) {
		console.log(
			`  Language segmentation doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log(
		`Seeded documents (semantic segmentation): ${result.seededSemanticSegmentationDocuments.length}`,
	);
	for (const seededDocument of result.seededSemanticSegmentationDocuments) {
		console.log(
			`  Semantic segmentation doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log(
		`Seeded documents (OCR condition): ${result.seededConditionOCRDocuments.length}`,
	);
	for (const seededDocument of result.seededConditionOCRDocuments) {
		console.log(
			`  OCR condition doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log(
		`Seeded documents (OCR supervisor): ${result.seededSupervisorOCRDocuments.length}`,
	);
	for (const seededDocument of result.seededSupervisorOCRDocuments) {
		console.log(
			`  OCR supervisor doc: ${seededDocument.objectKey} (${seededDocument.documentId})`,
		);
	}
	console.log("\nSeeded Agent Graph Runs:");
	for (const [label, run] of Object.entries(result.agentRuns)) {
		console.log(`  ${label}: ${run.document} → ${run.verdict} (${run.id})`);
	}
};

seed()
	.catch((error) => {
		console.error("Seed failed", error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await db.$client.end();
	});
