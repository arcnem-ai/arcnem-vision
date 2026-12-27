# Repository Guidelines

This is the canonical guidance for coding agents. `CLAUDE.md` points here. Human contributors should start with [README.md](README.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Product and architecture

The API, configurable agent graphs, and operator dashboard are the core service.

- `server/packages/api/src/`: Hono routes and middleware for authentication, uploads, documents, service execution, dashboard operations, and realtime events.
- `server/packages/dashboard/`: React/TanStack Start dashboard. Keep domain logic in the API; the dashboard proxies auth, chat, and realtime and renders API-owned state. Read `docs/dashboard-look.md` before you change a screen.
- `server/packages/db/src/schema/`: canonical Drizzle schema (`authSchema.ts`, `oauthSchema.ts`, `projectSchema.ts`, `agentGraphSchemas.ts`, `inferenceSchema.ts`, `webhookSchema.ts`, and `relationships.ts`). Migrations live in `server/packages/db/src/migrations/`.
- `server/packages/shared/src/`: shared contracts, authorization helpers, workflow normalization, and environment access through `createEnvVarGetter`.
- `models/agents/`: Gin/Inngest handlers, graph loading, LangGraph execution, and run tracking.
- `models/mcp/`: internal Go MCP tools for OCR, descriptions, embeddings, segmentation, scoped search/browse, and grounded document reads. Image models run behind the contracts in `inference/`, and the model row's config names the adapter. Each call returns a `CallInfo`, and the tool stores it with `recordModelCall`, also when the call failed. Never submit a job again that a host may have accepted. Callers send `MCP_INTERNAL_TOKEN` and sign the organization of each call (`models/shared/internalauth/`, `server/packages/api/src/clients/internalMcpAuth.ts`); a tool takes the organization only from there and loads a document with `findDocument`.
- `models/db/`: GORM introspection in `cmd/introspect/`; generated models in `gen/models/`, only for the tables in its `tables` list. CI fails when they do not match the migrations. `client/` opens the database for both services. GORM opens no transaction for a single write there, so statements that belong together need `Transaction`.
- `models/shared/`: shared Go environment, storage, retry, and realtime helpers. Calls to other services repeat by the rules in `retry/`. `pgtrips/` counts database round trips in tests. A module that imports a package newer than the published `shared` needs the `replace` line that `models/agents/go.mod` and `models/mcp/go.mod` have, or `go mod tidy` fails. `models/go.work` lists the Go modules.
- `server/packages/site/`: documentation site. `docker-compose.yaml`, `Tiltfile`, and `Makefile` define local orchestration.

Workflow-key ingestion follows presign, upload to S3, and acknowledgement. A link writes only under `incoming/`; acknowledgement copies the object to its object key, verifies it and emits an Inngest event. The agents delete what was not acknowledged within a day. The bucket has no public access: `GET /api/public/documents/:id` is the only public address of a published picture and checks its visibility on every request. Agents open a picture only at an address that `clients.SignRunImage` signs. Go agents load the graph, invoke workers/tools, and persist results and run history. Dashboard operators can upload documents and select workflows independently. The service API provides scoped uploads, explicit execution, status, search, and publication.

Graphs use template/version and instance records. Worker, tool, supervisor, decision, and condition nodes have distinct model/tool/routing requirements. Preserve graph validation and provenance; execution history lives in `agent_graph_runs` and `agent_graph_run_steps`.

## Authorization and data

- Better Auth provides dashboard sessions and API keys. Workflow keys bind to one graph; service keys remain project-scoped orchestration credentials. Preserve organization/project checks in shared domain operations.
- API keys are stored as SHA-256 hashes. Never log raw keys, session tokens, provider credentials, or signed URLs.
- Wrap the error of a download with `s3.DownloadError` from `models/shared/s3`, which names the host and not the link. Stored run state and step output keep storage links without their signature; a repeated run signs them again.
- Drizzle owns schema changes; regenerate Go database bindings after applying a migration to the intended local database. Do not hand-edit generated bindings.
- Use UUIDv7 for new primary keys. Keep embedding dimensions consistent with model metadata and vector indexes; CLIP and Gemini embeddings use 768 dimensions with HNSW cosine indexes. Compare only vectors of one model.
- Keep application-domain values such as `kind`, `status`, and `visibility` as text in the database and validate allowed values in application code, not enum-style database check constraints.
- Text search reads the generated columns `search_english` and `search_simple` of descriptions and OCR results. Postgres writes them, so the generated Go models leave them out.
- Generate a migration again instead of renaming it: Drizzle silently skips one whose time in `_journal.json` is not newer than the last applied one.
- Seeds are for disposable local data. `db:seed` refuses a database that is not local unless `SEED_ALLOW_REMOTE_DATABASE=true`. Do not run seeds or destructive test setup against a shared or production database.
- `server/packages/db/src/workflow-definitions.ts` is the one definition of every example workflow. The local seed creates all of them; the bootstrap adds the ones that are missing, with their fixed IDs, and never changes an existing one. A changed definition therefore does not reach a workflow that already exists.

## Development

Use the Bun version pinned in `server/package.json` and the Go version in `models/go.work`. Docker/Compose, Tilt, and CompileDaemon support the full stack. Copy each service's `.env.example` to `.env`, or `.env.docker.example` to `.env.docker` for Makefile Docker workflows. Local Compose provides Postgres, Redis, and S3-compatible storage; a hosted one is also supported.

| Task | Command from repository root |
| --- | --- |
| Full stack | `tilt up` |
| Local infrastructure | `docker compose up -d postgres redis storage` |
| Install server dependencies | `cd server && bun install --frozen-lockfile` |
| API | `cd server/packages/api && bun run dev` |
| Dashboard | `cd server/packages/dashboard && bun run dev` |
| Dashboard build | `cd server/packages/dashboard && bun run build` |
| Generate migrations | `cd server/packages/db && bun run db:generate` |
| Apply migrations | `cd server/packages/db && bun run db:migrate` |
| Seed disposable local data | `cd server/packages/db && bun run db:seed` |
| Regenerate Go bindings | `cd models/db && go run ./cmd/introspect` |
| Check before a hand-in | `scripts/check` |
| Go services individually | `cd models/agents && go run .` or `cd models/mcp && go run .` |

Default host ports are Postgres `5480`, Redis `6381`, storage `9000`, API `3000`, dashboard `3001`, agents `3020`, and MCP `3021`. Tilt's UI is normally on `10350`. Keep examples and callers aligned when changing these defaults.

Each API, dashboard, database, agents, MCP, and introspection service reads its own environment file. Use one canonical variable per setting; do not add alias fallbacks or silently default critical configuration. The dashboard's server-side API URL and the API's storage, auth, Redis, model, and MCP settings are separate concerns.

## Style and verification

- Run `scripts/check` before a hand-in. It runs what `.github/workflows/tests.yml` runs, needs only Docker, Bun and Go, and starts and removes its own Postgres and Redis. The workflow calls the same parts by name (`scripts/check lint`), so change a check in the script; a new part or another service image goes in both, and `server/scripts/repository.test.ts` fails when they differ.
- TypeScript uses `server/biome.json`: tabs, double quotes, and organized imports. Run `cd server && bun run lint` and `bun run typecheck`.
- Prefer canonical Tailwind utilities, including v4 variable syntax such as `text-(--ink)`.
- Go uses `gofmt`, lowercase package names, and feature-oriented packages.
- Run `cd server && bun test` for deterministic TypeScript tests, including service contracts, authorization, and OpenAPI generation. Run `go test ./...` in each affected Go module; CI covers agents, db, MCP, and shared in one job, and builds the images only on pull requests that change a Dockerfile or a dependency file (`.github/workflows/images.yml`). Database-backed tests run when `TEST_DATABASE_URL` points at a disposable, migrated pgvector database, Redis-backed tests when `TEST_REDIS_URL` points at a disposable Redis, and the agents' per-organization concurrency test when `TEST_INNGEST_DEV_URL` points at a local Inngest dev server (with Inngest in Docker, set `TEST_INNGEST_SERVE_HOST=host.docker.internal`); never point any of them at shared data. `TEST_GEMINI_KEY` runs two real embeddings at Google, for less than $0.001.
- For dashboard changes, also build the dashboard.
- Add focused colocated tests (`*.test.ts`, `*_test.go`) for changed behavior. Keep external providers and live infrastructure out of the default suite.
- `make live-service-test` runs the fuller upload/acknowledge/execute/publish probe. It uses the existing `.env.docker` files but starts isolated Postgres/Redis/storage and dedicated service containers. Use it when changing that lifecycle; `make live-service-stack-down` removes only that isolated stack and its volumes.

## Changes and review

Keep changes and commits focused, with short imperative subjects. Preserve unrelated work and never commit environment files or secrets. PR descriptions should explain behavior, validation, affected services, and any migration/configuration changes; include screenshots for UI changes. Verify current commands and paths before adding guidance rather than duplicating setup documentation here.
