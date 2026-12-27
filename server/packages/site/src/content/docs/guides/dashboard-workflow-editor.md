---
title: Dashboard Operations
description: Use the dashboard as the control plane for projects, API keys, workflows, uploads, retrieval, and live runs.
---

The dashboard (`server/packages/dashboard`) is the control plane for Arcnem Vision. Use it to create workflow keys and service keys, attach workflows, generate first-pass drafts with AI, upload images, inspect OCR and segmentation artifacts, search the corpus, and review step-by-step runs without redeploying code.

![Overview with what needs a person and what was read today](/dashboard-overview.png)

## Sections at a glance

The top bar leads to each section, and each has its own address, so reload, back and shared links keep the place.

- **Overview** (`/`): what needs a person, such as a failed run or an answer to review, and what was read today.
- **Keys** (`/keys`): create projects, issue workflow keys with default workflows, and manage service keys for broader orchestration.
- **Workflows** (`/workflows`): create and edit graph workflows, start one from a template, generate a draft from a natural-language brief, and see how often people agreed with the answers.
- **Pictures** (`/pictures`): browse and search the pictures, ask questions about all of them, add pictures, and open the page of one picture with its answer, outlines and other results.
- **Runs** (`/runs`): monitor execution history with live updates as runs start, advance, and finish.

The search field in the top bar finds pictures from every section; press `/` to go to it. The account menu switches the organization and the theme.

## Projects and API keys

![Keys with the projects at the left and the keys of the chosen project](/dashboard-projects.png)

1. In **Keys**, click **New project**.
2. Click **New key** and choose **Workflow key** and the saved workflow that it runs by default.
3. Choose **Service key** instead when backend jobs or integrations need broader orchestration access.

Notes:

- The generated secret is shown once; afterward the dashboard keeps only the public identifier.
- Click a key to see its details, and to rename or disable it. Existing keys can be renamed or disabled without changing document attribution.
- Workflow assignment is per workflow key, so one project can mix standard ingestion, OCR review, quality review, and segmentation keys.
- Workflow-key uploads use the API-key ingestion path and auto-run the key's bound workflow after `/uploads/ack`.

## Building workflows

![Workflows with their steps, keys and how often people agreed](/dashboard-workflows.png)

In **Workflows**, **New workflow** has three ways to start: **Empty workflow**, **From a template** and **Generate with AI**. **Edit** opens an existing graph. The menu beside it makes a template from the workflow or archives it.

![AI workflow draft generation dialog with a natural-language brief](/dashboard-workflow-ai-draft.png)

### Generating a draft with AI

1. In **Workflows**, click **New workflow**, then **Generate with AI**.
2. Describe the workflow steps, routing rules, and the output you want saved.
3. Click **Generate draft**.
4. The API matches your live model and tool catalog, then opens an unsaved draft graph in the editor.
5. Review the generated nodes, edges, and mappings before saving the workflow.

- The generated graph is intentionally unsaved until you confirm it in the canvas.
- Draft generation fails instead of opening a broken graph when required tool inputs or routing cannot be satisfied.

![Workflow canvas editor with the inspector pane open](/dashboard-workflow-editor.png)

![Template picker for starting a new graph from a workflow template](/dashboard-template-picker.png)

### Starting from a template

1. In **Workflows**, click **New workflow**, then **From a template**.
2. Search by name, node or tool.
3. Each template shows its version, whether it is **Shared** or **Internal**, what it does, and how many steps of each type it has.
4. Click **Use template**.
5. The dashboard clones the template into a new organization workflow and opens it in the canvas.
6. If the template name is already taken, the dashboard auto-increments the new workflow name (`Foo`, `Foo 2`, and so on).

- **Your templates**, below the workflows, shows how many workflows were started from each template.
- Started workflows are independent copies. You can edit nodes, edges, tools, and metadata on the new graph without mutating the template.

### On the canvas

- The buttons above the canvas add a node. Drag from the circle of a node to the next one, or choose it under **Goes to** in the inspector.
- Arrow keys move the selected node and Delete removes it. The percentage shows the whole workflow again.
- When the workflow has run, the nodes show how far the latest run came, and the line below the canvas says where it is. **Latest run** hides that.

### Node types

