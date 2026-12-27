<p align="center">
  <img src="arcnem-logo.svg" alt="Arcnem" width="120" />
</p>

<h1 align="center">Arcnem Vision</h1>

<p align="center">
  <strong>Teach machines to see. Let agents decide what to do about it.</strong>
</p>

<p align="center">
  <a href="https://deepwiki.com/arcnem-ai/arcnem-vision">
    <img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" />
  </a>
  <a href="https://railway.com/deploy/arcnem-vision">
    <img src="https://railway.com/button.svg" alt="Deploy on Railway" />
  </a>
</p>

<p align="center">
  <a href="README.ja.md">日本語</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="server/packages/site/">Docs Site</a>
</p>

---

Arcnem Vision is an open-source image analysis platform. It runs images through AI workflows you can change without a deploy, saves every result, and lets you inspect every run step by step.

Workflow API keys can upload images with org/project-scoped credentials that bind directly to a default workflow, operators can upload images from the dashboard, and every document can be routed through a customizable agent graph stored in Postgres and executed by Go services.

That core service is the product: a control plane for defining workflows, attaching them to workflow keys, running ad-hoc analyses from the dashboard, persisting OCR/descriptions/embeddings/segmentations, and inspecting every run with step-level state transitions.

## Core Service

- **Two ingestion paths**: workflow-key uploads for automated pipelines, plus dashboard uploads for ad-hoc operator review.
- **Configurable workflows**: graphs live in the database and can be created, edited, templated, cloned, and assigned without redeploying code.
- **Multiple analysis modes**: OCR, descriptions, image embeddings, description embeddings, prompt-based segmentation, semantic segmentation, similarity search, and grounded collection chat.
- **Mixed orchestration styles**: combine LLM workers, MCP tool nodes, supervisor routing, typed decision nodes, and deterministic condition nodes in the same graph.
- **Persistent run history**: track `agent_graph_runs` and `agent_graph_run_steps` with initial state, final state, per-step deltas, timing, and errors.
- **Operator-first dashboard**: manage projects, workflow keys, service keys, workflow templates, uploads, search, chat, and live run inspection from one UI.

## What You Can Customize

- **Worker nodes**: choose a model, prompt, input mode, and optional MCP tools.
- **Tool nodes**: call one MCP tool with configurable input/output mappings and literal constants.
- **Supervisor nodes**: route between specialist workers, cap iterations, and choose explicit finish targets.
- **Decision nodes**: ask typed questions about one state value (predicate, choice, or score) and get probabilities back as structured state. Runs on OpenAI, on Gemini Decision from Google, or on Jev from TypeSafe AI (image decisions with Jev are experimental). See the [decision nodes guide](server/packages/site/src/content/docs/guides/decision-nodes.md).
- **Condition nodes**: branch on extracted state with `contains` or `equals` rules, or compare a number with `gt`, `gte`, `lt`, or `lte`; `source_path` reads a field inside a structured value such as `sharp.probability`.
- **State reducers**: configure append vs overwrite behavior per state key.
- **Template library**: save reusable workflow versions, then start editable copies from them in the dashboard.
- **AI workflow drafting**: describe a pipeline in plain language and start from an unsaved graph generated from the live model and tool catalog.

## Analysis Modes

The seeded workflows show the kinds of pipelines this service is built for:

- **Document Processing Pipeline**: describe an image, save the description, embed the image and text, then find similar items.
- **Image Quality Review**: use a supervisor to route an upload to a good-image or bad-image specialist.
- **Document Segmentation Showcase**: derive a prompt from the image, run prompt-based segmentation, then summarize the segmented output.
- **Semantic Document Segmentation Showcase**: run semantic segmentation directly and describe the result.
- **OCR Keyword Condition Router**: extract OCR, branch deterministically on keywords, and save a summary.
- **OCR Review Supervisor**: extract OCR with confidence, route to domain specialists, and save a reviewed summary.
- **Image Quality Gate**: ask a decision model whether the image is sharp, then run OCR only when the probability is at least `0.8`.

Behind those workflows, the MCP layer currently exposes document description, document embedding, OCR, segmentation, description embedding, similarity search, scoped search, scoped browse, and grounded document-context reads.

## Tech Stack

