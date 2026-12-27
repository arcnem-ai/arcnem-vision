---
title: Architecture
description: How ingestion, workflow execution, MCP-backed analysis, and run tracking fit together.
---

Arcnem Vision is built around a server-side workflow engine for image analysis. Images enter through workflow API keys or the dashboard, workflows are loaded from database state, agents call MCP tools to analyze the image, and the dashboard exposes the resulting documents, artifacts, and run traces.

## System Diagram

```text
┌──────────────────────┐          ┌──────────────────────────┐
│ Workflow Key Client  │──x-api-key upload flow────────────▶│
└──────────────────────┘          │        Hono API          │
                                  │   presign / ack / auth   │
┌──────────────────────┐          │                          │
│ Dashboard Operators  │──session-based uploads / queue────▶│
└──────────┬───────────┘          └─────────────┬────────────┘
           │                                    │
           │ search, chat, runs, config         │ enqueue
           ▼                                    ▼
     ┌──────────────┐                    ┌──────────────┐
     │  Dashboard   │◀──realtime SSE────▶│    Inngest    │
     │  Control UI  │                    └──────┬───────┘
     └──────┬───────┘                           │
            │                                    ▼
            │                            ┌──────────────┐
            └──────────────▶ Postgres ◀──│  Go Agents    │
                           + pgvector    │  LangGraph    │
                                         └──────┬───────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │  MCP Server   │
                                         │ OCR / desc /  │
                                         │ embed / seg / │
                                         │ retrieval     │
                                         └──────────────┘
```

## Two Ingestion Paths

### Workflow / API-key ingestion

Workflow API keys are scoped to an organization and project, and each one binds directly to a default workflow. A client or external integration:

1. calls `/api/uploads/presign`
2. uploads directly to S3-compatible storage
3. calls `/api/uploads/ack`

That acknowledgement verifies the uploaded object, creates the document record, and emits `document/process.upload`. The agents service then loads the workflow key's bound workflow and executes it.

### Dashboard ingestion

The dashboard provides a separate operator path:

1. upload an image into a selected project
2. create a document record without attaching it to an API key
3. queue any saved workflow against that document

This is useful for one-off review, experimentation, reruns, and comparing workflows against the same image.

## Workflows Are Database State

The workflow engine is defined in Postgres:

- `agent_graphs`: saved workflows
- `agent_graph_templates` and `agent_graph_template_versions`: reusable, versioned templates
- `agent_graph_nodes`: node definitions
- `agent_graph_node_tools`: tool assignments
- `agent_graph_edges`: explicit graph edges

The dashboard edits those records directly through the workflow canvas. The agents service loads a graph snapshot at runtime and builds a LangGraph state machine from it.

Five node types are supported:

- **worker**: LLM-driven specialist with model settings, prompts, and optional MCP tools
- **tool**: single MCP tool call with input/output mappings
- **supervisor**: LLM router that coordinates a set of worker members
- **decision**: asks typed questions (predicate, choice, or score) about one state value through a decision model and writes probabilities to state
- **condition**: deterministic branch using `contains` or `equals`, or a numeric `gt`, `gte`, `lt`, or `lte` comparison, optionally on a field inside a structured value (`source_path`)

### Decision nodes and the Decider contract

A decision node reads the value at its `input_key` as an image URL, text, or JSON (`config.input_mode`) and sends it with its questions to a decision model. The answers land at `output_key` as an object keyed by question name, and a provenance record lands at `__decision:<node_key>` with the provider, model, adapter, questions, token usage, and latency. The provenance never holds the input. Both keys appear in the step's state delta and in the run's final state. A refusal or an answer that does not fit a question fails the node and the run.

Graph code does not call a provider directly. It calls the `Decider` interface in `models/agents/clients/decider.go`:

```go
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error)
}
```

The model record's `config.decision_adapter` picks the adapter, and there is no fallback. `openai_decisions` calls OpenAI's `POST /v1/decisions` with `gpt-6-luna`, `google_decisions` calls Google's `POST /v1beta/decisions` with `gemini-decision-2`, and `typesafe_systemone` calls TypeSafe's `POST /v1/systemone` with `jev-1.16.0`. Every adapter's result goes through the same checks before it reaches state. Worker and supervisor nodes need OpenAI, Anthropic, Google or OpenRouter chat models; decision nodes need a model whose adapter is known for its provider. See [Decision Nodes](/guides/decision-nodes/) for question types, routing, and adding an adapter.