| Node type | Purpose | Required config |
|---|---|---|
| `worker` | ReAct-style worker agent | Model, optional system message, optional tools |
| `supervisor` | Orchestrates worker members | Model, `config.members` (worker node keys) |
| `decision` | Typed questions about one state value, answered with probabilities | Decision model, `inputKey`, `outputKey`, `config.input_mode`, `config.questions`, optional `config.input_prompt`; no tools |
| `condition` | Deterministic branch on state | `config.source_key`, `operator`, `value`, `true_target`, `false_target`, optional `source_path` and `case_sensitive` |
| `tool` | Single tool invocation node | Exactly one tool, optional IO mapping |

### Assigning tools to workers

1. Select a `worker` node.
2. In **Assigned tools**, toggle one or more tools.
3. Save the workflow.

Workers can hold multiple tool assignments. The model decides which tools it calls and with which arguments, so keep these rules in mind:

- The model must be able to call tools. A save with a model that cannot is refused.
- A tool call only reaches the documents of the run and the images cut out of them. A call for any other document is refused, and the model gets the refusal as the result.
- The model sees only its input and its system message. For a tool that takes a `document_id`, set `inputKey` to `document_id`, or to `document_ids` in a run with several documents. For a tool that takes `model_provider`, `model_name` and `model_version`, name them in the system message. They are optional for the embedding tools, which use CLIP without them: name them only to use another model.
- **Max iterations** limits the model's turns and also its tool calls, so a worker with 4 makes at most 4 calls, also when it asks for several in one turn. A workflow made without a value gets 10.

### Tool node mappings

For `tool` nodes, map tool schema fields to graph state keys:

- `input_mapping`: graph state -> tool input
- `output_mapping`: tool output -> graph state

Literal input values can be passed with `_const:` (for example `_const:image/png`).

### Decision nodes

Click **Decision** above the canvas to place a `decision` node. In the inspector:

1. Pick a model. The list only shows decision models, meaning models whose `config.decision_adapter` names a known adapter for their provider, such as `gpt-6-luna` with `openai_decisions`, `gemini-decision-2` with `google_decisions` or `jev-1.16.0` with `typesafe_systemone`. A Jev model shows its known weak spots below the list, and a note that image decisions are experimental.
2. Set `inputKey` to the state value to judge and choose the input mode: `image_url`, `text`, or `json`.
3. Set `outputKey`, where the answers will be written.
4. Add questions in the questions editor. Each question has a name, a type (`predicate`, `choice`, or `score`), and instructions. Choice questions need 2 to 255 unique values; score questions need 2 to 10 unique levels ordered from low to high.

The answers are an object keyed by question name, for example `quality.sharp.probability`. Route on them with a condition node that uses `source_path` and a numeric operator. The [Decision Nodes](/guides/decision-nodes/) guide covers the question types, output shape, provenance, and cost.

### Condition node routing

Use a `condition` node when the branch can be expressed as a simple state check
instead of an LLM decision.

- `source_key`: the state key to inspect, such as `ocr_text`
- `source_path`: optional dot path into the value at `source_key`, such as `sharp.probability`. A JSON string is parsed first. Each segment may use letters, digits, `_`, `-`, and spaces. A path that does not resolve fails the node.
- `operator`: `contains` or `equals` for text; `gt`, `gte`, `lt`, or `lte` for numbers
- `value`: the string to compare against. For numeric operators it must be a finite number such as `0.8`; a source that is missing or not numeric fails the node.
- `true_target` / `false_target`: target node keys or `END`
- `case_sensitive`: optional boolean
- `outputKey`: optional place to store the boolean match result for later steps

Condition nodes do not select a model or tools. Their outgoing edges are
managed: the canvas expects exactly two edges, and they must match the
configured `true_target` and `false_target`.

Before save, the canvas enforces unique node keys, model requirements, one tool per tool node, valid supervisor membership, valid condition routing targets, exactly two managed edges for each condition node, and entry-to-`END` reachability. It also checks that:

- worker and supervisor nodes use an OpenAI, Anthropic, Google or OpenRouter chat model that can do what the node needs, and decision nodes use a decision model
- decision nodes set `inputKey`, `outputKey`, a valid `input_mode`, and 1 to 400 questions with unique names matching `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`
- condition nodes with `gt`, `gte`, `lt`, or `lte` have a numeric `value`, and any `source_path` has valid segments

