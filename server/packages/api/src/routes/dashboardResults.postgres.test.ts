import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type ResultLine,
	type ResultsResponse,
	resultsResponseSchema,
} from "@arcnem-vision/shared";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { HonoServerContext } from "@/types/serverContext";

// TEST_DATABASE_URL enables this check against a migrated PostgreSQL database.
// Every test runs in a transaction that is rolled back.
const databaseURL = process.env.TEST_DATABASE_URL;
const describePostgres = databaseURL ? describe : describe.skip;

// The route reads the storage settings when it is imported.
let router: Hono<HonoServerContext>;
beforeAll(async () => {
	process.env.S3_BUCKET ??= "test-bucket";
	router = (await import("./dashboardResults")).dashboardResultsRouter;
});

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

type NodeInput = {
	nodeKey: string;
	nodeType: string;
	outputKey?: string;
	config?: object;
};

type RunInput = Partial<typeof schema.agentGraphRuns.$inferInsert> & {
	documentIds?: string[];
	steps?: { nodeKey: string; stateDelta?: object; finished?: boolean }[];
};

// One organization with one member, and what a test needs to fill it.
async function seedOrganization(db: PGDB) {
	const [user] = await db
		.insert(schema.users)
		.values({ name: "Results Test", email: `${randomUUID()}@example.test` })
		.returning();
	const [organization] = await db
		.insert(schema.organizations)
		.values({ name: "Results Org", slug: randomUUID() })
		.returning();
	await db.insert(schema.members).values({
		organizationId: organization.id,
		userId: user.id,
		role: "member",
	});
	const [project] = await db
		.insert(schema.projects)
		.values({
			name: "Results Project",
			slug: randomUUID(),
			organizationId: organization.id,
		})
		.returning();
	const [session] = await db
		.insert(schema.sessions)
		.values({
			userId: user.id,
			token: randomUUID(),
			expiresAt: new Date(Date.now() + 60_000),
			activeOrganizationId: organization.id,
		})
		.returning();

	const app = (signedIn: boolean) => {
		const hono = new Hono<HonoServerContext>();
		hono.use("*", async (c, next) => {
			c.set("session", signedIn ? session : null);
			c.set("user", signedIn ? user : null);
			c.set("dbClient", db);
			c.set("s3Client", {
				presign: (key: string) => `https://storage.test/${key}`,
			} as unknown as HonoServerContext["Variables"]["s3Client"]);
			await next();
		});
		hono.route("/api", router);
		return hono;
	};
	const request = (query = "", signedIn = true) =>
		app(signedIn).request(`/api/dashboard/results${query}`);

	let minute = 0;
	return {
		organization,
		user,
		request,
		async list(query = ""): Promise<ResultsResponse> {
			const response = await request(query);
			expect(response.status).toBe(200);
			return resultsResponseSchema.parse(await response.json());
		},
		async addDocument() {
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "test",
					objectKey: `results/${randomUUID()}.png`,
					contentType: "image/png",
					eTag: randomUUID(),
					sizeBytes: 1,
					lastModifiedAt: new Date(),
					visibility: "org",
					organizationId: organization.id,
					projectId: project.id,
				})
				.returning();
			return document;
		},
		async addWorkflow(nodes: NodeInput[] = []) {
			const [workflow] = await db
				.insert(schema.agentGraphs)
				.values({
					name: "Results Workflow",
					entryNode: "start",
					organizationId: organization.id,
				})
				.returning();
			if (nodes.length > 0) {
				await db.insert(schema.agentGraphNodes).values(
					nodes.map((node) => ({
						config: {},
						...node,
						agentGraphId: workflow.id,
					})),
				);
			}
			return workflow.id;
		},
		// Each run starts one minute after the one before it.
		async addRun(
			agentGraphId: string,
			{ documentIds, steps = [], ...values }: RunInput = {},
		) {
			minute += 1;
			const startedAt = new Date(Date.UTC(2026, 0, 1, 0, minute));
			const [run] = await db
				.insert(schema.agentGraphRuns)
				.values({
					agentGraphId,
					status: "completed",
					initialState: documentIds ? { scope: { documentIds } } : {},
					startedAt,
					...values,
				})
				.returning();
			if (steps.length > 0) {
				await db.insert(schema.agentGraphRunSteps).values(
					steps.map(({ nodeKey, stateDelta, finished = true }, index) => ({
						runId: run.id,
						nodeKey,
						stepOrder: index + 1,
						stateDelta,
						startedAt,
						finishedAt: finished ? startedAt : null,
					})),
				);
			}
			return run.id;
		},
	};
}