The MCP tools follow the same rule for image models. `models/mcp/inference` has one contract per job, and the model record's config names the adapter:

| Job | Contract | Config key | Adapters |
|---|---|---|---|
| Segmentation | `Segmenter` | `segmentation_adapter` | `replicate_segmentation`, `replicate_sam3` |
| OCR | `TextReader` | `text_reader_adapter` | `replicate_deepseek_markdown`, `replicate_dots_confidence` |
| Image and description embeddings | `Embedder` | `embedding_adapter` | `replicate_clip`, `google_embedding` |

Each adapter belongs to one provider. An unknown adapter or a model of another provider fails before any image is sent.

Each call of an image model leaves one row in `model_inference_calls`, whether it works or fails: the model, job, document, run and step, the host's request ID, the number of attempts, the time, and what the host bills if that is known. It never holds the image, a link, a key or the result. A call that got the stored result of an earlier one runs no model and leaves no row.

Two optional keys in the model record's config apply to every adapter:

- `timeout_seconds` (1 to 420) limits the whole call at the host, with its waits and repeats. The default is 180, and 90 for the embedding adapters. Replicate gets the same limit, so it stops a job that nobody waits for any more.
- `price`, such as `{ "usd": 0.001, "per": "second" }`, fills `cost_usd` with an estimate. `per` is what the host bills: `second` for Replicate, and `image_token` or `text_token` for Google. A list holds several prices. Without it the column stays empty.

A request to the host is tried up to three times. A job is only submitted again when the host surely did not take it: it could not be reached, or it answered 429, 500 or 503. After a lost connection, a 502 or a 504 the job may already run, so the call fails and is not paid for twice. Asking for the status of a running job is repeated after every short failure.

State reducers can also be defined in the graph schema so keys append or overwrite predictably during execution.

## External Agents through OAuth MCP

The Bun API exposes `/api/mcp` for authenticated external agents. Its tools read project data and edit or execute workflow graphs through shared domain operations. OAuth permissions and current organization membership constrain access. The Go MCP service provides the internal analysis tools used during execution. See [OAuth MCP](/guides/oauth-mcp/) for connection and experiment steps.

## MCP-Backed Analysis

The MCP service is the analysis layer behind both workflows and dashboard chat. The current server registers tools for:

- creating document descriptions
- creating image embeddings
- creating OCR results
- creating segmentations
- creating description embeddings
- finding similar documents
- finding similar descriptions
- searching documents in scope
- browsing documents in scope
- reading grounded document context

Those tools power the seeded showcase workflows:

- `Document Processing Pipeline`
- `Image Quality Review`
- `Document Segmentation Showcase`
- `Semantic Document Segmentation Showcase`
- `OCR Keyword Condition Router`
- `OCR Review Supervisor`
- `Image Quality Gate`

## Persistence Model

The system persists both source documents and derived artifacts:

- `documents`: uploaded and derived image files
- `document_descriptions`: saved textual descriptions
- `document_embeddings`: image embeddings, one per model
- `document_description_embeddings`: text embeddings, one per model
- `document_ocr_results`: OCR text plus metadata and raw result payloads, and what was read with its place in the picture
- `document_segmentations`: segmentation metadata plus links to derived segmented documents, and what was found with its place in the picture
- `model_inference_calls`: one row per call of an image model, with its time, attempts and status

This matters because the platform is not just "run a model and throw away the result." It builds a persistent corpus that can be searched, inspected, and reused in later workflows.

## Run Tracking And State Visibility

Every execution is tracked in:

- `agent_graph_runs`
- `agent_graph_run_steps`

The run tracker records:

- initial state
- final state
- per-step state deltas
- start and finish times
- errors

The dashboard subscribes to realtime events over Server-Sent Events so operators see document creation, OCR creation, description updates, segmentation creation, run creation, run step changes, and run completion as they happen.

### Per-organization concurrency

Each organization has one budget of concurrently executing graph-run steps, set by `AGENTS_ORG_CONCURRENCY_LIMIT` on the agents. Upload processing (`document/process.upload`) and explicit executions (`workflow/execute`) share it: both Inngest functions register the same step concurrency key, `"org:" + event.data.organization_id`, with environment scope. A graph executes inside one `run-graph` step, so the limit bounds how many graphs an organization executes at once; the short load and finalize steps also hold a slot while they execute. Presigned document URLs (valid for 15 minutes) are made inside `run-graph`, after the slot is acquired, so a run that waited still gets URLs that have not expired. Work over the limit waits in the Inngest queue, so one busy organization cannot slow the others down.

