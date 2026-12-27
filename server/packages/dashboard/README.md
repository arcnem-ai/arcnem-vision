# Arcnem Vision Dashboard

React dashboard for managing projects, workflow keys, service keys, workflows, uploaded documents, grounded picture chat, and live run inspection.

## What this package does

Each section has its own address in the top bar. `/` is the overview, which opens projects and keys for now. Old `/?tab=` links still open their section.

- **Keys** (`/keys`): create projects, issue workflow keys bound to default workflows, and manage service keys for broader orchestration. A key opens in its own dialog with one Save.
- **Workflows** (`/workflows`): create/edit graph workflows with a visual canvas, browse reusable templates, generate draft graphs from a natural-language brief, and start a new workflow from any template.
- **Pictures** (`/pictures`): browse uploads with their latest answer, run semantic search from the top bar (`?q=`), ask grounded questions across the current collection, and upload directly from the dashboard.
- **One picture** (`/pictures/<id>`): the answer with its reason, the text read and the things found with their outlines, earlier answers, full text and segments. Run a workflow, publish the picture, or go to the next one.
- **Runs** (`/runs`): see each run with its picture and answer, open its steps, run a failed one again, and follow per-step state changes with realtime refresh.

The dashboard runs as a TanStack Start app and talks to the API server for data and mutations.

## The look

[docs/dashboard-look.md](../../../docs/dashboard-look.md) describes it. `styles.css` has every color, size and corner, and `src/components/ui` has the one button, input, dialog and so on. `src/look.test.ts` fails when a screen uses anything else.

## Local development

The recommended way to run the dashboard is via `tilt up` from the repository root — it starts all services including the dashboard with hot reload. See the [root README](../../../README.md#quickstart) for details.

To run the dashboard standalone:

```bash
cd server && bun i
cd server/packages/dashboard
cp .env.example .env
bun run dev
```

Dev server runs on `http://localhost:3001`.

## Required environment variables

`server/packages/dashboard/.env.example`:

- `API_URL`: the server-side API base URL used by dashboard loaders, mutations, and the auth/chat/realtime proxies

Dashboard chat, realtime, auth, and AI workflow draft generation all proxy through the API server now. Keep `server/packages/api/.env` configured for `DOCUMENT_CHAT_MODEL`, `WORKFLOW_DRAFT_MODEL`, the key of each provider they name (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`), `MCP_SERVER_URL`, `REDIS_URL`, and `API_DEBUG`.

## Workflow editor notes

- **New workflow** opens an empty one, one from a template, or **Generate with AI**, where operators describe a workflow and open an unsaved draft seeded from the live model and tool catalog.
- **From a template** opens a searchable picker. Operators can search by workflow name, node role, or tool, then clone a template into a new workflow canvas.
- Started workflows keep their source template provenance on `agent_graph_template_id` and `agent_graph_template_version_id`.
- The editor shows the latest run of a workflow on its nodes and follows it live. It asks `/api/dashboard/runs?workflowId=` for it
- Node types: `worker`, `supervisor`, `decision`, `condition`, `tool`
- Worker/supervisor nodes require an OpenAI, Anthropic, Google or OpenRouter chat model. **Add a model from OpenRouter** in the node inspector adds one by its ID, and the model select only lists OpenRouter models that can do what the node needs (images, tools, a forced tool call, structured output, reasoning). Run details show which model and host answered, with tokens and cost
- Decision nodes require a decision model (a model whose `config.decision_adapter` is a known adapter for its provider), an input key, an output key, an `input_mode` (`image_url`, `text` or `json`) and 1 to 400 questions; they cannot have tools. The model select only lists decision models, and run details show each decision step's answers with token usage and latency
- Workers can have multiple tools
- Tool nodes require exactly one tool and support input/output mapping
- Condition nodes require `true_target` / `false_target` routing and exactly two managed outgoing edges. Operators are `contains` and `equals` for text and `gt`, `gte`, `lt` and `lte` for numbers, which need a finite numeric `value`. Optional `source_path` reads a dot path inside the value at `source_key`, such as `sharp.probability`
- Graph validation enforces unique node keys, valid edges, valid supervisor membership, valid condition routing, and entry-to-`END` reachability

## Document operations notes

- Documents search is wired to `query` on `/api/dashboard/documents`
- Search blends lexical ranking with semantic description matches when `DOCUMENT_SEARCH_MODE=hybrid` and embeddings are available
- Search filters are pushed into the API/MCP scope so project, API key, and dashboard-upload filters rank within the requested slice
- Docs collection chat posts to the local `/api/documents/chat` proxy, which forwards to `/api/dashboard/documents/chat`
- The current chat launcher is organization-scoped and grounds answers in descriptions, OCR text, and related segmentation context
- Chat responses stream over Server-Sent Events and can attach source cards with project/API-key badges plus matched excerpts
- Dashboard uploads use `/api/dashboard/documents/uploads/presign` and `/api/dashboard/documents/uploads/ack`
- The page of a picture reads `/results`, `/findings`, `/ocr`, `/segmentations`, `/publication` and `/neighbors` below `/api/dashboard/documents/:id`; the gallery stays mounted behind it, so going back keeps its place
- The page of a picture queues any saved workflow with `/api/dashboard/documents/:id/run`

## Realtime notes

- The dashboard subscribes to the local `/api/realtime/dashboard` proxy, which forwards to `/api/dashboard/realtime`
- Pictures refresh on document creation, description updates, segmentation creation, and when a run starts or ends
- Runs refresh on run creation, step changes, and run completion

## Build

```bash
bun run build
```

For local Docker smoke tests, copy `server/packages/dashboard/.env.docker.example` to `.env.docker`; `make` reads the `.env.docker` file.