Segmentation flows are ordinary workflows. The difference is the tool they call: versioned segmentation models are registered in the database and invoked through MCP. OCR flows work the same way, except the tool is `create_document_ocr` and the result stays attached to the source document as persisted text plus metadata.

## Pictures: search, chat, upload, OCR, and segmented results

![Pictures with the seeded images and their latest answers](/dashboard-docs.png)

- The search field in the top bar searches by meaning. It uses lexical ranking and can blend in semantic description matches when hybrid search is enabled.
- **Ask your pictures** opens a chat about the pictures of the organization. It answers using document descriptions, OCR text, and related segmentation context.
- **Sources**, below an answer, shows the pictures that it is based on, with their project and API key when available.
- **New chat** clears the current ephemeral session without changing the document library.
- **Add pictures** uploads one or more pictures into a project without binding them to an API key. **Read with** chooses the workflow or template that reads them, and **Do not read yet** only adds them.
- Click any picture to open its page. **Run again** repeats the workflow, and the menu beside it runs another one without changing the source key's saved assignment.

![Pictures with a search and the chat open, with the sources of its answer](/dashboard-docs-chat.png)

![The page of one picture with its answer, the text that was read and the outlines](/dashboard-docs-segmentation-detail.png)

- The page of a picture has its own address, `/pictures/<id>`. Beside the picture are the question, the answer with how sure it is, the reason, the text that was read and the things that were found.
- At rest, only the findings that the answer was decided from have an outline. Point at a row or at an area, use the arrow keys, or tap, to light one finding. Results from before places were stored show the lists without outlines.
- **Publish result** gives the picture a public address after you confirm it. **Stop publishing** closes that address. Someone who opened it in the last 5 minutes may still see the picture until their link expires.

- **Full text**, lower on the page, has the OCR results with the model, the text, the average confidence when available, and the raw JSON.
- **Segments** has the derived segmented images with the model and the prompt that made them.
- Segmentation outputs are stored as real documents, so they can be described, browsed, and reused in later workflows.
- OCR outputs are not separate documents; they are stored as rows in `document_ocr_results` so operators can review text extraction without creating duplicate media objects.

## Runs and realtime updates

![Runs with one run open and its steps](/dashboard-run-detail.png)

- The dashboard subscribes to `/api/realtime/dashboard` via Server-Sent Events.
- **Pictures** refresh when documents are created, OCR results are written, descriptions are written, or segmentation results are persisted.
- **Runs** refresh when a run is created, when steps change, and when the run finishes.
- The list shows the state of each run, its picture and answer, or why it failed. Click a run to see its steps with their time and **Output**, the **First state**, the **Final state** and the error.
- Decision steps show a table of answers with token usage and latency, read from the step's `__decision:<node_key>` provenance.

## How often people agreed

- On the page of a picture and in an open run, **Looks right** and **Wrong** say whether the answer is right. **Wrong** takes a note and the right answer. **Take back** ends a review; its record stays.
- **Agreed** in the list of workflows is the share of reviewed answers that people called right, such as "92% of 25". Press it to see the share for each version of the workflow, step and model.
- Only reviewed runs count. People look more at results that need review, so review some that were sure as well before you compare two versions.

## OCR and segmentation workflows

- `create_document_ocr` persists normalized text, the raw OCR payload, and optional average confidence for a document.
- Use a `condition` node when OCR routing can be handled with a deterministic rule like "contains URGENT".
- Use a `supervisor` when OCR needs semantic judgment, such as routing to billing vs operations specialists.
- Use a `decision` node followed by a numeric `condition` to gate OCR on image quality, as `Image Quality Gate` does.
- Versioned models in the `models` table can be marked as segmentation models and called from MCP.
- `create_document_segmentation` stores both the raw result payload and any derived segmented image.
- The seed includes `OCR Keyword Condition Router`, `OCR Review Supervisor`, `Image Quality Gate`, language segmentation, and semantic segmentation showcase workflows plus matching reusable templates, so you can test both blank-canvas editing and template-based starts immediately.
