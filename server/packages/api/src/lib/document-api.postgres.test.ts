import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { findSimilarKeyDocuments } from "./document-api";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

async function withRollback(fn: (db: PGDB) => Promise<void>) {
	const db = drizzle({
		connection: { connectionString: databaseURL },
		casing: "snake_case",
		schema,
	}) as PGDB;
	try {
		await db.transaction(async (tx) => {
			await fn(tx as unknown as PGDB);
			tx.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	} finally {
		await db.$client.end();
	}
}

async function seedSimilarity(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Similar Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Similar Org", slug: randomUUID() })
		.returning();
	const newProject = async () => {
		const [project] = await db
			.insert(schema.projects)
			.values({
				name: "Similar Project",
				slug: randomUUID(),
				organizationId: organization.id,
			})
			.returning();
		return project;
	};
	const project = await newProject();
	const otherProject = await newProject();
	const newKey = async (projectId: string) => {
		const [key] = await db
			.insert(schema.apikeys)
			.values({
				key: randomUUID(),
				userId: user.id,
				organizationId: organization.id,
				projectId,
				kind: "workflow",
			})
			.returning();
		return key;
	};
	const ownKey = await newKey(project.id);
	const sameProjectKey = await newKey(project.id);
	const otherProjectKey = await newKey(otherProject.id);

	const newModel = async (type: string) => {
		const [model] = await db
			.insert(schema.models)
			.values({ provider: "test", name: randomUUID(), type })
			.returning();
		return model;
	};
	const describer = await newModel("description");
	const secondDescriber = await newModel("description");
	const embedder = await newModel("embedding");
	const otherEmbedder = await newModel("embedding");

	const newDocument = async (
		key: typeof ownKey,
		visibility: string,
		descriptions: { model: string; embedding: number[]; embedder?: string }[],
	) => {
		const [document] = await db
			.insert(schema.documents)
			.values({
				bucket: "test",
				objectKey: `similar/${randomUUID()}.png`,
				contentType: "image/png",
				eTag: randomUUID(),
				sizeBytes: 1,
				lastModifiedAt: new Date(),
				visibility,
				organizationId: organization.id,
				projectId: key.projectId as string,
				apiKeyId: key.id,
			})
			.returning();
		for (const description of descriptions) {
			const [row] = await db
				.insert(schema.documentDescriptions)
				.values({
					documentId: document.id,
					modelId: description.model,
					text: `description of ${document.id}`,
				})
				.returning();
			await db.insert(schema.documentDescriptionEmbeddings).values({
				documentDescriptionId: row.id,
				modelId: description.embedder ?? embedder.id,
				embeddingDim: description.embedding.length,
				embedding: description.embedding,
			});
		}
		return document;
	};

	const source = await newDocument(ownKey, "org", [
		{ model: describer.id, embedding: [1, 0, 0] },
	]);
	const near = await newDocument(ownKey, "org", [
		{ model: describer.id, embedding: [0.9, 0.1, 0] },
	]);
	// Two descriptions give two embeddings; the document must appear once.
	const farTwice = await newDocument(ownKey, "private", [
		{ model: describer.id, embedding: [0, 1, 0] },
		{ model: secondDescriber.id, embedding: [0.5, 0.5, 0] },
	]);
	const otherModelOnly = await newDocument(ownKey, "org", [
		{ model: describer.id, embedding: [1, 0, 0], embedder: otherEmbedder.id },
	]);
	const sameProjectPrivate = await newDocument(sameProjectKey, "private", [
		{ model: describer.id, embedding: [1, 0, 0] },
	]);
	const otherProjectPrivate = await newDocument(otherProjectKey, "private", [
		{ model: describer.id, embedding: [1, 0, 0] },
	]);

	return {
		ownKey,
		source,
		near,
		farTwice,
		otherModelOnly,
		sameProjectPrivate,
		otherProjectPrivate,
	};
}

// A unit vector at an angle from the first axis.
function vectorAt(angle: number, dimensions: number) {
	const vector = new Array<number>(dimensions).fill(0);
	vector[0] = Math.cos(angle);
	vector[1] = Math.sin(angle);
	return vector;
}

async function ensureModel(db: PGDB, provider: string, name: string) {
	const [model] = await db
		.insert(schema.models)
		.values({ provider, name, type: "embedding" })
		.onConflictDoUpdate({
			target: [
				schema.models.provider,
				schema.models.name,
				schema.models.version,
				schema.models.type,
			],
			set: { type: "embedding" },
		})
		.returning();
	return model.id;
}

async function addKeyDocuments(
	db: PGDB,
	key: typeof schema.apikeys.$inferSelect,
	count: number,
) {
	const describer = await ensureModel(db, "test", "describer");
	const added = await db
		.insert(schema.documents)
		.values(
			Array.from({ length: count }, () => ({
				bucket: "test",
				objectKey: `similar/${randomUUID()}.png`,
				contentType: "image/png",
				eTag: randomUUID(),
				sizeBytes: 1,
				lastModifiedAt: new Date(),
				visibility: "org",
				organizationId: key.organizationId as string,
				projectId: key.projectId as string,
				apiKeyId: key.id,
			})),
		)
		.returning({ id: schema.documents.id });
	const descriptions = await db
		.insert(schema.documentDescriptions)
		.values(
			added.map(({ id }) => ({
				documentId: id,
				modelId: describer,
				text: "described",
			})),
		)
		.returning({
			id: schema.documentDescriptions.id,
			documentId: schema.documentDescriptions.documentId,
		});
	const byDocument = new Map(
		descriptions.map((row) => [row.documentId, row.id]),
	);
	return added.map(({ id }) => ({
		id,
		descriptionId: byDocument.get(id) as string,
	}));
}

describePostgres("findSimilarKeyDocuments", () => {
	test("returns only the key's own documents, once each, closest first", async () => {
		await withRollback(async (db) => {
			const seeded = await seedSimilarity(db);

			const matches = await findSimilarKeyDocuments(db, {
				documentId: seeded.source.id,
				apiKeyId: seeded.ownKey.id,
				limit: 20,
			});

			expect(matches.map((match) => match.id)).toEqual([
				seeded.near.id,
				seeded.farTwice.id,
			]);
			expect(
				matches.every((match) => match.apiKeyId === seeded.ownKey.id),
			).toBe(true);
			// farTwice is reported at its closer embedding, [0.5, 0.5, 0].
			expect(Number(matches[1]?.distance)).toBeCloseTo(1 - Math.SQRT1_2, 5);
		});
	});

	test("applies the limit after ordering", async () => {
		await withRollback(async (db) => {
			const seeded = await seedSimilarity(db);

			const matches = await findSimilarKeyDocuments(db, {
				documentId: seeded.source.id,
				apiKeyId: seeded.ownKey.id,
				limit: 1,
			});

			expect(matches.map((match) => match.id)).toEqual([seeded.near.id]);
		});
	});

	test("ranks by CLIP vectors only when a document also has text vectors", async () => {
		await withRollback(async (db) => {
			const { ownKey } = await seedSimilarity(db);
			const clip = await ensureModel(db, "REPLICATE", "openai/clip");
			const openAI = await ensureModel(db, "OPENAI", "text-embedding-3-large");
			const add = async (clipAngle: number, textAngle: number) => {
				const [document] = await addKeyDocuments(db, ownKey, 1);
				await db.insert(schema.documentDescriptionEmbeddings).values([
					{
						documentDescriptionId: document.descriptionId,
						modelId: clip,
						embeddingDim: 768,
						embedding: vectorAt(clipAngle, 768),
					},
					{
						documentDescriptionId: document.descriptionId,
						modelId: openAI,
						embeddingDim: 1536,
						embedding: vectorAt(textAngle, 1536),
					},
				]);
				return document.id;
			};
			const source = await add(0, 0);
			const closeInText = await add(1, 0.1);
			const closeInCLIP = await add(0.5, 1.2);

			const matches = await findSimilarKeyDocuments(db, {
				documentId: source,
				apiKeyId: ownKey.id,
				limit: 5,
			});

			expect(matches.map((match) => match.id)).toEqual([
				closeInCLIP,
				closeInText,
			]);
			expect(Number(matches[0]?.distance)).toBeCloseTo(1 - Math.cos(0.5), 5);
		});
	});

	test("uses the vector index for a key with many documents", async () => {
		await withRollback(async (db) => {
			const { ownKey } = await seedSimilarity(db);
			const clip = await ensureModel(db, "REPLICATE", "openai/clip");
			const added = await addKeyDocuments(db, ownKey, 5100);
			await db.insert(schema.documentDescriptionEmbeddings).values(
				added.map((document, index) => ({
					documentDescriptionId: document.descriptionId,
					modelId: clip,
					embeddingDim: 768,
					embedding: vectorAt((index * Math.PI) / 5100, 768),
				})),
			);
			const scans = async () => {
				const result = await db.execute<{ scans: string }>(
					sql`SELECT pg_stat_get_xact_numscans('document_description_embeddings_embedding_cosine_768_idx'::regclass) AS scans`,
				);
				return Number(result.rows[0]?.scans);
			};
			const before = await scans();

			const matches = await findSimilarKeyDocuments(db, {
				documentId: added[0]?.id as string,
				apiKeyId: ownKey.id,
				limit: 10,
			});

			expect(await scans()).toBeGreaterThan(before);
			// The angles grow with the index, so the next ten are the closest.
			const closest = added.slice(1, 11).map((document) => document.id);
			const found = matches.filter((match) => closest.includes(match.id));
			expect(found.length).toBeGreaterThanOrEqual(9);
		});
	}, 60_000);
});