const decision = (questions: string[], outputKey = "check"): NodeInput => ({
	nodeKey: "check_load",
	nodeType: "decision",
	outputKey,
	config: { questions: questions.map((name) => ({ name })) },
});

const gate = (sourcePath: string): NodeInput => ({
	nodeKey: "route_check",
	nodeType: "condition",
	config: { source_key: "check", source_path: sourcePath },
});

const yes = (probability: number) => ({ type: "predicate", probability });

type Shown = Partial<ResultLine>;

const states: {
	name: string;
	nodes?: NodeInput[];
	run: RunInput;
	shown: Shown;
}[] = [
	{
		name: "a queued run is running",
		run: { status: "queued" },
		shown: { state: "running", answer: null, reason: null },
	},
	{
		name: "a run that works is running, also with an uncertain answer",
		run: { status: "running", finalState: { check: { secured: yes(0.5) } } },
		shown: { state: "running", answer: null, reason: null },
	},
	{
		name: "a failed run has the step that failed and a plain reason",
		run: {
			status: "failed",
			error:
				'error in node quality_review: supervisor node "quality_review": llm call failed: provider request failed (status=503)',
			steps: [
				{ nodeKey: "extract_ocr", stateDelta: { ocr_text: "a" } },
				{ nodeKey: "quality_review", stateDelta: { error: "x", state: null } },
			],
		},
		shown: {
			state: "failed",
			answer: null,
			failedNodeKey: "quality_review",
			reason: "The model provider did not answer at the quality review step",
		},
	},
	{
		name: "a failed run that was cut off stopped at the step that never ended",
		run: {
			status: "failed",
			error: "the agents stopped before the run finished",
			steps: [
				{ nodeKey: "extract_ocr", stateDelta: {} },
				{ nodeKey: "read_text", finished: false },
			],
		},
		shown: {
			state: "failed",
			failedNodeKey: "read_text",
			reason:
				"The service stopped before the run finished at the read text step",
		},
	},
	{
		name: "a sure decision is done",
		nodes: [decision(["prices_readable"])],
		run: { finalState: { check: { prices_readable: yes(0.97) } } },
		shown: {
			state: "done",
			answer: "Yes",
			question: "Prices readable",
			confidence: 0.97,
			reason: null,
		},
	},
	{
		name: "a sure no is done",
		nodes: [decision(["hazard"])],
		run: { finalState: { check: { hazard: yes(0.05) } } },
		shown: { state: "done", answer: "No", confidence: 0.95 },
	},
	{
		name: "exactly 80% sure is done",
		nodes: [decision(["hazard"])],
		run: { finalState: { check: { hazard: yes(0.8) } } },
		shown: { state: "done", confidence: 0.8 },
	},
	{
		name: "an uncertain decision needs review and is the line's answer",
		nodes: [decision(["sharp", "load_secured"])],
		run: {
			finalState: { check: { sharp: yes(0.99), load_secured: yes(0.58) } },
		},
		shown: {
			state: "needs_review",
			answer: "Yes",
			question: "Load secured",
			confidence: 0.58,
			reason: "Load secured? Not sure, 58%",
		},
	},
	{
		name: "an uncertain choice without a confidence uses its probability",
		nodes: [decision(["kind"])],
		run: {
			finalState: {
				check: {
					kind: {
						type: "choice",
						choice: "delivery_note",
						probabilities: { delivery_note: 0.6, invoice: 0.4 },
					},
				},
			},
		},
		shown: {
			state: "needs_review",
			answer: "Delivery note",
			confidence: 0.6,
			reason: "Kind? Not sure, 60%",
		},
	},
	{
		name: "a score is a number, and without a confidence it is not uncertain",
		nodes: [decision(["pallets"])],
		run: { finalState: { check: { pallets: { type: "score", score: 3 } } } },
		shown: {
			state: "done",
			answer: "3",
			question: "Pallets",
			confidence: null,
		},
	},
	{
		name: "a gate that stopped needs review",
		nodes: [decision(["sharp"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.31) },
				"__condition_next:route_check": "END",
			},
		},
		shown: {
			state: "needs_review",
			answer: "No",
			question: "Sharp",
			confidence: 0.69,
			reason: "Sharp? No, 69% sure, so the run stopped at the route check step",
		},
	},
	{
		name: "a gate that let the run go on decided for itself",
		nodes: [decision(["sharp"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.75) },
				"__condition_next:route_check": "extract_ocr",
			},
		},
		shown: { state: "done", answer: "Yes", confidence: 0.75, reason: null },
	},
	{
		name: "a gate does not vouch for an answer that it does not read",
		nodes: [decision(["sharp", "load_secured"]), gate("sharp.probability")],
		run: {
			finalState: {
				check: { sharp: yes(0.95), load_secured: yes(0.55) },
				"__condition_next:route_check": "extract_ocr",
			},
		},
		shown: { state: "needs_review", question: "Load secured" },
	},
	{
		name: "a worker's verdict can ask for a person",
		nodes: [
			{
				nodeKey: "inspect",
				nodeType: "supervisor",
				outputKey: "finding_summary",
			},
			{
				nodeKey: "condition_specialist",
				nodeType: "worker",
				config: { system_message: "Use manual_review_required when unclear." },
			},
		],
		run: {
			finalState: {
				finding_summary: JSON.stringify({
					finding_type: "manual_review_required",
					confidence: "low",
					manual_review_reason: "The seam is half in shadow.",
				}),
			},
		},
		shown: {
			state: "needs_review",
			answer: "Manual review required",
			question: "Finding",
			confidence: "low",
			reason: "The seam is half in shadow.",
		},
	},
	{
		name: "a structured list is counted",
		nodes: [
			{
				nodeKey: "extract",
				nodeType: "worker",
				outputKey: "shelf",
				config: { output_schema: { enum: ["needs_better_image"] } },
			},
		],
		run: {
			finalState: {
				shelf: '{"result_type":"observations","observations":[{},{},{}]}',
			},
		},
		shown: { state: "done", answer: "3", question: "Observations" },
	},
	{
		name: "a supervisor's route is the answer",
		nodes: [
			{
				nodeKey: "review",
				nodeType: "supervisor",
				outputKey: "summary",
				config: {
					members: ["billing_ocr_specialist", "operations_ocr_specialist"],
				},
			},
		],
		run: {
			finalState: { summary: "A long summary." },
			steps: [
				{ nodeKey: "review" },
				{ nodeKey: "billing_ocr_specialist" },
				{ nodeKey: "review" },
			],
		},
		shown: { state: "done", answer: "Billing", question: "Route" },
	},
	{
		name: "text that is not JSON is shown as it is",
		nodes: [{ nodeKey: "scene", nodeType: "worker", outputKey: "scene" }],
		run: { finalState: { scene: "{ not JSON" } },
		shown: { state: "done", answer: "{ not JSON", question: "Scene" },
	},
	{
		name: "a value of the wrong type breaks nothing",
		nodes: [
			decision(["kind"]),
			{ nodeKey: "write", nodeType: "worker", outputKey: "text" },
		],
		run: {
			finalState: {
				check: {
					kind: { type: "choice", choice: "a", confidence: "high" },
					sharp: { type: "predicate", probability: "much" },
				},
				// JSON, but not text that PostgreSQL can store as jsonb.
				text: '{"finding_type":"\\u0000"}',
			},
		},
		shown: { state: "done", answer: "A", question: "Kind", confidence: null },
	},
	{
		name: "a completed run without a final state is done without an answer",
		run: { finalState: null },
		shown: { state: "done", answer: null, question: null, document: null },
	},
];

