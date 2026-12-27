# Changelog

Arcnem Vision follows [semantic versioning](https://semver.org/). Before 1.0, minor releases may include breaking changes, which are called out here.

## Unreleased

- **`db:seed` refuses a database that is not local**, because it empties every table it fills. Set `SEED_ALLOW_REMOTE_DATABASE=true` to seed another one.

## 0.4.0 (2026-12-27)

The dashboard is new: it opens with what needs a person, each picture has a page of its own with its answer and the places on the picture, and a person can say whether an answer is right. Workflows, document chat and drafting run on Claude, Gemini and OpenRouter models beside OpenAI models, and decision nodes also on Gemini Decision and on Jev from TypeSafe AI. Runs end, continue after a restart and say why they failed.

### Upgrading from 0.3.0

The order for a hosted installation:

1. Set `MCP_INTERNAL_TOKEN` on the API, the agents and the MCP service, and `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` on the API.
2. Back up the database. Run `server/packages/db/queries/workflows-refused-by-save.sql` and repair the workflows that it lists.
3. Apply the migrations `0017` to `0029` by hand with `bun run db:migrate`. The old services keep running, but they cannot read text from pictures (OCR) after migration `0028`, so go on at once. List the models without an adapter with the query below.
4. Deploy the API, the agents and the MCP service together.
5. Deploy the dashboard last.
6. Replace the addresses of published pictures, and close the bucket to the public.

The details, and what each part of the update needs:

- **Replace `OPENAI_MODEL` on the API (breaking).** Set `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL`, each as `PROVIDER/model`, to `OPENAI/` followed by the old value to keep the current models. `OPENAI_MODEL` is no longer read; without the new settings, chat and drafting report the missing one. A Railway deployment from the published template needs both on `vision-api`.
- To use Claude models, set `ANTHROPIC_API_KEY` on the agents, and on the API if chat or drafting uses them.
- To use Jev in decision nodes, set `TYPESAFE_API_KEY` on the agents. A Railway deployment from the published template needs it on `vision-agents`.
- The catalog gains four `ANTHROPIC` chat models and a `TYPESAFE` / `jev-1.16.0` decision model; the local seed and `bun run bootstrap` (part of `deploy:prepare`) add them.
- To use models through OpenRouter, set `OPENROUTER_API_KEY` on the agents, and on the API if chat or drafting uses them. `OPENROUTER_DATA_POLICY` on both limits which hosts may see your images and text; without it, the strictest value `zdr` applies. The catalog gains no models: add the ones you want in the workflow editor. A Railway deployment from the published template needs both settings on `vision-api` and `vision-agents`.
- `bun run bootstrap`, which `deploy:prepare` runs, adds seven example workflows to the first organization of the installation. They run only when you use them. Archive the ones that you do not want; the bootstrap does not bring them back.
- The first sweep closes old runs that never ended, and sends a `workflow.failed` webhook for those with an endpoint, at most 100 runs every 10 minutes. With a self-hosted Inngest server nothing needs to be registered by hand: the agents register the new functions when they start.
- **Image models name their adapter.** Migration `0020` adds `segmentation_adapter`, `text_reader_adapter` or `embedding_adapter` to the config of the existing Replicate models. Apply it before the new MCP service starts, which refuses a model without its name. `text_reader_adapter` replaces `ocr_adapter`; its values are `replicate_deepseek_markdown` and `replicate_dots_confidence`. A segmentation, OCR or embedding model that you added yourself for another provider now fails; before, it was sent to Replicate.
- Migration `0021` adds generated text search columns with an index to `document_descriptions` and `document_ocr_results`. Reads and writes of these two tables wait while it runs, so expect a pause on a large database.
- With `DOCUMENT_SEARCH_MODE=hybrid`, saving a description now makes one OpenAI embedding request. Set `lexical` to make none.
- To use Gemini models, set `GEMINI_API_KEY` on the agents, and on the API if chat or drafting uses them. The catalog gains four `GOOGLE` chat models and the `GOOGLE` / `gemini-decision-2` decision model.
- **The dashboard no longer forwards `/api/dashboard/*` (breaking).** Nothing in the dashboard used it. A script that called the dashboard's address for these requests must call the API. Sign-in, chat and live updates work as before.
- Migration `0022` adds `idempotency_key` to `document_ocr_results` and `document_segmentations`, and drops 19 repeated indexes. It deletes no rows and locks the affected tables for a short time. The agents and the MCP service can start in either order after it.
- A stored workflow that breaks one of the new save rules keeps running as before, but has to be corrected the next time someone saves it. `server/packages/db/queries/workflows-refused-by-save.sql` lists them; it is one `SELECT` that writes nothing.
- Migration `0023` adds the table `model_inference_calls`. Apply it before the new MCP service starts. Without it the tools work, but their model calls are not recorded. The agents and the MCP service can start in either order.
- The **Document Segmentation Showcase** definition uses `vufinder/sam3` in place of `tmappdev/lang-segment-anything`. A workflow or template that already exists keeps its model; change it in the dashboard. Deploy the MCP service before you use the new model.
- Migration `0024` adds the nullable columns `findings` and `agent_graph_run_id` to `document_ocr_results` and `document_segmentations`, and three indexes, one of them on `agent_graph_runs`. It changes no rows. Writes to these tables wait while it runs. Apply it before the new API and MCP service start: a new MCP service on the old schema cannot save OCR and segmentation results. Results from before it have no places.
- Migration `0025` adds the nullable text columns `failure_reason`, `failure_provider` and `failure_key_setting` to `agent_graph_runs`. **It changes no rows, but apply it before you deploy the new agents and API, not at the same time.** New agents on the old schema cannot save a run, and a picture uploaded in that time gets no run. On Railway the API and the agents deploy side by side, so run `bun run db:migrate` against the database by hand first. The previous agents and API work with the new columns.
- To hear about failing workflows in Sentry, set the new, optional `SENTRY_DSN` on the agents. The agents refuse to start with a DSN that cannot be read.
- Migration `0026` adds the optional inputs `model_provider`, `model_name` and `model_version` to the stored schemas of the four embedding tools. It changes no workflow. Deploy the MCP service before a workflow uses them.
- To use Gemini embeddings, set `GEMINI_API_KEY` on the MCP service and run `bun run bootstrap`, which adds the model to the catalog.
- **Uploads need the declared size and type (breaking for some clients).** The `PUT` to an upload link must send the `Content-Type` and the number of bytes that were declared at presign. An upload that is in progress while the API deploys must start again.
- **Old unconfirmed uploads are deleted.** After the agents deploy, an hourly job deletes uploads that were not acknowledged within 24 hours, also those from before. The storage key of the agents must be allowed to list and delete objects. Confirmed pictures stay.
- **Lower limits.** A picture of more than 50 megapixels is refused, and a stored workflow with `max_iterations` above 25 runs with 25. The editor refuses a higher number on the next save.
- Migration `0027` adds the nullable column `file_name` to `documents` and `presigned_uploads`, and the table `agent_graph_run_reviews`. It changes no rows. Apply it before the new API and MCP service start: on the old schema the new API cannot list pictures or runs, and the new MCP service cannot search or save masks.
- **Published pictures have a new address (breaking).** `publicUrl` is now `/api/public/documents/:id` on the API, and `S3_PUBLIC_BASE_URL` is no longer read. Replace the addresses that you shared, and then turn off the public access of the bucket. Nothing does it for you, and no stored picture changes. Follow [Close a bucket that was public](server/packages/site/src/content/docs/guides/deploy-railway.md#close-a-bucket-that-was-public).
- **Set `MCP_INTERNAL_TOKEN` before you deploy (breaking).** The API, the agents and the MCP service need the same value of at least 32 characters (`openssl rand -hex 32`) and refuse to start without it, or with the example value outside local development. For local Docker with the example value, add `ENVIRONMENT=local` to `.env.docker` of the agents and the MCP service. A Railway deployment from the published template needs it on `vision-api`, `vision-agents` and `vision-mcp`. Deploy the three together, and roll them back together: while an old and a new one run side by side, search, chat and the tools of workflow runs fail, and a run that fails in that time is started with **Run again**.
- Migration `0028` removes the old key `ocr_adapter` from the models that have `text_reader_adapter`. The MCP service refuses a segmentation, OCR or embedding model without the name of its adapter. The models of the catalog have it; a model that you added yourself may not. After the migrations and before you start the new MCP service, list those models with this query, which writes nothing, and add the adapter to the config of each one that it returns:

  ```sql
  SELECT provider, name, version, type, config
  FROM models
  WHERE (lower(btrim(type)) = 'segmentation' AND NOT config ? 'segmentation_adapter')
     OR (lower(btrim(type)) = 'ocr' AND NOT config ? 'text_reader_adapter')
     OR (lower(btrim(type)) = 'embedding' AND provider <> 'OPENAI' AND NOT config ? 'embedding_adapter');
  ```
- The storage key of the MCP service must be allowed to delete objects. Without that, the picture of a mask whose segmentation was not saved stays in the bucket, and the log says so.
- **A workflow that cannot run is refused.** Every run of a stored workflow with a node that leads nowhere, or with a `pattern` that Go cannot compile, now fails before its first model call. List them with `server/packages/db/queries/workflows-refused-by-save.sql` and repair them before you deploy the agents.
- Migration `0029` lets a review say wrong. It adds the columns `verdict`, `note`, `correct_answer`, `answer`, `question`, `node_key`, `model_provider`, `model_name`, `undone_at` and `undone_by_user_id` to `agent_graph_run_reviews`, and replaces the unique index on `run_id` by one on the reviews that stand. It deletes no rows; every existing review says right.
- **Deploy the dashboard last**, after the API, the agents and the MCP service. With the new dashboard on an API without this change, **Wrong** would be stored as right. On a page that was opened before the new dashboard, **Looks right** and taking a review back answer with an error; reload the page.
- **A local installation has a new storage server.** Docker Hub no longer gives out the image of the old one, so Compose now runs the service `storage`, with new keys and an empty volume. Hosted deployments change nothing. For an existing local installation:
  1. Set `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` to `storageadmin` in the `.env` (and `.env.docker`) of the API, the database package, the agents and the MCP service. The address and the bucket stay the same.
  2. Run `docker compose up -d --remove-orphans`. It removes the old storage container, which holds port 9000.
  3. Apply the migrations and seed again. The files of pictures that you uploaded yourself are not in the new volume: upload them again.
  4. The old volume `arcnem-vision_minio_data` stays until you remove it with `docker volume rm`.

  The storage has no web console, so port 9001 is free. `STORAGE_HOST_PORT` replaces `MINIO_API_HOST_PORT`.

### Added

- **Jev from TypeSafe AI in decision nodes.** Pick `TYPESAFE` / `jev-1.16.0` on a decision node to ask TypeSafe's System One API instead of OpenAI, with the same questions, output, errors and retry rules. Image decisions with Jev are experimental: TypeSafe does not call them ready for production. The agents fit a copy of the image to Jev's limits (280 to 1568 pixels per side, PNG or JPEG) and report an image that is too small. The editor and the guide list Jev's known weak spots.
- **The version that answered.** A decision's provenance record has `model_version`, the model the provider says answered. Run details show it with the provider and the probability of every option.
- **Claude models through the Anthropic API.** Worker and supervisor nodes accept `claude-fable-5-2`, `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5`, with images, tool calls, structured output, token usage and the same retry rules as OpenAI models. `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` choose the chat and drafting models. No feature falls back to another provider.
- **Anthropic as the only provider.** The MCP service starts without `REPLICATE_API_TOKEN`. Embeddings, OCR, segmentation and semantic search still need Replicate or OpenAI, and their errors say so. The new Model Providers guide lists what each provider runs.
- **Models through OpenRouter.** Worker and supervisor nodes, document chat and workflow drafting accept OpenRouter models. **Add a model from OpenRouter** in the node inspector adds one model by its ID and stores what its hosts can do. A node lists only the models that can do what it needs; saving a workflow and starting a run check the same.
- **A limit on where images go.** With OpenRouter, a second company and the host it picks see your images. By default requests only go to hosts that OpenRouter lists for zero data retention. The Model Providers guide explains the settings and what a host may still keep.
- **The model, host and cost of a call.** A node on OpenRouter records which model and host answered, the tokens, and the cost when OpenRouter reports it. Run details show it.
- **Example workflows in a deployment.** The bootstrap adds the example workflows of the local seed that are missing, and never changes an existing one.
- **Gemini models through the Google API.** Worker and supervisor nodes accept `gemini-4-carbon`, `gemini-4-neon`, `gemini-helium` and `gemini-4-hydrogen`. Document chat and workflow drafting accept `GOOGLE/<model>`. Requests are never stored in Google's Interactions API, but on Google's free tier what you send is used to improve its products.
- **Gemini Decision in decision nodes.** Pick `GOOGLE` / `gemini-decision-2` to ask Google's Decisions API, with the same questions, output, errors and retry rules as the other decision models.
- **Reasoning efforts in the model record.** `config.reasoning_efforts` lists the values of `reasoning_effort` that a model has. The editor, saving a workflow and starting a run check it.
- **A record of every image model call.** Segmentation, OCR and the CLIP embeddings leave one row per call in `model_inference_calls`, also when the call failed: time, attempts, the request ID of the host, an error code, and the run and step that made it. It never holds an image, a link or a key.
- **Time limit and price per image model.** `config.timeout_seconds` limits a call, and Replicate stops the job at the same limit. `config.price` adds a cost estimate to the record. Both are optional.
- **Two lists of results.** `GET /api/dashboard/results` has a required `list`: `needs_person` or `read`. A run needs a person for 14 days, and failures of one workflow with the same reason are one line. Each line has the document, a short answer, how sure the system is, and its state. `GET /api/dashboard/runs` takes `workflowId` and `reason` for the runs of one such line. The [Decision Nodes guide](server/packages/site/src/content/docs/guides/decision-nodes.md#when-a-run-needs-review) has the rule.
- **Segmentation with SAM 3.** The catalog gains `REPLICATE` / `vufinder/sam3`, Meta's SAM 3 with a text prompt. It returns every matching object with a score, a box and its pixels in a common mask result. See [Segmentation models](server/packages/site/src/content/docs/guides/model-providers.md#segmentation-models).
- **Where things are in a picture.** `GET /api/dashboard/documents/:id/findings` returns every area and text that segmentation and OCR found, with a label, a confidence and a box in fractions of the picture, in one shape for every model.
- **The reason of a decision.** A decision answer keeps a `reason` of at most two sentences when the model gives one. The decision APIs in the catalog do not document one today.
- **The overview.** The first page of the dashboard shows what needs a person, with "Run again" and "Review" in each row, and then the pictures that were read today with their answers. "Add pictures" adds several files at once and can start a workflow on them. New results come in without a reload and wait for a click before they move anything. Equal failures are one line that links to its runs.
- **A page for each picture.** It replaces the image dialog and has its own address. Beside the picture are the answer with its reason, the text read and the things found; pointing, tapping or the arrow keys light a finding on the picture. **Publish result** gives the picture a public address. **Stop publishing** closes that address.
- **A provider that refuses the key is seen the same day.** The overview has one notice while the last three or more runs of a workflow failed, or as soon as a provider refuses the key: which workflow, why, since when, how many runs and what to do. The next run that works ends the warning. `GET /api/dashboard/failing-workflows` returns the same.
- **Run the failed runs again together.** From that notice an owner or admin runs the newest failed runs again, as many as they choose, up to 500 at once, and the rest after them. Each picture is read once, and the limit of the organization decides how many run at a time.
- **The reason of a failed run.** A run says that the provider refused the key, that the account has no credit left, that the model does not exist or that the provider did not answer. It names the provider and the setting of the key, never the key, and what to do. The full error stays beside it.
- **One Sentry message a day.** With `SENTRY_DSN` set, the agents send one message per workflow and reason per UTC day while a workflow fails. It holds IDs, the reason, the provider, the name of the setting and a count, and never a key, a name or the text of an error.
- **A workflow can choose the embedding model.** The tools that create embeddings and find similar documents or descriptions take an optional `model_provider`, `model_name` and `model_version`. Without them they use CLIP as before. The catalog gains `GOOGLE` / `gemini-embedding-2`, which reads descriptions of up to 8,192 tokens. A document can have an embedding of each model, and a search compares those of one model only. See [Embedding models](server/packages/site/src/content/docs/guides/model-providers.md#embedding-models).
- **Several prices per image model.** `config.price` can be a list, for a host that bills images and text differently.
- **The latest run on the canvas.** The editor marks each node of a workflow as running, done or failed, and a line below the canvas says where the run is.
- **The first picture.** An empty project takes a picture and reads it with a workflow, or with a template when there is no workflow yet.
- **A dark theme.** The dashboard follows the system until you choose **Light** or **Dark** in the account menu.
- **Pictures keep their file name.** The dashboard sends the name of each file, and the presign endpoints for workflow keys, service keys and the dashboard take an optional `fileName`. The overview, Pictures, the page of a picture and its runs show it, the search finds it, and the service API and MCP tools return it. A client that sends no name still works, and older pictures keep the name they show now.
- **"Looks right" ends a review.** One button in the overview, on the page of a picture and in the open run takes a run that needs review out of "Needs you" for the whole organization, also on pages that are already open. The run says who did it and when, and it can be taken back. A newer run of the same workflow on the same picture starts again. `PUT` and `DELETE /api/dashboard/runs/:id/review` do the same.
- **A review can say wrong, and what would be right.** Beside **Looks right**, the page of a picture and the open run have **Wrong**, with a note and the right answer. Every run that finished has both, not only one that needs review. A review that is taken back stays in the database and no longer counts. `PUT /api/dashboard/runs/:id/review` needs a body with a `verdict`.
- **How often people agreed.** The list of workflows shows the share of reviewed answers that people called right, and one press shows it for each version of the workflow, step and model. `GET /api/dashboard/workflows/agreement` returns the same.
- **Runs of uploads store their workflow.** A run that starts from an upload or from the dashboard has the workflow as it ran and its `graph_snapshot_hash`, as runs of the service API already had. Older runs of this kind have no version. The hash of some workflows changes once, because its order of steps no longer depends on the language of the computer.

### Changed

- **Upright photos.** When the agents or the MCP tools re-encode a large photo for a model, they now apply its EXIF rotation. It was lost before, so the model saw the photo sideways. Transparent parts of an image become white in the new JPEG instead of black.
- **Decision answers table.** A predicate no longer shows its probability as a confidence.
- **Provider errors.** A missing or refused provider key is reported by the name of its setting, by the agents, document chat and drafting.
- **Model compatibility.** Worker and supervisor nodes accept OpenAI, Anthropic, Google or OpenRouter chat models. Claude models are not available in decision nodes, because the Anthropic API returns no probabilities.
- **Who adds models.** The model catalog is shared by all organizations of an installation. Adding an OpenRouter model needs the owner or admin role; other members can use the models that are there.
- **Storage links and models.** A signed storage link in a text or a tool result is replaced with `[link removed]` before a worker, supervisor or decision model reads it. Workflow state keeps the link.
- **Retries in chat and drafting.** Every provider gets up to four attempts within about 20 seconds, and then a message that says what happened. Before, the retries could take more than 90 seconds.
- **Model answers of a failed step.** The model, host, tokens and cost of the calls that were answered are kept when a step fails or runs out of time.
- **Read checks.** The dashboard checks the current organization membership for every document, document chat stays inside its selection, and the keys of an archived project answer 401.
- **One contract per image job.** The MCP tools call segmentation, OCR and embedding models through one interface each, and the model record names the adapter. An unknown adapter or the wrong provider fails before an image is sent. An embedding whose length is not the model's `embedding_dim` is refused. Stored results do not change.
- **Fast document search.** Semantic search and similar documents use the vector indexes, and text search no longer parses every text for each question. A description is embedded when it is saved; a search catches up on at most 64 and still answers when the embedding fails.
- **Signed links.** Logs, stored runs and error messages hold storage links without their signature. A run that continues signs the links to its own documents again.
- **Clear answers when you save.** Saving a workflow or a template refuses what the agents would refuse when it runs: an `output_schema` that a worker cannot read, a strict schema that the provider cannot enforce, and a worker in two supervisors.
- **Rate limits and short outages do not fail a run.** The agents repeat a 429 after the wait that the provider asks for, and wait about 2 and 8 seconds between attempts instead of 0.1 and 0.2. Tool calls survive a restart of the MCP service, and image downloads a short storage outage.
- **Every node has a time limit.** A node may take 15 minutes and a tool call 10 minutes. Supervisors and their members keep their shorter limits.
- **A loop ends.** A run may work through 200 nodes and then fails with an error that names the limit.
- **Image size.** Every image is fitted to 2048 pixels per side before a model sees it, WebP too. An image over 16384 by 12288 pixels is refused with a clear error.
- **One MCP session per run.** The tool calls of a run share one session instead of opening one each.
- **Image models are repeated.** A request to Replicate is tried up to three times when Replicate is busy, limits the rate or cannot be reached. A job that Replicate may have accepted is never submitted again.
- **A new, quiet base for the dashboard.** One set of colors, sizes, corners and icons replaces the old look, with Inter bundled. Overview, Pictures, Workflows, Runs and Keys each have their own address, and the picture search is in the top bar. Old `/?tab=` links still open. [docs/dashboard-look.md](docs/dashboard-look.md) describes the look.
- **Upright photos, small ones too.** A small photo that its EXIF data turns is re-encoded upright before a model sees it, so that boxes fit the picture.
- **Pictures, runs, workflows and keys.** Each picture and each run shows its latest answer or a plain reason. A failed run can run again from its row. Workflows is a short library with one **New workflow** menu, and a key opens in its own dialog.
- `GET /api/dashboard/documents` gives each document a `name` and its `latestResult`, and no longer has `distance`, which was always `null`. `GET /api/dashboard/runs` gives each run its `state`, `answer`, `question`, `reason`, `document` and `documentCount`.
- **A smaller API image.** It has no development dependencies and no seed. To seed a database, run `bun run db:seed` from the source.
- In Tilt, `db_generate` runs only when you start it. `db_migrate` still runs at startup.
- **The editor, sign-in and setup have the new look.** The buttons for new nodes are above the canvas, and one panel shows the selected node or the workflow. Pages that do not exist, fail or load say so in one sentence.
- `GET /api/dashboard/runs?workflowId=<workflowId>` lists every run of the workflow when `reason` is left out.
- **Uploads are fixed once they are confirmed.** A link stores only the declared size and type. Acknowledgement moves the file to a place that the link cannot write.
- **Runs open only their own pictures.** The agents sign the address from the document. `initialState` does not set the run's documents, picture address, messages or turn count, and redirects are not followed.
- **Pictures fit the memory.** A picture is measured before it is decoded, may have up to 50 megapixels, and each service decodes one at a time.
- **A workflow has a highest number of steps.** `max_iterations` is at most 25.
- **Small moments.** A picture opens from where it was pressed, a new answer arrives in the order of its steps, and pointing and the arrow keys move one choice. Reduced motion turns this off.
- **Taking a picture back closes its public address.** The API checks on every request that a picture is published and then redirects to a signed link of 5 minutes. The local bucket has no anonymous reads.
- **The internal MCP service checks its callers.** It answers only the API and the agents, which send `MCP_INTERNAL_TOKEN`. The organization of a tool call comes from a signed value, and each document and description must belong to it. The image tools take the address of a picture from the document; `temp_url` in a stored workflow stays valid and is not sent.
- **Package updates.** Better Auth 1.7.31, the MCP TypeScript SDK 2.6, Hono 4.13.27, Zod 4.6.7, Vite 8.4 and undici 8.14.
- **The adapter comes only from the model's record.** The MCP service no longer guesses it from the provider, the name of the model or `ocr_adapter`.
- **A workflow that cannot run is refused** when it is saved and when a run starts: one with a node that leads nowhere, or with an `output_schema` `pattern` that Go cannot compile. Before, only a run that reached the node or the field failed.
- **The dashboard asks the server less often.** Open pages gather the events of a second, wait while nobody sees them, and reload only what an event can change. `GET /api/dashboard/overview` returns the whole overview in one answer, and the events of runs carry `workflowId` and `documentId`.

### Removed

- The `/api/dashboard/*` proxy on the dashboard's address.
- The generated Go query layer in `models/db/gen/queries`. `go run ./cmd/introspect` writes only the models that the Go services use.

### Fixed

- **A new local installation starts again.** Docker Hub refuses the storage images that Compose used. Compose now runs [Versity S3 Gateway](https://github.com/versity/versitygw), pinned by version and digest, in one container that also creates the bucket.
- **API key limits.** The limit of a key is measured from the start of its window and resets when the window has passed. Migration `0017` adds the column; existing keys start a new window on their next request.
- **One model for several jobs.** A database that already had `gpt-6-luna` as a chat model now gets its decision record from the bootstrap, instead of stopping there. Migration `0019` makes a model unique per type.
- **Every run ends.** A run works for at most 30 minutes. When a step fails for good, the run is marked failed and its webhook is sent. Runs that are `queued` or `running` for more than 2 hours, for example because their event was lost, are marked failed too.
- **A repeat does not pay twice.** When the agents stop in the middle of a run, the repeat continues it, and only the node that was cut off calls its model or tool again. Before, the whole graph ran again, and an upload left a second run that stayed `running`.
- **Supervisor workflows with a large photo.** A photo over about 2 MB failed the run after its model calls. The run state now holds a reference to the image instead of the image.
- **A supervisor that finishes at once.** A run whose supervisor answers `FINISH` on its first turn completes instead of failing.
- **One model per similarity ranking.** Similar descriptions, and a workflow key's similar documents, no longer mix the distances of two embedding models.
- **Workflows with parallel nodes.** Nodes that start at the same moment can no longer end the agents process.
- **OCR and segmentation write once.** A repeated step gets the result that is already stored. A failure while a segmentation is saved no longer leaves a mask that looks like an uploaded document.
- **Lists without repeats.** A document with several descriptions appears once in every list, and the pages of the run list no longer skip or repeat a run.
- **Clear answer to a wrong ID.** A malformed ID gets a 400 that names the field, instead of a 500. Unexpected errors answer in plain words, and the detail goes to the log.
- **A calmer dashboard.** One API request or one new document no longer reloads the whole dashboard and its images. Key forms keep unsaved edits, and the gallery keeps its search, filter and loaded pages.
- **A workflow that cannot be built shows a failed run.** When a provider key is not set on the agents, an upload now appears in the Runs tab as failed, with an error that names the missing setting. Before, only the log of the agents had it.
- **A panic fails only its own run.** The agents process and its other runs go on. The log has the stack, and the run stores a short error.
- **A worker with tools can be saved.** The editor offered tools for a worker, but every save refused them. Workflows, templates and drafts now accept them. A worker calls its tools only for the documents of the run, and `max_iterations` (10 when it is not set) now also limits how many calls it makes.
- **Renaming a node keeps its edges.** Clearing a name, or typing through the name of another node, left edges that nobody could remove.
- **Search and chat recover after a failed connection.** When the API's first connection to the MCP service failed, every later call failed until the API restarted. The next call now connects again.
- **Document context reads a mask only within the organization of its picture.**
- **Chat answers keep their shape.** Line breaks, lists and indents stay.
- **Names of more than 80 characters.** A project, key or organization with such a name, or a blank one, is refused with the reason.
- **IDs in capitals.** The API and the MCP server find them.
- **Visibility updates** count a document once when its ID is repeated.
- **Settings as JSON** in the editor keeps the typed text until you leave the field.
- **Webhook deliveries that cannot be sent.** An attempt that cannot be signed or addressed ends as rejected and the delivery as failed, instead of staying pending.
- **Two template saves at once.** The second one answers 409.
- **Search answers when OpenAI does not.** When the embedding of the search text fails or takes more than 10 seconds, a hybrid search returns its text matches. Before, it waited up to 60 seconds and returned an error. With no text match, or without `OPENAI_API_KEY`, it still returns the error.
- **Japanese text in excerpts.** Snippets, citations and context excerpts are cut between characters, and their length counts characters instead of bytes, so Japanese excerpts are about three times as long. Some rare letters no longer end the search with an error.
- **OpenAI answers say what is wrong.** An answer that is cut off, refused, failed or empty shows `status=incomplete`, `refused`, `failed`, `unsupported_input` or `invalid_response` instead of `status=error`. An outage or a rate limit that OpenAI reports inside a 200 answer is repeated, as for the other providers.
- **No mask picture without its segmentation.** When a segmentation is not saved, for example because an overlapping call was first, its mask picture is deleted from storage. Pictures that were left before stay.
- **A tool without output fields can fail.** Its error now fails the step.
- **Two organizations in two tabs.** A list always belongs to the organization that its page shows. After a switch in another tab the page loads itself again. The dashboard's list requests take an optional `organizationId`, and answer 409 when it is not the active one.
- **A hidden tab** asks for its list once when you come back to it.
- **A short run ends well when two clocks differ.** The end of a run comes from the clock of the database, like its start. Before, a run that took less time than the difference between the clocks of the agents and the database could not be saved as finished, and was marked failed later.

## 0.3.0 (2026-12-19)

Graph runs are limited per organization, so one busy organization cannot use every worker and slow down the others. Runs over the limit wait in the queue; nothing is dropped. Decision nodes: ask a decision model typed questions about one state value and route on the probabilities it returns.

### Upgrading from 0.2.1

- Set `AGENTS_ORG_CONCURRENCY_LIMIT` on the agents. The agents refuse to start without it.
- Deploy the API and the agents together. 0.3.0 agents reject upload events without `organization_id`, and 0.2.1 agents cannot start the `queued` runs a 0.3.0 API creates. An upload event sent by a 0.2.1 API and still pending when the 0.3.0 agents start fails without retry; run that document again from the dashboard document page.
- A Railway deployment from the published template needs `AGENTS_ORG_CONCURRENCY_LIMIT` on `vision-agents`.
- No migration. The catalog gains an `OPENAI` / `gpt-6-luna` model of type `decision` with `config.decision_adapter` set to `openai_decisions`; the local seed and `bun run bootstrap` add it. The local seed also adds the **Image Quality Gate** workflow and its public template.
- Decision nodes use the agents service's existing `OPENAI_API_KEY`.

### Added

- **Per-organization concurrency.** `AGENTS_ORG_CONCURRENCY_LIMIT` (an integer of 1 or more) caps the graph-run steps one organization executes at once. Upload processing and explicit executions share the budget through one Inngest step concurrency key, `"org:" + event.data.organization_id`, with environment scope.
- **`queued` runs.** A service execution is stored as `queued` until its graph starts and shows as `queued` in the dashboard run history. The service API and MCP tools still report it as `running`.
- **Decision nodes.** A new `decision` node type asks 1 to 400 typed questions about the value at its input key, read as an image URL, text or JSON. A `predicate` returns a probability, a `choice` returns the chosen value with a confidence and a probability per value, and a `score` returns a fractional score across 2 to 10 ordered levels with a confidence and a probability per level. Answers land at the node's output key, keyed by question name, and a provenance record with the model, adapter, questions, token usage and latency (never the input) lands at `__decision:<node_key>`. Both appear in step state deltas and in the run's final state, so service API clients see them too. A refusal or an invalid answer fails the node and the run.
- **Decider contract.** Agents call decision models through the `Decider` interface. The model record's `config.decision_adapter` selects the adapter; the first, `openai_decisions`, calls OpenAI's `POST /v1/decisions` with `gpt-6-luna` ($0.10 per million uncached input tokens, no output charge).
- **Dashboard support.** A **+ Decision node** button, a questions editor, a model list filtered to decision models, and a table of decision answers with tokens and latency in run details.
- **Image Quality Gate example.** A seeded workflow and public template ask whether an image is sharp and run OCR only when `sharp.probability` is at least 0.8, with one seeded run that passes and one that stops.
- **Decision Nodes guide** covering question types, output, routing, provenance, adapters, cost and calibration. Probabilities may not be calibrated, so pick thresholds from your own measurements.

### Changed

- The agents reject an upload event without `organization_id`, and an upload or execution event whose organization is not the document's or workflow's organization.
- **Numeric and nested condition rules.** Condition nodes accept `gt`, `gte`, `lt` and `lte`, whose value must be a finite number, and an optional `source_path` that reads a dot path inside the value at `source_key` (a JSON string is parsed first). A missing path or a non-numeric source for a numeric operator fails the node.
- **Model compatibility.** Worker and supervisor nodes require OpenAI chat models, so decision models do not appear in their model lists. Decision nodes require a model with a known decision adapter for its provider.
- **Bootstrap settings only for the first owner.** `bun run bootstrap` (and `deploy:prepare`) always installs the model and tool catalog, but creates the owner, organization and starter workflow only while no organization owner exists. `BOOTSTRAP_OWNER_EMAIL` and `BOOTSTRAP_ORGANIZATION_NAME` are needed only for that first run; later runs succeed without them, and a changed email is logged as ignored instead of creating a second owner.

## 0.2.1 (2026-10-01)

Accurate errors from upload acknowledgement and the dashboard workflow routes, and current dependencies, including the stable Effect 4.0 release.

### Upgrading from 0.2.0

- No configuration or migration changes.
- Service clients should retry an upload acknowledgement that returns 502. Storage failures used to return 404.

### Changed

- **Dependencies.** Effect 4.0.0 (previously a release candidate), Better Auth 1.7.7, TanStack AI 0.63, the MCP SDKs (TypeScript 2.2, Go 1.8), Hono 4.13.12, Inngest 4.21 and current Go modules. Runtimes and images: Bun 1.4.2, Go 1.27.1, Alpine 3.24 and Redis 8.10.2.
- **Railway template link.** The READMEs and the Deploy on Railway guide link to the published template, https://railway.com/deploy/arcnem-vision.

### Fixed

- **Upload acknowledgement reports storage and database failures accurately.** A storage outage or credential error returned 404 "Uploaded object not found"; it now returns 502 "Storage is unavailable. Please retry." A stalled storage call times out after 10 seconds instead of holding the request open. A database failure returned 409 and now returns 500. Only a concurrent acknowledgement replays the earlier result, so 400 and 413 rejections are no longer replayed. The service OpenAPI document lists the retryable failures.
- **Dashboard workflow errors carry the right status.** A missing or unshared template returns 404 instead of 500, and a template without a usable version returns 409. Workflow draft generation returns 502 for provider failures instead of 400, without passing provider error text to the browser.

## 0.2.0 (2026-09-29)

One-click deployment on Railway, and what a fresh deployment needs to run: a production bootstrap and agents that register with a self-hosted Inngest server.

### Upgrading from 0.1.0

- Set `AUTH_EMAIL_DELIVERY` on the API to `resend` or `log`. The API refuses to start without it.
- Set `INNGEST_SERVE_ORIGIN` on the agents to their own origin, as Inngest reaches them. Leave `INNGEST_DEV` unset in deployments; the agents refuse `0` and `false`.

### Added

- **Production bootstrap.** `bun run bootstrap` (API package) prepares a fresh deployment after migrations: the model and tool catalog, the first owner with an organization and default project, and a starter workflow. It is idempotent and safe to run from overlapping deploys. `bun run deploy:prepare` waits for the database, migrates, then bootstraps. The local seed now takes its catalog from the same module.
- **Deploy on Railway.** A Railway template runs the whole service in one project: the API, dashboard, agents and tools, Postgres with pgvector, Redis, and a self-hosted Inngest server. You bring an S3-compatible bucket and your OpenAI and Replicate keys. The first deploy creates the owner, organization and starter workflow. See the new Deploy on Railway guide.

### Changed

- **Sign-in code delivery (breaking).** `AUTH_EMAIL_DELIVERY` is required: `resend` emails codes, `log` writes them to the API log. Codes are no longer logged just because `API_DEBUG` is on.

### Fixed

- **Agents register with a self-hosted Inngest server (configuration).** A self-hosted server syncs an app by asking it to post its functions back, but the Go SDK replies with them inline, so the agents never registered and uploads were never processed. The agents now register themselves when they start and retry until Inngest accepts them. Set `INNGEST_SERVE_ORIGIN` on the agents to their own origin, the address Inngest uses to reach them.

## 0.1.0 (2026-09-29)

The first tagged release. It covers the core service: image ingestion, configurable agent workflows, the operator dashboard, and the ways other systems connect to them.

### Included

- **Ingestion.** Workflow keys upload through presign, a direct upload to storage, and acknowledgement, which queues the key's bound workflow. Dashboard operators can upload images and choose any workflow. Service keys have their own project-scoped upload, execution, search and publication API with idempotency keys, described by `GET /api/openapi.json`.
- **Workflows.** Graphs are stored in Postgres and made of worker, tool, supervisor and condition nodes, with templates, versions and AI-assisted drafting. Accepted executions run a pinned snapshot of the graph. Every run and step is recorded in `agent_graph_runs` and `agent_graph_run_steps`.
- **Analysis tools.** Internal MCP tools cover OCR, descriptions, image and description embeddings, prompt-based and semantic segmentation, similarity search, scoped search and browse, and grounded document reads. Each tool call is authorized against the run's own project and documents.
- **Signed webhooks.** Service keys can register endpoints for `workflow.completed` and `workflow.failed`. Deliveries follow Standard Webhooks, are queued in the same transaction as the run's final state, get up to three Inngest retries, and can be resent from the API, the dashboard or MCP.
- **OAuth MCP.** External agents can connect to `/api/mcp` with OAuth (PKCE and CIMD). Separate scopes cover reading, editing, running workflows and managing webhooks.

### Changes during release preparation

- `GET /api/documents/:id/similar` returns only the calling workflow key's own documents. It used to match across the whole organization.
- **Configuration (breaking).**
  - `AUTH_ENABLE_SIGN_UP` and `AUTH_ENABLE_ORGANIZATION_CREATION` are required and must be `true` or `false`.
  - `API_DEBUG` and the new `WEBHOOK_ALLOW_PRIVATE_DESTINATIONS` are local-only. The API refuses to start with either enabled unless `BETTER_AUTH_BASE_URL` is a local `http://` URL.
  - `JOB_SERVER_URL` is renamed `INNGEST_SERVE_ORIGIN` and is required.
  - `CLIENT_ORIGIN` is removed.
  - The Go services no longer read `MCP_SERVER_NAME`, `MCP_SERVER_VERSION`, `MCP_CLIENT_NAME` or `MCP_CLIENT_VERSION`.
- **Request and upload limits.** API request bodies are limited to 1 MiB. Workflow input that would make the Inngest event larger than 255 KiB is rejected with `413` before a run is created. Uploads larger than 10 MiB are rejected at acknowledgement, and the stored object is deleted.
- **Repeatable acknowledgement.** A workflow-key acknowledgement can be repeated safely. When the first enqueue failed, repeating it retries processing, and an upload is never queued twice.
- **Dashboard.** Closing a tab now closes the API realtime and chat streams behind it. Only content-hashed assets are cached as immutable.
- **Database.** Enum-style CHECK constraints are dropped (migration `0015`). `presigned_uploads.processing_queued_at` is added (migration `0016`).
- **CI.** CI runs lint, type checks, the database- and Redis-backed tests, the dashboard build and every Docker image.
- **Quickstart.** `OPENAI_API_KEY` belongs in `models/mcp/.env` too; semantic search runs in the MCP service.

### Known limitations

- **Roles.** Every member of an organization can manage its projects, API keys and webhooks. There is no owner/admin/member distinction yet.
- **Uploads.** A presigned upload URL stays valid for 5 minutes. During that window the uploader can overwrite an object that has already been acknowledged. The Go services cap and downscale what they read. Presigned uploads that are never acknowledged are not cleaned up.
- **Webhooks.** They are sent only for executions started through the service API or MCP. Upload processing and dashboard runs don't emit them. Delivery history is kept indefinitely.
- **Model providers.** OpenAI (Responses API) and Replicate are the supported providers.