A service execution is stored as `queued` until its `run-graph` step starts, then becomes `running`. The dashboard run history shows `queued` runs. The service API and MCP tools report a waiting run as `running`, so clients that poll until the status is no longer `running` keep working. An upload that waits has no run row until its graph starts.

### How a run ends

- **Time limit.** A run works for at most 30 minutes, counted from the first start of its graph and across repeats. Then it is marked `failed`.
- **Cannot be built.** When the agents cannot build the graph, for example because the key of a model's provider is not set, the run is marked `failed` with the reason and no node runs. It is not repeated.
- **Limits inside a run.** One execution of a node may take 15 minutes, a supervisor's routing 60 seconds (`timeout_seconds` changes it) and a member worker 2 minutes. A tool call may take 10 minutes. A run may work through 200 nodes, so a loop without a way out ends with an error; the turns of a supervisor and its members have their own limit, `max_iterations` (at most 25), which also limits the tool calls of each worker.
- **Pictures.** A node opens only the pictures of its run's documents, at an address that the agents sign themselves. A picture may have up to 50 megapixels, and each service decodes one at a time.
- **Short outages.** A call to a model provider, to the MCP service or for an image is tried up to three times, with waits of about 2 and 8 seconds. This covers a lost connection, a 5xx, a 529 and a rate limit (429). If the service asks for a wait, for example with `Retry-After`, the repeat comes after that wait. If that is more than two minutes or more than the node has left, or if the provider says that the quota is used up, the node fails at once.
- **Repeats.** Inngest repeats a step that failed or lost its agents process up to two times. A repeat of `run-graph` continues the same run: nodes that finished give their recorded result, and only the node that was cut off calls its model or tool again. OCR and segmentation write once per step: if the tool had already stored its result, the repeat gets that result and the model does not run again.
- **Failed for good.** When the repeats are used up, the run is marked `failed` and its webhook is sent. If the agents died in every attempt, the `close-failed-run` function does this.
- **Reason.** When a provider caused the failure, the run also stores why (`key_refused`, `no_credit`, `model_missing` or `provider_down`), the provider and the name of the key's setting. `models/shared/providers` is the one place that reads this from a provider's answer. The MCP service sends it to the agents in the `_meta` of a failed tool call.
- **Sweeper.** Every 10 minutes the `fail-stale-runs` function closes runs that nothing can finish: `queued` for more than 2 hours, or `running` for more than 2 hours since the graph started. A closed run sends its webhook once, and its event does no work if it arrives later.
- **Unconfirmed uploads.** Every hour the `delete-unconfirmed-uploads` function deletes uploads that were not acknowledged within 24 hours, with their files.

## Retrieval And Grounded Chat

The dashboard's **Pictures** section sits on top of the persisted corpus:

- semantic search uses stored embeddings and their vector indexes; an organization, project or selection of up to 5,000 documents is compared exactly
- text search uses stored search columns of the descriptions and OCR results, joined with the file name, object key, project name and key name
- a description is embedded when it is saved, and a search embeds at most 64 older descriptions that have no embedding yet
- lexical fallback is available when no semantic seed exists
- grounded collection chat reads document descriptions, OCR text, and related segmentation context

Because the chat layer reads from stored artifacts rather than ephemeral agent state, it works as an operator-facing retrieval surface for the whole collection.

## Dashboard As Control Plane

The dashboard is the main operating surface for the platform:

- create projects and API keys
- issue or rotate API keys
- bind workflows to workflow keys
- build workflows and templates
- upload ad-hoc documents
- inspect OCR and segmentation outputs
- search and chat across the collection
- inspect live and historical runs

## Repository Layout

```text
arcnem-vision/
├── server/                 Bun workspace
│   ├── packages/api/       Upload/auth routes, dashboard APIs, Inngest triggers
│   ├── packages/db/        Drizzle schema, migrations, templates, seed data
│   ├── packages/dashboard/ React operator UI
│   └── packages/shared/    Shared env helpers
└── models/                 Go workspace
    ├── agents/             Graph loader, execution, run tracker
    ├── mcp/                MCP tool server
    ├── db/                 GORM model generation
    └── shared/             Shared runtime utilities
```

## Service Ports

| Service | Host Port | Container Port |
| --- | --- | --- |
| Postgres | 5480 | 5432 |
| Redis | 6381 | 6379 |
| API | 3000 | — |
| Dashboard | 3001 | — |
| Agents | 3020 | — |
| MCP | 3021 | — |
