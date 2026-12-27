---
title: API Examples
description: Workflow-key ingestion, service orchestration, dashboard uploads, workflow queueing, and realtime feed examples.
---

Arcnem Vision exposes three primary operational APIs:

- a **workflow/API-key ingestion path** for automated uploads
- a **service/API-key orchestration path** for project-scoped service clients
- a **dashboard/session path** for operator-driven uploads, browsing, and workflow queueing

Agents can also connect through [OAuth MCP](/guides/oauth-mcp/) to edit workflows, run experiments, and read project documents with scoped permissions.

## Workflow-Key Ingestion

This is the automated path used by workflow-key clients or external integrations.

### 1. Get a presigned upload URL

```bash
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345,"fileName":"photo.png"}'
```

`fileName` is optional, here and at the two other presign endpoints. It is the name that people see for the picture, and the search finds it. Path parts and control characters are removed, and at most 200 characters are kept. Without it, the picture shows the start of its description.

### 2. Upload directly to storage

```bash
curl -X PUT "${UPLOAD_URL}" -H "Content-Type: image/png" --data-binary @photo.png
```

The link stores one file of exactly the declared `contentType` and `size`; the storage refuses anything else. Send the same `Content-Type` header.

### 3. Acknowledge the upload

```bash
curl -X POST http://localhost:3000/api/uploads/ack \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"objectKey":"uploads/.../photo.png"}'
```

After step 3, the API verifies the object, creates the document, and emits `document/process.upload`. The agents service loads the workflow key's bound workflow and executes it.

The response includes `processing.status`: `queued`, `skipped` (`workflow_unavailable`) or `failed` (`processing_enqueue_failed`). Acknowledgement is safe to repeat. Sending the same `objectKey` again returns the same document and retries the enqueue. Once processing has been queued, a repeated acknowledgement doesn't send the event again, and the event ID is stable per document. A retry never queues the upload twice.

Acknowledgement moves the file to a place that the link cannot write, so the link cannot change the document. An upload that is not acknowledged within 24 hours is deleted.

## Service API

The service API is the face-neutral orchestration surface for server-side clients.

### Discover workflows

```http
GET /api/service/workflows
```

### Create a presigned upload

```http
POST /api/service/uploads/presign
```

Body:

```json
{
  "contentType": "image/png",
  "size": 12345,
  "fileName": "photo.png",
  "visibility": "private"
}
```

Visibility is declared at presign time. `ack` simply confirms the uploaded object and materializes the document.

### Acknowledge the upload

```http
POST /api/service/uploads/ack
```

Body:

```json
{
  "objectKey": "uploads/.../service-api/.../image.png",
  "idempotencyKey": "capture-42-ack"
}
```

### Queue a workflow execution

```http
POST /api/service/workflow-executions
```

Body:

```json
{
  "workflowId": "<agentGraphId>",
  "documentIds": ["<documentId>"],
  "idempotencyKey": "capture-42-extraction-1",
  "initialState": {
    "analysis_label": "orbit"
  }
}
```

`idempotencyKey` is optional for compatibility. When supplied, it is scoped to the authenticated service key and
endpoint. An identical retry returns the original response. Reusing it with different input returns `409`.

You can also select documents by scope:

```json
{
  "workflowId": "<agentGraphId>",
  "scope": {
    "apiKeyBound": false
  }
}
```

### Inspect an execution

```http
GET /api/service/workflow-executions/:id
```

To be notified instead of polling, register a webhook endpoint.

### Workflow webhooks

```http
POST   /api/service/webhook-endpoints
GET    /api/service/webhook-endpoints
DELETE /api/service/webhook-endpoints/:id
GET    /api/service/webhook-deliveries?endpointId=&executionId=&limit=&cursor=
POST   /api/service/webhook-deliveries/:id/resend
```

Register with `{"url": "https://example.com/webhooks/vision"}`. The response returns the endpoint and its `signingSecret`, which is shown once. Executions started with this key then send signed `workflow.completed` and `workflow.failed` events. See [Receive Workflow Webhooks](/guides/workflow-webhooks/) for verification, retries, resend and rotation.

### List or read documents

```http
GET /api/service/documents?limit=20&apiKeyBound=false
GET /api/service/documents/:id
```

### Change document visibility

```http
POST /api/service/documents/visibility
```

Body:

```json
{
  "documentIds": ["<documentId>"],
  "visibility": "public"
}
```

### Open a published document

```http
GET /api/public/documents/:id
```