describePostgres("dashboard results in PostgreSQL", () => {
	test.each(states)("$name", async ({ nodes, run, shown }) => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow(nodes), run);

			const { results, needsPersonCount } = await org.list();

			expect(results).toHaveLength(1);
			expect(results[0]).toMatchObject(shown);
			const needsPerson = ["failed", "needs_review"].includes(
				shown.state ?? "",
			);
			expect(results[0]?.needsPerson).toBe(needsPerson);
			expect(needsPersonCount).toBe(needsPerson ? 1 : 0);
		});
	});

	test("first what needs a person, then the latest, each run once over pages", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["secured"])]);
			const add = async (run: RunInput) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					...run,
				});
			const oldFailed = await add({ status: "failed", error: "x" });
			const oldDone = await add({});
			const unsure = await add({
				finalState: { check: { secured: yes(0.6) } },
			});
			const running = await add({ status: "running" });
			const newDone = await add({});
			const order = [unsure, oldFailed, newDone, running, oldDone];

			expect((await org.list()).results.map((line) => line.runId)).toEqual(
				order,
			);

			const seen: string[] = [];
			let cursor: string | null = null;
			do {
				const page: ResultsResponse = await org.list(
					`?limit=1${cursor ? `&cursor=${cursor}` : ""}`,
				);
				expect(page.needsPersonCount).toBe(2);
				seen.push(...page.results.map((line) => line.runId));
				cursor = page.nextCursor;
			} while (cursor && seen.length < 10);
			expect(seen).toEqual(order);
		});
	});

	test("a failure that was run again on the same document needs nobody", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const [first, second] = [
				await org.addDocument(),
				await org.addDocument(),
			];
			const failed = (documentId: string) =>
				org.addRun(workflow, {
					status: "failed",
					error: "x",
					// An upload names its document in another place than a service run.
					initialState: { document_id: documentId },
				});
			const replaced = await failed(first.id);
			const open = await failed(second.id);
			const again = await org.addRun(workflow, { documentIds: [first.id] });

			const { results, needsPersonCount } = await org.list();

			expect(needsPersonCount).toBe(1);
			expect(
				results.map((line) => [line.runId, line.state, line.needsPerson]),
			).toEqual([
				[open, "failed", true],
				[again, "done", false],
				[replaced, "failed", false],
			]);
		});
	});

	test("a line has its document, and the number of documents", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const [first, second] = [
				await org.addDocument(),
				await org.addDocument(),
			];
			await org.addRun(await org.addWorkflow(), {
				documentIds: [first.id, second.id],
			});

			expect((await org.list()).results[0]).toMatchObject({
				document: {
					id: first.id,
					objectKey: first.objectKey,
					thumbnailUrl: `https://storage.test/${first.objectKey}`,
				},
				documentCount: 2,
			});
		});
	});

	test("only the organization's own runs and documents", async () => {
		await withRollback(async (db) => {
			const [mine, other] = [
				await seedOrganization(db),
				await seedOrganization(db),
			];
			const foreignDocument = await other.addDocument();
			const foreignRun = await other.addRun(await other.addWorkflow(), {
				status: "failed",
				error: "x",
				documentIds: [foreignDocument.id],
			});
			// A caller can write any document into the state of its own run.
			const run = await mine.addRun(await mine.addWorkflow(), {
				initialState: { document_id: foreignDocument.id },
			});

			const answer = await mine.list();
			expect(answer.results.map((line) => line.runId)).toEqual([run]);
			expect(answer.results[0]?.document).toBeNull();
			expect(answer.needsPersonCount).toBe(0);
			expect((await mine.list(`?cursor=1.${foreignRun}`)).results).toHaveLength(
				0,
			);
		});
	});

	test("refuses a request without a session, a membership or a good query", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow());

			expect((await org.request("", false)).status).toBe(401);
			for (const query of [
				"?cursor=not-a-cursor",
				`?cursor=${randomUUID()}`,
				"?limit=0",
				"?limit=101",
				"?limit=abc",
			]) {
				expect([query, (await org.request(query)).status]).toEqual([
					query,
					400,
				]);
			}

			await db
				.delete(schema.members)
				.where(eq(schema.members.userId, org.user.id));
			expect((await org.request()).status).toBe(403);
		});
	});
});
