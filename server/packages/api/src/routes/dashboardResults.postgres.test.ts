import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@arcnem-vision/db";
import type { PGDB } from "@arcnem-vision/db/server";
import {
	type ResultLine,
	type ResultsResponse,
	type RunsResponse,
	resultsResponseSchema,
	runsResponseSchema,
} from "@arcnem-vision/shared";
import { eq, sql, TransactionRollbackError } from "drizzle-orm";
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
	router = new Hono<HonoServerContext>();
	router.route(
		"/",
		(await import("./dashboardResults")).dashboardResultsRouter,
	);
	router.route("/", (await import("./dashboardRuns")).dashboardRunsRouter);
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
	const request = (query = "?list=read", signedIn = true) =>
		app(signedIn).request(`/api/dashboard/results${query}`);
	const list = async (query: string): Promise<ResultsResponse> => {
		const response = await request(query);
		expect(response.status).toBe(200);
		return resultsResponseSchema.parse(await response.json());
	};

	const firstStart = Date.now() - 24 * 60 * 60 * 1000;
	let minute = 0;
	return {
		organization,
		user,
		request,
		needsPerson: (query = "") => list(`?list=needs_person${query}`),
		read: (query = "") => list(`?list=read${query}`),
		async runs(query: string): Promise<RunsResponse> {
			const response = await app(true).request(`/api/dashboard/runs?${query}`);
			expect(response.status).toBe(200);
			return runsResponseSchema.parse(await response.json());
		},
		async addDocument(name: string = randomUUID()) {
			const [document] = await db
				.insert(schema.documents)
				.values({
					bucket: "test",
					objectKey: `results/${randomUUID()}/${name}.png`,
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
			const startedAt = new Date(firstStart + minute * 60_000);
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
		shown: { state: "done", answer: null, question: null },
	},
];

describePostgres("dashboard results in PostgreSQL", () => {
	test.each(states)("$name", async ({ nodes, run, shown }) => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow(nodes), {
				documentIds: [(await org.addDocument()).id],
				...run,
			});

			const needsPerson = ["failed", "needs_review"].includes(
				shown.state ?? "",
			);
			const lists = [await org.needsPerson(), await org.read()];
			const [has, hasNot] = needsPerson ? lists : lists.reverse();

			expect(has?.results).toHaveLength(1);
			expect(has?.results[0]).toMatchObject({ ...shown, runCount: 1 });
			expect(has?.count).toBe(1);
			expect(hasNot).toEqual({ results: [], count: 0, nextCursor: null });
		});
	});

	// Follows the pages of one line each.
	async function walk(read: (query: string) => Promise<ResultsResponse>) {
		const seen: ResultLine[] = [];
		let cursor: string | null = null;
		do {
			const page: ResultsResponse = await read(
				`&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			);
			seen.push(...page.results);
			cursor = page.nextCursor;
		} while (cursor && seen.length < 20);
		return seen;
	}

	test("each list has the latest first, and each line once over pages", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["secured"])]);
			const add = async (run: RunInput) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					...run,
				});
			const failed = await add({ status: "failed", error: "x" });
			const oldDone = await add({});
			const unsure = await add({
				finalState: { check: { secured: yes(0.6) } },
			});
			const running = await add({ status: "running" });
			// Two that differ by less than a millisecond, and one with the same time.
			const at = new Date(Date.now() - 60_000).toISOString().replace("Z", "");
			const close = [await add({}), await add({}), await add({})];
			for (const [index, id] of close.entries()) {
				await db.execute(
					sql`UPDATE agent_graph_runs SET started_at = ${`${at}${index === 2 ? "001" : "000"}`}::timestamp WHERE id = ${id}`,
				);
			}

			const ids = (lines: ResultLine[]) => lines.map((line) => line.runId);
			expect(ids(await walk(org.needsPerson))).toEqual([unsure, failed]);
			expect(ids(await walk(org.read))).toEqual([
				...close.reverse(),
				running,
				oldDone,
			]);
			expect((await org.read("&limit=1")).count).toBe(5);
		});
	});

	test("equal failures are one line, over pages too", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const [first, second] = [
				await org.addWorkflow(),
				await org.addWorkflow(),
			];
			const fail = async (workflow: string, error: string, more = {}) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					status: "failed",
					error,
					...more,
				});
			const refused = [
				await fail(first, "llm call failed (status=401) request 1"),
				await fail(first, "llm call failed (status=403) request 2"),
			];
			const timeout = await fail(first, "llm call failed (status=504)");
			const otherWorkflow = await fail(second, "llm call failed (status=401)");
			const otherStep = await fail(first, "llm call failed (status=401)", {
				steps: [{ nodeKey: "describe", stateDelta: { error: "x" } }],
			});
			refused.push(await fail(first, "llm call failed (status=401)"));

			const lines = await walk(org.needsPerson);
			expect(lines.map((line) => [line.runId, line.runCount])).toEqual([
				[refused[2], 3],
				[otherStep, 1],
				[otherWorkflow, 1],
				[timeout, 1],
			]);
			expect((await org.needsPerson("&limit=1")).count).toBe(4);

			// The list of runs shows exactly the runs of the line.
			const reason = encodeURIComponent(lines[0]?.reason ?? "");
			const query = `workflowId=${first}&reason=${reason}`;
			const { runs, nextCursor } = await org.runs(`${query}&limit=2`);
			const rest = await org.runs(`${query}&limit=2&cursor=${nextCursor}`);
			expect([...runs, ...rest.runs].map((run) => run.id)).toEqual(
				[...refused].reverse(),
			);
			expect(rest.nextCursor).toBeNull();
			expect((await org.runs(`${query}x`)).runs).toEqual([]);
		});
	});

	test("two uncertain answers stay two lines", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow([decision(["secured"])]);
			for (let index = 0; index < 2; index += 1) {
				await org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					finalState: { check: { secured: yes(0.6) } },
				});
			}
			expect((await org.needsPerson()).results).toHaveLength(2);
		});
	});

	test("after 14 days a run needs nobody, and stays in the list of runs", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const daysAgo = (days: number) =>
				new Date(Date.now() - days * 24 * 60 * 60 * 1000);
			const add = async (days: number) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					status: "failed",
					error: "x",
					startedAt: daysAgo(days),
				});
			const old = await add(14.01);
			const recent = await add(13.99);

			const { results, count } = await org.needsPerson();
			expect(results.map((line) => [line.runId, line.runCount])).toEqual([
				[recent, 1],
			]);
			expect(count).toBe(1);
			expect((await org.runs("")).runs.map((run) => run.id)).toEqual([
				recent,
				old,
			]);
		});
	});

	test("read starts at the given time", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const add = async (startedAt: string) =>
				org.addRun(workflow, {
					documentIds: [(await org.addDocument()).id],
					startedAt: new Date(startedAt),
				});
			await add("2026-12-23T23:59:59.999Z");
			const first = await add("2026-12-24T00:00:00.000Z");

			const { results, count } = await org.read(
				"&since=2026-12-24T00:00:00.000Z",
			);
			expect(results.map((line) => line.runId)).toEqual([first]);
			expect(count).toBe(1);
		});
	});

	test("only the latest run of a workflow on a picture counts", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			const [first, second, third] = [
				await org.addDocument(),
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
			await failed(first.id);
			const open = await failed(second.id);
			await org.addRun(workflow, { documentIds: [third.id] });
			const failedLater = await failed(third.id);
			const again = await org.addRun(workflow, { documentIds: [first.id] });

			const needsPerson = await org.needsPerson();
			expect(needsPerson.results).toMatchObject([
				{ runId: failedLater, runCount: 2 },
			]);
			const { runs } = await org.runs(
				`workflowId=${workflow}&reason=${encodeURIComponent(needsPerson.results[0]?.reason ?? "")}`,
			);
			expect(runs.map((run) => run.id)).toEqual([failedLater, open]);
			expect((await org.read()).results.map((line) => line.runId)).toEqual([
				again,
			]);
		});
	});

	test("a line has its picture, a name for it, and the number of documents", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const [named, random] = [
				await org.addDocument("dock-4-pallet"),
				await org.addDocument(),
			];
			const workflow = await org.addWorkflow();
			await org.addRun(workflow, { documentIds: [named.id, random.id] });
			await org.addRun(workflow, { documentIds: [random.id] });
			const [model] = await db
				.insert(schema.models)
				.values({ provider: "TEST", name: randomUUID(), type: "chat" })
				.returning();

			const before = (await org.read()).results;
			expect(before[1]).toMatchObject({
				document: {
					id: named.id,
					name: "dock-4-pallet.png",
					thumbnailUrl: `https://storage.test/${named.objectKey}`,
				},
				documentCount: 2,
			});
			expect(before[0]?.document?.name).toBeNull();

			await db.insert(schema.documentDescriptions).values({
				documentId: random.id,
				modelId: model.id,
				text: "A market stall in daylight.",
			});
			expect((await org.read()).results[0]?.document).toMatchObject({
				name: "A market stall in daylight.",
				description: "A market stall in daylight.",
			});
		});
	});

	test("a failure without a picture is shown, a read run without one is not", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const workflow = await org.addWorkflow();
			await org.addRun(workflow, { status: "failed", error: "x" });
			await org.addRun(workflow);
			await org.addRun(workflow, {
				initialState: { document_id: "not-an-id" },
			});

			expect((await org.needsPerson()).results).toMatchObject([
				{ document: null, documentCount: 0 },
			]);
			expect((await org.read()).count).toBe(0);
		});
	});

	test("the list of runs says what each run found, on which picture", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			const foreign = await (await seedOrganization(db)).addDocument();
			const document = await org.addDocument("dock-4-pallet");
			const workflow = await org.addWorkflow([decision(["load_secured"])]);
			const run = (probability: number, documentId: string) =>
				org.addRun(workflow, {
					documentIds: [documentId],
					finalState: { check: { load_secured: yes(probability) } },
				});
			await run(0.97, document.id);
			await run(0.58, document.id);
			await run(0.97, foreign.id);
			await org.addRun(workflow, { status: "failed", error: "x" });

			const { runs } = await org.runs("");
			expect(runs).toMatchObject([
				{ state: "failed", answer: null, document: null, documentCount: 0 },
				{ state: "done", document: null },
				{
					state: "needs_review",
					answer: "Yes",
					reason: "Load secured? Not sure, 58%",
				},
				{
					state: "done",
					answer: "Yes",
					question: "Load secured",
					reason: null,
					document: { id: document.id, name: "dock-4-pallet.png" },
					documentCount: 1,
				},
			]);
			expect(runs[0]?.reason).toBeString();
		});
	});

	test("only the organization's own runs and documents", async () => {
		await withRollback(async (db) => {
			const [mine, other] = [
				await seedOrganization(db),
				await seedOrganization(db),
			];
			const foreignDocument = await other.addDocument();
			const foreignWorkflow = await other.addWorkflow();
			await other.addRun(foreignWorkflow, {
				status: "failed",
				error: "x",
				documentIds: [foreignDocument.id],
			});
			// A caller can write any document into the state of its own run.
			const workflow = await mine.addWorkflow();
			await mine.addRun(workflow, {
				initialState: { document_id: foreignDocument.id },
			});
			const run = await mine.addRun(workflow, {
				status: "failed",
				error: "x",
				initialState: { document_id: foreignDocument.id },
			});

			const { results } = await mine.needsPerson();
			expect(results).toMatchObject([{ runId: run, document: null }]);
			expect((await mine.read()).count).toBe(0);
			expect(
				(
					await mine.runs(
						`workflowId=${foreignWorkflow}&reason=${encodeURIComponent(results[0]?.reason ?? "")}`,
					)
				).runs,
			).toEqual([]);
		});
	});

	test("refuses a request without a session, a membership or a good query", async () => {
		await withRollback(async (db) => {
			const org = await seedOrganization(db);
			await org.addRun(await org.addWorkflow());

			expect((await org.request("?list=read", false)).status).toBe(401);
			for (const query of [
				"",
				"?list=all",
				"?list=read&since=yesterday",
				"?list=read&since=2026-02-31T00:00:00Z",
				"?list=read&cursor=not-a-cursor",
				`?list=read&cursor=${randomUUID()}`,
				`?list=read&cursor=2026-02-31T00:00:00Z_${randomUUID()}`,
				"?list=read&cursor=2026-12-24T00:00:00Z_x",
				"?list=read&limit=0",
				"?list=read&limit=101",
				"?list=read&limit=abc",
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