Needs no key and no session. This is the `publicUrl` of a document whose visibility is `public`. It redirects (`302`) to a signed link that works for 5 minutes, so follow redirects and keep this address, not the signed one. For every other document, and after a document is taken back, it answers `404`. A signed link from just before still works until it expires. The bucket itself must not be public: see [Who can open a picture](/guides/deploy-railway/#who-can-open-a-picture).

### OpenAPI

```http
GET /api/openapi.json
```

This spec is generated from the shared service contracts so the public surface and the implementation stay aligned.

## Dashboard Overview

```http
GET /api/dashboard/overview?startOfToday=<time>&needsLimit=<n>&organizationId=<orgId>
```

Everything that the overview shows, in one answer. `startOfToday` is the UTC time at which the day of the person started. `needsLimit` is 1 to 100, 20 by default. `organizationId` is optional: the answer is `409` when it is not the active organization of the session.

- `failing`: the workflows that fail every time, and those that work again and still have failed runs to run again.
- `needsPerson` and `read`: the two lists of [Dashboard Results](#dashboard-results), each with `results`, `count` and `nextCursor`. `read` has at most 8 lines.
- `isReadToday`: false when nothing was read since `startOfToday`. `read` then has what was read last.
- `hasPictures`: whether the organization has any picture.

## Dashboard Results

```http
GET /api/dashboard/results?list=<needs_person|read>&since=<time>&limit=<n>&cursor=<nextCursor>
```

The two lists of the overview, for the session's organization, the latest first:

- `needs_person`: runs of the last 14 days that failed or need review, until the same workflow runs again on the same documents or a person [reviews the result](#review-a-result). Failures of one workflow with the same `reason` are one line.
- `read`: the latest run of each workflow on each picture, when it is done, still works, or needed review and has one. `since` keeps only runs that started at that UTC time or later.

`limit` is 1 to 100, 20 by default.

```json
{
  "results": [
    {
      "runId": "<runId>",
      "runCount": 1,
      "workflowId": "<agentGraphId>",
      "workflowName": "Image Quality Gate",
      "state": "needs_review",
      "answer": "No",
      "question": "Sharp",
      "confidence": 0.69,
      "reason": "Sharp? No, 69% sure, so the run stopped at the route quality step",
      "failedNodeKey": null,
      "review": null,
      "startedAt": "2026-12-24T09:45:00.000Z",
      "finishedAt": "2026-12-24T09:45:01.000Z",
      "document": {
        "id": "<documentId>",
        "name": "image.png",
        "description": "A market stall in daylight.",
        "thumbnailUrl": "https://..."
      },
      "documentCount": 1
    }
  ],
  "count": 1,
  "nextCursor": null
}
```

- `state` is `running` (also while queued), `failed`, `needs_review` or `done`. See [When a run needs review](/guides/decision-nodes/#when-a-run-needs-review).
- `runCount` is more than 1 only for equal failures. The line then shows the latest of them. `GET /api/dashboard/runs?workflowId=<workflowId>&reason=<reason>` lists them all; without `reason` it lists every run of the workflow. Each run there has the `state`, `answer`, `question`, `reason`, `document` and `documentCount` of its line.
- `count` is the number of lines in the whole list, not only on the page.
- `document.name` is the file name from the upload. Without one, as for older uploads, it is the start of the description, or null.
- `answer` and `question` come from the first of these that the run has: a decision, a worker's structured output, a condition's output, the member that a supervisor chose, or the text.
- `confidence` is a number from 0 to 1 for a decision, `low`, `medium` or `high` when a worker says so, and otherwise null.
- `reason` is one plain sentence for a failed run and for one that needs review. `failedNodeKey` is the step where a failed run stopped. The full error stays in the run's details.
- `advice` says what to do about a failed run, or is null.
- `review` is what a person said about the answer: `verdict` (`right` or `wrong`), `note`, `correctAnswer`, `by` and `at`. It is null without a review, and `by` is null when that account is gone. The `state` stays what it was.

### Review a result

```http
PUT /api/dashboard/runs/:id/review
DELETE /api/dashboard/runs/:id/review
```

`PUT` says whether the answer of a run is right, for a run that is `done` or `needs_review`. The body is `{ "verdict": "right" }`, or for a wrong answer:

```json
{ "verdict": "wrong", "note": "One strap is open.", "correctAnswer": "No" }
```

`note` (up to 500 characters) and `correctAnswer` (up to 200) are optional. A run without an answer takes no `correctAnswer`. `DELETE` has no body and takes the review back. Every member of the organization may do both. A run that needed review leaves or enters `needs_person` for the whole organization. The answer has the review as it is now:

```json
{
  "review": {
    "verdict": "wrong",
    "note": "One strap is open.",
    "correctAnswer": "No",
    "by": "Aiko Tanaka",
    "at": "2026-12-24T10:02:00.000Z"
  }
}
```

After `DELETE`, `review` is null, but the record of it stays in the database with the time and the person that took it back. Both are safe to repeat, and the first person stays in `by`. `PUT` answers 409 for a run that is running or failed, and when another review stands: take that one back first. A run of another organization answers 404. A newer run of the same workflow on the same documents starts without a review.

### How often people agreed

```http
GET /api/dashboard/workflows/agreement?organizationId=<orgId>
```

Counts the reviews of the organization's runs for each version of a workflow, step and model, the latest version of a workflow first. Reviews that were taken back do not count.

```json
{
  "agreements": [
    {
      "workflowId": "<agentGraphId>",
      "version": "<graph_snapshot_hash>",
      "versionSince": "2026-12-18T09:00:00.000Z",
      "step": "Quality gate",
      "model": "OPENAI / gpt-6-luna",
      "right": 23,
      "wrong": 2
    }
  ]
}
```

- `version` is the hash of the workflow as the run used it. Every save makes a new one. `versionSince` is when it first ran. `version` is null for runs from before it was stored.
- `step` is the step that gave the answer. `step` and `model` are null when they are not known.

## Dashboard Failing Workflows

```http
GET /api/dashboard/failing-workflows
```

The workflows of the session's organization whose last runs all failed: three or more, or one when the provider refuses the key. The next run that works ends that. A workflow then stays in the list with `isFailing` false while it has failed runs that can run again. Archived workflows are not in it.

```json
{
  "workflows": [
    {
      "workflowId": "<agentGraphId>",
      "workflowName": "Satellite Review",
      "isFailing": true,
      "runCount": 269,
      "latestRunId": "<runId>",
      "since": "2026-10-26T08:12:00.000Z",
      "reason": "OpenAI refused the key in OPENAI_API_KEY",
      "advice": "Set a key that works, restart the service that uses it, and run the failed runs again.",
      "canRunAgainCount": 241,
      "tryOneFirst": true
    }
  ]
}
```

- `runCount`, `since` and `latestRunId` cover the failed runs after the last one that worked. `GET /api/dashboard/runs?failingWorkflow=<workflowId>` lists them. When `isFailing` is false, they cover the runs that can run again.
- `reason` and `advice` are those of `latestRunId`.
- `canRunAgainCount` is the number of pictures that can be read again: those whose latest run of this workflow failed and that still exist. Older failures count too, also when other runs worked after them. A run of more than one document is not counted.
- `tryOneFirst` is true when the key was refused or the credit was used up and no run has worked since.

```http
POST /api/dashboard/failing-workflows/<workflowId>/run-again
```

```json
{ "count": 50 }
```

Runs the newest failed runs again, 1 to 500. Only an owner or admin may do this; others get 403. The response is `{ "queued": 50 }`, which is lower when fewer runs are left. Each picture is read once, and a repeated request within 24 hours does not start the same failed run twice.

## Dashboard Uploads

Dashboard uploads are session-authenticated and intended for operator-driven review.

### Presign an ad-hoc upload

```http
POST /api/dashboard/documents/uploads/presign
```

Body:

```json
{
  "projectId": "<projectId>",
  "contentType": "image/png",
  "size": 12345,
  "fileName": "photo.png"
}
```

### Acknowledge the ad-hoc upload

```http
POST /api/dashboard/documents/uploads/ack
```

Body:

```json
{
  "objectKey": "uploads/.../dashboard/.../image.png"
}
```

This creates the document and publishes a dashboard document event. Unlike the workflow-key path, it does **not** auto-run a workflow. Operators choose which saved workflow to queue next.

## Queue Any Workflow Against A Saved Document

```http
POST /api/dashboard/documents/:id/run
```

Body:

```json
{
  "workflowId": "<agentGraphId>"
}
```

Response:

```json
{
  "status": "queued",
  "documentId": "<documentId>",
  "workflowId": "<agentGraphId>",
  "workflowName": "OCR Review Supervisor"
}
```

This lets operators compare workflows, rerun analysis, or process dashboard-uploaded documents without changing a workflow key's default assignment.

## Auth Model

- **Workflow ingestion** uses API keys scoped to organization and project, with a direct `agentGraphId` binding.
- **Service orchestration** uses API keys scoped to organization and project.
- API keys are stored as SHA-256 hashes.
- **Dashboard operations** use better-auth session cookies.
- Local debug mode can bootstrap a seeded session when `API_DEBUG=true`.

## Dashboard Document APIs

### Browse or search documents

```http
GET /api/dashboard/documents?organizationId=<orgId>&query=<text>&limit=<n>&cursor=<id>
```

Notes:

- `organizationId` is optional. It names the organization that the page shows, and the answer is `409` when that is not the active one of the session. `GET /api/dashboard/runs` and `GET /api/dashboard/overview` take it too.
- `query` is optional.
- Search always includes lexical ranking, and finds a picture by a part of its file name.
- When `DOCUMENT_SEARCH_MODE=hybrid`, the API also blends in semantic description matches when embeddings are available. When OpenAI does not embed the query within 10 seconds, the answer has the text matches only. If there are none, the search fails instead of saying that nothing was found. Without `OPENAI_API_KEY` a hybrid search always fails.

Response fields include:

- `id`
- `objectKey`
- `contentType`
- `sizeBytes`
- `createdAt`
- `description`
- `thumbnailUrl`
- `fileName`: the file name from the upload, or `null`
- `name`: the file name, or the start of the description, or `null`
- `latestResult`: `state`, `review`, `answer` and `question` of the newest run on the document, as in a [dashboard result](#dashboard-results), or `null` when no workflow has read it

### Read OCR outputs for a document

```http
GET /api/dashboard/documents/:id/ocr
```

Each OCR result includes:

- `ocrResultId`
- `ocrCreatedAt`
- `modelLabel`
- `text`
- `avgConfidence`
- `result`

### Read segmentation outputs for a document

```http
GET /api/dashboard/documents/:id/segmentations
```

Each segmentation result includes:

- `segmentationId`
- `segmentationCreatedAt`
- `modelLabel`
- `prompt`
- nested derived `document` data when a segmented image was stored

### Read what was found, and where

```http
GET /api/dashboard/documents/:id/findings
```

`results` has one entry for each segmentation and OCR result of the document, newest first, at most 50. Add `?runId=` for the results of one workflow run. Each entry has:

- `source`: `segmentation` or `ocr`
- `id`, `runId`, `modelLabel` and `createdAt`; `runId` and `modelLabel` are `null` when they are not known
- `findings`: what was found, or `null` when the places are not known, as in results stored before this field existed. An empty list means that nothing was found.

A finding has the same shape for every model:

```json
{
  "kind": "text",
  "label": "Section-header",
  "text": "Directions",
  "confidence": 0.56,
  "box": [0.35, 0.401, 0.413, 0.418]
}
```

- `kind`: `area` for a thing, `text` for something that was read
- `label`: the name of the thing, or the kind of a text block
- `confidence`: from 0 to 1, or `null` when the model gives none
- `box`: `[xMin, yMin, xMax, yMax]` as fractions of the upright picture, from its top left corner, or `null`

### Read the answers for one document

```http
GET /api/dashboard/documents/:id/results
```

`results` has the latest 20 runs on the document, newest first. An entry has the fields of a [dashboard result](#dashboard-results) without `document`, `documentCount` and `runCount`, and also:

- `explanation`: why the answer is what it is, in the words of the model, or `null`
- `decidedFrom`: `text`, `area` or both, for the findings that the answer was decided from. It is empty when the model looked at the whole picture.
- `steps`: `nodeKey`, `label`, `startedAt` and `finishedAt` of each step

### Find the documents beside one

```http
GET /api/dashboard/documents/:id/neighbors
```

Takes the project and source filters of the document list and answers in the same order, newest first: `previousId`, `nextId`, `position` (from 1, or `null` when the filters leave the document out) and `total`.

### Publish a document

```http
GET /api/dashboard/documents/:id/publication
PUT /api/dashboard/documents/:id/publication
```

`PUT` takes `{ "isPublished": true }` or `{ "isPublished": false }`. Both answer with `isPublished` and `publicUrl`, which is `null` while the document is not published. Publishing sets the visibility to `public`, as in the service API; taking it back sets it to `org`, and changes nothing for a document that is not published. `publicUrl` is the [public address](#open-a-published-document), which closes when the document is taken back.

## Grounded Collection Chat

```http
POST /api/dashboard/documents/chat
```

Notes:

- Dashboard auth is session-based and scoped to the active organization.
- The request body follows the TanStack AI chat shape.
- The current UI uses organization scope, while the endpoint also accepts optional `projectIds`, `apiKeyIds`, and `documentIds`.
- Responses stream over Server-Sent Events.
- Source cards are emitted as `assistant_sources` events and include document metadata plus matched excerpts.
- The dashboard bundle proxies this endpoint locally at `/api/documents/chat`.

The chat layer is grounded in stored document descriptions, OCR text, and related segmentation context.

## Dashboard Realtime Feed

```http
GET /api/dashboard/realtime
```

This Server-Sent Events feed publishes:

- document creation
- OCR creation
- description upserts
- segmentation creation
- run creation
- run step changes
- run completion
- a review that was finished or taken back

The dashboard bundle proxies this feed locally at `/api/realtime/dashboard` to power the live Pictures and Runs sections.

## Health Checks

```text
GET http://localhost:3000/health   # API
GET http://localhost:3020/health   # Agents
GET http://localhost:3021/health   # MCP
```