| Layer | Tech | What it does |
| --- | --- | --- |
| **API** | Bun, Hono, better-auth, Inngest, Pino | Presigned upload flow, auth, orchestration triggers, realtime publishing |
| **Dashboard** | React 19, TanStack Router, Tailwind, shadcn/ui | Projects/API keys, workflow builder, docs view, chat, run inspection |
| **Agents** | Go, Gin, LangGraph, LangChain, inngestgo | Loads graph snapshots from DB, executes worker/tool/supervisor/decision/condition nodes |
| **MCP** | Go, MCP go-sdk, GORM | OCR, descriptions, embeddings, segmentation, retrieval, grounded reads |
| **Storage** | Postgres 18 + pgvector, S3-compatible storage, Redis | Documents, derived artifacts, vector indexes, sessions, realtime fan-out |

## Architecture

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

**Workflow-key flow**: a workflow-key client or external integration calls `/api/uploads/presign`, uploads to S3, then calls `/api/uploads/ack`. The API verifies the object, creates the document, and emits `document/process.upload`. The agents service then loads the document's bound workflow from the API key in the database and runs it.

**Dashboard flow**: an operator uploads an image to a project in **Pictures**. The dashboard path creates the document without binding it to an API key, and the operator can then queue any saved workflow against that document from the UI.

**Execution flow**: the agents service builds the graph from DB rows, runs LangGraph nodes, calls MCP tools as needed, and persists run records, step deltas, errors, OCR results, descriptions, embeddings, and segmentations back into Postgres.

## Screenshots

| Overview |
|---|
| ![Overview with what needs a person and what was read today](server/packages/site/public/dashboard-overview.png) |

| Projects & Keys | Graph Editor & Inspector |
|---|---|
| ![Projects and their keys](server/packages/site/public/dashboard-projects.png) | ![Workflow Canvas Editor and Inspector](server/packages/site/public/dashboard-workflow-editor.png) |

| Picture Search & Chat | Run Details |
|---|---|
| ![Picture search and chat](server/packages/site/public/dashboard-docs-chat.png) | ![Agent Run Details](server/packages/site/public/dashboard-run-detail.png) |

| Page of One Picture | AI Workflow Drafting |
|---|---|
| ![Page of one picture with its answer and outlines](server/packages/site/public/dashboard-docs-segmentation-detail.png) | ![AI Workflow Draft Generation](server/packages/site/public/dashboard-workflow-ai-draft.png) |

## Quickstart

### 1. Clone and configure

```bash
git clone https://github.com/arcnem-ai/arcnem-vision.git
cd arcnem-vision
```

Copy every `.env.example` to `.env`:

```bash
cp server/packages/api/.env.example server/packages/api/.env
cp server/packages/db/.env.example  server/packages/db/.env
cp server/packages/dashboard/.env.example server/packages/dashboard/.env
cp models/agents/.env.example       models/agents/.env
cp models/mcp/.env.example          models/mcp/.env
```

Add your provider keys:

- **[OpenAI API key](https://platform.openai.com/api-keys)** → `OPENAI_API_KEY` in `models/agents/.env`
- **Same OpenAI key (recommended)** → `OPENAI_API_KEY` in `server/packages/api/.env` for dashboard collection chat and AI workflow draft generation
- **[Anthropic API key](https://platform.claude.com/docs/en/manage-claude/api-keys) (optional)** → `ANTHROPIC_API_KEY` in `models/agents/.env` for Claude models in workflows, and in `server/packages/api/.env` for chat or drafting on Claude
- **[Gemini API key](https://aistudio.google.com/apikey) (optional)** → `GEMINI_API_KEY` in the same two files, for Gemini models in workflows, decision nodes, chat or drafting. For Gemini embeddings, set it in `models/mcp/.env` too. On the free tier, Google uses what you send to improve its products
- **[OpenRouter API key](https://openrouter.ai/settings/keys) (optional)** → `OPENROUTER_API_KEY` in the same two files, for models of many companies with one key. OpenRouter and the host it picks see your images; read [Where your images go](server/packages/site/src/content/docs/guides/model-providers.md#where-your-images-go) first
- **[TypeSafe API key](https://console.typesafe.ai) (optional)** → `TYPESAFE_API_KEY` in `models/agents/.env` for Jev in decision nodes
- **Same OpenAI key** → `OPENAI_API_KEY` in `models/mcp/.env` for semantic document search (MCP, the service API and collection chat)
- **[Replicate API token](https://replicate.com/account/api-tokens)** → `REPLICATE_API_TOKEN` in `models/mcp/.env`

`DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` in `server/packages/api/.env` choose the chat and drafting models, for example `ANTHROPIC/claude-opus-5-6`, `GOOGLE/gemini-helium` or `OPENROUTER/mistralai/mistral-5-flash`. See [Model Providers](server/packages/site/src/content/docs/guides/model-providers.md) for what each provider can run and how to run with only an Anthropic or a Google key.

`models/agents/.env` also sets `AGENTS_ORG_CONCURRENCY_LIMIT` (default `4` in the example), the number of graph runs one organization can execute at the same time. Runs over the limit wait in the queue and start when a slot frees; nothing is dropped. The agents refuse to start without it.

Everything else is wired for local development, including a development-only `WEBHOOK_SECRET_ENCRYPTION_KEY` that the API and seed share and a development-only `MCP_INTERNAL_TOKEN` that the API, the agents and the MCP service share. Deployments must generate their own, with `openssl rand -base64 32` and `openssl rand -hex 32`. Postgres, Redis, and S3-compatible storage come from `docker-compose.yaml`.

### 2. Start the stack

```bash
tilt up
```

Tilt starts the whole repository, including the dashboard, API, agents, MCP server, Inngest, and docs site. If you're evaluating the core service, your first stop should be the dashboard on `http://localhost:3001`.

### 3. Seed the database

In the Tilt UI, trigger **seed-database**.

The seed creates:

- a demo organization, project, workflow keys, service keys, and API keys
- reusable workflow templates and editable workflows
- sample documents for the document, OCR, quality-review, and segmentation paths
- example OCR results, descriptions, embeddings, segmentations, and run history
- a local debug dashboard session

Because `server/packages/api/.env.example` enables `API_DEBUG=true`, the dashboard can auto-bootstrap into the seeded local session after seeding.

### 4. Explore the core service

1. Open `http://localhost:3001`.
2. In **Keys**, inspect seeded workflow keys, service keys, and their attached workflows.
3. In **Workflows**, click **New workflow** to start from a template or from a short brief with **Generate with AI**, or click **Edit** to see how a graph is composed.
4. In **Pictures**, inspect seeded documents or upload a new one from the dashboard.
5. In **Runs**, open a run to inspect its steps, first state, final state, and errors.
6. Open `http://localhost:3000/api/openapi.json` to inspect the generated service API spec.

### 5. Test automated workflow-key ingestion

Use a workflow API key to exercise the automated path:

```bash
# 1. Ask the API for a presigned upload URL
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345}'

# 2. Upload directly to storage
curl -X PUT "${UPLOAD_URL}" -H "Content-Type: image/png" --data-binary @photo.png

# 3. Acknowledge the upload
curl -X POST http://localhost:3000/api/uploads/ack \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"objectKey":"uploads/.../photo.png"}'
```

For workflow-key uploads, step 3 verifies the object, creates the document, and enqueues `document/process.upload` for the key's bound workflow.

## Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/arcnem-vision)

The Railway template runs the whole service in one project: the API, dashboard, agents and tools, Postgres with pgvector, Redis, and a self-hosted Inngest server. Bring an S3-compatible bucket, such as Cloudflare R2, and your provider keys: OpenAI and Replicate for the starter workflow, Anthropic if you want Claude models, Google if you want Gemini models, and OpenRouter if you want models through it. The first deploy creates your owner account, organization and a starter workflow from `BOOTSTRAP_OWNER_EMAIL` and `BOOTSTRAP_ORGANIZATION_NAME`; later deploys skip that step and do not need them. See the [Deploy on Railway guide](server/packages/site/src/content/docs/guides/deploy-railway.md) for the bucket setup and first sign-in.

## Requirements

- Docker + Docker Compose
- Bun
- Go 1.27+
- CompileDaemon (`go install github.com/githubnemo/CompileDaemon@latest`)
- Tilt

## Repository Layout

```text
arcnem-vision/
├── server/                 Bun workspace
│   ├── packages/api/       Upload/auth routes, dashboard APIs, Inngest triggers
│   ├── packages/db/        Drizzle schema, migrations, seed data, templates
│   ├── packages/dashboard/ React control plane for operators
│   ├── packages/shared/    Shared contracts, authorization and env helpers
│   └── packages/site/      Documentation site
└── models/                 Go workspace
    ├── agents/             Workflow loader, LangGraph execution, run tracker
    ├── mcp/                OCR, embeddings, descriptions, segmentation, retrieval
    ├── db/                 GORM model generation
    └── shared/             Shared env, S3, realtime utilities
```

## Documentation

| Doc | What's in it |
| --- | --- |
| [server/packages/site/](server/packages/site/) | Docs site for onboarding, architecture, guides, and API examples |
| [server/packages/site/src/content/docs/architecture.md](server/packages/site/src/content/docs/architecture.md) | Service architecture, ingestion paths, workflow model, persistence |
| [server/packages/site/src/content/docs/guides/dashboard-workflow-editor.md](server/packages/site/src/content/docs/guides/dashboard-workflow-editor.md) | Dashboard operations, workflow canvas, pictures, runs |
| [docs/dashboard-look.md](docs/dashboard-look.md) | The look of the dashboard: colors, type, spacing, corners, icons, and the rules for new screens |
| [server/packages/site/src/content/docs/reference/api.md](server/packages/site/src/content/docs/reference/api.md) | Workflow-key ingestion, dashboard uploads, run queueing, realtime feed |

## Testing

Use the CI-safe suites for the default feedback loop:

- `cd server && bun test`
- `cd models/agents && go test ./...`

For the fuller local service API flow, run:

```sh
make live-service-test
```

That command is the full local entrypoint. It brings up infra, migrates and
seeds the database, starts the required services, verifies health, then uploads
a real image, acknowledges it, executes the selected workflow, polls for
completion, and verifies the document can be published.

It reuses the existing `.env.docker` files for secrets and service config, but
it overrides the infra endpoints at runtime so the probe runs against a
separate local Postgres, Redis, and storage stack instead of your normal dev
state. The publish step opens the public address without a key, checks that the
storage refuses an address without a signature, and checks that taking the
document back closes the public address.

Use `make live-service-stack-down` afterward if you want to stop the stack that
the live test started and remove its isolated volumes.

## Service API

The service API is the project-scoped orchestration surface for service integrations and other non-dashboard clients.

- `GET /api/service/workflows` lists available workflows for the API key's organization.
- `POST /api/service/uploads/presign` declares upload intent, including visibility.
- `POST /api/service/uploads/ack` verifies the object and creates the document.
- `POST /api/service/workflow-executions` queues a workflow against explicit document ids or a scoped selection.
- `GET /api/service/workflow-executions/:id` reads execution state.
- `POST /api/service/webhook-endpoints` registers an endpoint for signed `workflow.completed` / `workflow.failed` events, so clients need not poll. The routes under `/api/service/webhook-deliveries` list delivery history and resend deliveries. See the [webhooks guide](server/packages/site/src/content/docs/guides/workflow-webhooks.md).
- `GET /api/service/documents` and `POST /api/service/documents/visibility` cover document inspection and publishing.
- `POST /api/service/documents/search` searches an explicit document allowlist within the service key's project.
- `GET /api/openapi.json` serves the generated OpenAPI spec for this surface.

Upload acknowledgement and workflow execution accept an optional `idempotencyKey`. Repeating the same request with
the same service key returns the original document or execution. Reusing that key with different input returns `409`.

## OAuth MCP

Connect an external agent to `/api/mcp` on the API host to discover projects, edit workflow graphs, run experiments, and inspect documents and execution results. Browser-based OAuth consent grants separate read, write, and execution permissions. The client must support CIMD and OAuth with PKCE.

See the [OAuth MCP guide](server/packages/site/src/content/docs/guides/oauth-mcp.md) for the 18 tools (including webhook management), connection setup, revision checks, experiment loop, and revocation.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contributor workflow. If you use AI coding agents, also read [AGENTS.md](AGENTS.md).

Release notes and known limitations are in [CHANGELOG.md](CHANGELOG.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

---

<p align="center">
  Built by <a href="https://arcnem.ai">Arcnem AI</a> in Tokyo.
</p>
