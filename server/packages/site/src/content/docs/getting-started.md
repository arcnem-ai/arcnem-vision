---
title: Getting Started
description: Run the core services locally and exercise image workflows from the dashboard or workflow API keys.
---

:::tip[Start with the core service]
Use the dashboard and upload API to explore Arcnem Vision. The core loop is: ingest an image, run a workflow, inspect the results, and review the run trace.
:::

## Prerequisites

- Docker + Docker Compose
- Bun
- Go 1.27+ (agents, MCP)
- CompileDaemon (`go install github.com/githubnemo/CompileDaemon@latest`)
- Tilt


## 1. Clone and configure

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
- **[OpenRouter API key](https://openrouter.ai/settings/keys) (optional)** → `OPENROUTER_API_KEY` in the same two files, for models of many companies with one key. OpenRouter and the host it picks see your images; read [Where your images go](/guides/model-providers/#where-your-images-go) first
- **[TypeSafe API key](https://console.typesafe.ai) (optional)** → `TYPESAFE_API_KEY` in `models/agents/.env` for Jev in decision nodes
- **Same OpenAI key** → `OPENAI_API_KEY` in `models/mcp/.env` for semantic document search (MCP, the service API and collection chat)
- **[Replicate API token](https://replicate.com/account/api-tokens)** → `REPLICATE_API_TOKEN` in `models/mcp/.env`

`DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` in `server/packages/api/.env` choose the chat and drafting models, for example `ANTHROPIC/claude-opus-5-6`, `GOOGLE/gemini-helium` or `OPENROUTER/mistralai/mistral-5-flash`. See [Model Providers](/guides/model-providers/) for what each provider can run and how to run with only an Anthropic or a Google key.

Everything else is already configured for local development. Postgres, Redis, and S3-compatible storage come from `docker-compose.yaml`.

## 2. Start everything

```bash
tilt up
```

Tilt installs dependencies, starts infrastructure, runs migrations, and launches the API, dashboard, agents, MCP server, Inngest, and docs site. Open the Tilt UI at `http://localhost:10350` for logs and manual resources like seed and introspection.

## 3. Seed the database

In the Tilt UI, trigger **seed-database**.

The seed creates:

- a demo organization, project, workflow keys, service keys, and API keys
- editable workflows and reusable workflow templates
- sample images for the description, OCR, quality-review, and segmentation paths
- stored OCR results, descriptions, embeddings, segmentations, and example run history
- a local debug dashboard session

Because `server/packages/api/.env.example` enables `API_DEBUG=true`, the dashboard can bootstrap into the seeded local session after seeding. Debug mode is local-only: the API refuses to start with it enabled unless `BETTER_AUTH_BASE_URL` is a local `http://` URL.

## 4. Walk the core product

1. Open the dashboard at `http://localhost:3001`.
2. In **Keys**, inspect seeded workflow keys, service keys, and their attached workflows.
3. In **Workflows**, click **New workflow** to start from a template or with **Generate with AI**, or click **Edit** to open a graph in the canvas.
4. In **Pictures**, inspect seeded documents or upload a new one from the dashboard.
5. In **Runs**, open a run and inspect its steps, first state, final state, timing, and errors.

## 5. Exercise the two ingestion paths

### Workflow / API-key path

Use a workflow API key to run the automated flow:

```bash
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345}'
```

Then upload to the returned S3 URL and call `/api/uploads/ack`. That acknowledgement verifies the object, creates the document, and queues `document/process.upload` for the workflow key's bound workflow.

### Dashboard path

In **Pictures**:

1. Click **Add pictures** and choose one or more images.
2. Choose the project, and under **Read with** the workflow that reads them.
3. Click **Add and read**.
4. Open a picture to see its result. **Run again** repeats the workflow, and the menu beside it runs another one.

This path is useful for ad-hoc analysis, reruns, and operator-driven evaluation because the document is not tied to a workflow key by default.

## Health checks

```text
GET http://localhost:3000/health   # API
GET http://localhost:3020/health   # Agents
GET http://localhost:3021/health   # MCP
```

## S3 config details

Default local dev uses the `storage` service of `docker-compose.yaml`, a [Versity S3 Gateway](https://github.com/versity/versitygw). The `.env.example` files ship with working defaults:

- `S3_ACCESS_KEY_ID=storageadmin`
- `S3_SECRET_ACCESS_KEY=storageadmin`
- `S3_BUCKET=arcnem-vision`
- `S3_ENDPOINT=http://localhost:9000`
- `S3_REGION=auto`
- `S3_USE_PATH_STYLE=true`

For hosted storage, substitute your AWS S3, Cloudflare R2, Railway Object Storage, or Backblaze B2 credentials.

- Set `S3_USE_PATH_STYLE` explicitly for your provider.
- Cloudflare R2 commonly needs `S3_REGION=auto` and `S3_USE_PATH_STYLE=false`.
- When the dashboard uploads directly from the browser to storage, some providers such as R2 also need bucket CORS configured to allow your dashboard origin and `PUT` requests.
