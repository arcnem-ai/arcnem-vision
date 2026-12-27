---
title: Decision Nodes
description: Ask typed questions about one state value, get probabilities back, and route on them with a condition node.
---

A `decision` node asks a decision model one or more typed questions about a single state value, such as an uploaded image, OCR text, or a JSON object written by an earlier step. Instead of free text, it gets back numbers: a probability for a yes/no question, a choice with a probability for each value, or a score across ordered levels. A `condition` node can then branch on those numbers without another LLM call.

Use a decision node when you want a cheap, structured judgment, such as "is this image sharp enough to read?" or "which kind of document is this?". Use a `worker` when you need prose, tool calls, or reasoning over several steps.

## Configure a node

A decision node has:

- **Model**: a decision model. See [Model records and adapters](#model-records-and-adapters).
- **`inputKey`**: the state key to judge.
- **`outputKey`**: where the answers are written.
- **No tools.**

Its `config` holds:

| Field | Required | Meaning |
|---|---|---|
| `input_mode` | Yes | How to read the value at `inputKey`: `image_url`, `text`, or `json`. With `image_url` the runtime downloads the image, resizes it if needed, and sends it to the provider as a data URL; with `json` the value must be valid JSON. |
| `input_prompt` | No | Shared context sent before the input for every question. |
| `questions` | Yes | 1 to 400 questions. |

Each question has a `name`, a `type`, and `instructions`. Names must be unique within the node and match `^[a-zA-Z][a-zA-Z0-9_]{0,63}$`. Instructions are required.

```json
{
  "input_mode": "image_url",
  "questions": [
    {
      "name": "sharp",
      "type": "predicate",
      "instructions": "The image is in focus and its text or main subject is sharp enough to read."
    },
    {
      "name": "doc_type",
      "type": "choice",
      "instructions": "What kind of document is shown?",
      "choices": [
        { "value": "receipt" },
        { "value": "other", "description": "Anything that is not a receipt." }
      ]
    },
    {
      "name": "legibility",
      "type": "score",
      "instructions": "How readable is the main text?",
      "levels": [
        { "value": "unreadable" },
        { "value": "partly readable" },
        { "value": "clear" }
      ]
    }
  ]
}
```

In the dashboard, click **Decision** above the canvas, pick a model from the list (it only shows decision models), set the input and output keys and the input mode, then add questions in the questions editor.

## Question types

| Type | Extra fields | Answer |
|---|---|---|
| `predicate` | None | `probability`: how likely the statement in the instructions is true, from 0 to 1. |
| `choice` | `choices`: 2 to 255 unique values, each with an optional `description` | `choice`: the chosen value, `confidence`, and `probabilities` for each value. |
| `score` | `levels`: 2 to 10 unique levels ordered from low to high, each with an optional `description` | `score`: a fractional position on the level scale, where 0 is the first level; `confidence`; and `probabilities` for each level label. |

A predicate takes no choices or levels, a choice takes no levels, and a score takes no choices.

## Output

The node writes an object keyed by question name to `outputKey`. For the config above, with `outputKey` set to `quality`:

```json
{
  "sharp": { "type": "predicate", "probability": 0.93 },
  "doc_type": {
    "type": "choice",
    "choice": "receipt",
    "confidence": 0.88,
    "probabilities": { "receipt": 0.88, "other": 0.12 }
  },
  "legibility": {
    "type": "score",
    "score": 1.7,
    "confidence": 0.8,
    "probabilities": { "unreadable": 0.05, "partly readable": 0.2, "clear": 0.75 }
  }
}
```

An answer also has a `reason`, at most two sentences, when the model gives one. The three providers below do not document one today, so do not depend on it.

If the provider refuses a question, or an answer does not fit its question (a missing probability, a choice that is not one of the values, a number outside 0 to 1), the node fails and so does the run. Nothing partial is written.

## Route on an answer

Put a `condition` node after the decision node. Point `source_key` at the decision's `outputKey`, use `source_path` to reach the number, and compare it with `gt`, `gte`, `lt`, or `lte`:

```json
{
  "source_key": "quality",
  "source_path": "sharp.probability",
  "operator": "gte",
  "value": "0.8",
  "case_sensitive": false,
  "true_target": "extract_ocr",
  "false_target": "END"
}
```

`source_path` is a dot path. If the value at `source_key` is a JSON string, it is parsed first. A path that does not resolve, or a value that is not a number, fails the condition node instead of quietly taking the false branch. To branch on a choice, use `source_path: "doc_type.choice"` with `equals`.

The seeded **Image Quality Gate** workflow, and its public template, use exactly this shape: `quality_gate` (decision) asks whether the image is sharp, `route_quality` (condition) sends it to `extract_ocr` when `sharp.probability` is at least `0.8`, and otherwise ends the run. The seed includes one run that passes the gate and one that stops at it.

## Provenance and where to see it

Next to the answers, the node writes a provenance record to `__decision:<node_key>`:

```json
{
  "provider": "OPENAI",
  "model": "gpt-6-luna",
  "model_version": "gpt-6-luna",
  "adapter": "openai_decisions",
  "input_mode": "image_url",
  "questions": [ ... ],
  "usage": { "input_tokens": 1234, "cached_input_tokens": 0, "cache_write_tokens": 0 },
  "latency_ms": 412
}
```

It records the provider, the model the node selects, the version that the provider says answered (`model_version`, left out when the provider does not say), the adapter, the questions as they were asked, token usage, and latency. It never holds the input itself.

Both the answers and the provenance are stored in the step's `state_delta` in `agent_graph_run_steps` and in the run's `final_state`. That means:

- the dashboard's **Runs** section shows a table of answers with their probabilities, the provider and model version, token usage and latency for each decision step
- service API clients see them in the execution's `finalState` from `GET /api/service/workflow-executions/:id`

## When a run needs review

`GET /api/dashboard/results` lists what needs a person: failed runs and runs that need review. Nothing stores "needs review"; it follows from what the run recorded. A completed run needs review when one of these is true:

1. **A gate stopped it.** A condition node sent the run to `END`, so the steps after it did not run.
2. **A decision is uncertain.** It is less than 80% sure of its answer, the threshold of the Image Quality Gate. For a `predicate`, how sure it is means the larger of `probability` and 1 minus `probability`; for a `choice`, its `confidence`, or the probability of the chosen value; for a `score`, its `confidence`. When a condition node reads the answer, the workflow has its own threshold, and only rule 1 applies.
3. **The workflow asks for it.** A worker's structured output has `manual_review_required` or `needs_better_image` as its `finding_type` or `result_type`.

A condition that ends a run on purpose, for example because there is nothing more to do, counts as a gate too. To avoid that, send that branch to a last step instead of `END`.

A run needs a person only while it is the latest of its workflow on the same documents, and for **14 days** after its start. **Looks right** or **Wrong** ends it earlier, for the whole organization; the run then says who pressed it and when. A sure answer can be wrong too, so a run that is done has both buttons. Older runs stay under **Runs**. Failures of the same workflow with the same reason are one line with a count, so one refused key is one line and not hundreds. A workflow that fails every time also has a notice above the list, however old its runs are. See [When a provider refuses](/guides/model-providers/#when-a-provider-refuses).

The rule reads the workflow as it is now. If you change a condition or an output key, older runs follow the change.

## Model records and adapters

A decision node needs a model whose `config.decision_adapter` names an adapter that is known for the model's provider. There is no default and no fallback: a missing or unknown adapter fails validation. Worker and supervisor nodes, by contrast, need chat models, so a decision model does not appear in their model list.

The catalog ships three decision models. Pick the provider on each node through its model:

| Provider | Name | Type | `config` |
|---|---|---|---|
| `OPENAI` | `gpt-6-luna` | `decision` | `{ "decision_adapter": "openai_decisions" }` |
| `GOOGLE` | `gemini-decision-2` | `decision` | `{ "decision_adapter": "google_decisions" }` |
| `TYPESAFE` | `jev-1.16.0` | `decision` | `{ "decision_adapter": "typesafe_systemone" }` |

The `openai_decisions` adapter calls OpenAI's `POST /v1/decisions` and reads `OPENAI_API_KEY` from the agents service environment. The `google_decisions` adapter calls Google's `POST /v1beta/decisions` and reads `GEMINI_API_KEY`; see [Gemini Decision](#gemini-decision). The `typesafe_systemone` adapter calls TypeSafe's `POST /v1/systemone` and reads `TYPESAFE_API_KEY` from the same place. See [Jev from TypeSafe AI](#jev-from-typesafe-ai).

All follow the same rules: a 60 second limit per request, up to three attempts when the service is away or answers with a 5xx, 529 or rate limit (429), and no retry for a used-up quota or a refused key (401). If the provider asks for a wait, the retry comes after it; see [How a run ends](/architecture/#how-a-run-ends). An error names the status or the missing setting, never the input. When the provider gives an error code, such as `max_tokens_exceeded`, the agents log has it as `code` on the `provider request` line.

Claude models are not available in decision nodes. A decision answer carries probabilities that the provider measured, and the Anthropic API returns none: its Messages API has no log probabilities and no decision endpoint. A number that Claude writes about its own confidence is generated text, so Arcnem Vision does not present it as a probability. Use a Claude worker with an `output_schema` and a condition node when you need a choice without probabilities.

The other Gemini models, such as `gemini-helium`, are not available either. Google measures probabilities only in its Decisions API, which runs only the Gemini Decision models; the API that runs the other models returns none.

Models that a person adds from OpenRouter are not available in decision nodes either. OpenRouter has its own decisions endpoint, and Arcnem Vision has no adapter for it yet.

Graph code only talks to the `Decider` interface in `models/agents/clients/decider.go`:

```go
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error)
}
```

`clients.NewDecider` picks the adapter from the model record, and `clients.ValidateDecisionResult` checks every adapter's result against the questions before anything reaches state.

### Add an adapter

1. In `models/agents/clients`, implement `Decider` for the provider. Map each answer to a `DecisionAnswer`, set `Refused` for refusals, and fill `DecisionUsage`. Keep input content out of error messages.
2. In `decider.go`, add a constant for the adapter name, add it to `decisionAdapterProviders` with the provider it serves (this is what `DecisionAdapter` checks), and add a case to the switch in `NewDeciderAt`. In `model_client.go`, add the provider and the environment variable that holds its key to `apiKeySettings`, unless it is there already.
3. In `server/packages/shared/src/dashboard/workflow-model-compatibility.ts`, add the same name and provider to `DECISION_ADAPTERS`, so the dashboard and API offer the model for decision nodes.
4. Add a model record with `config.decision_adapter` set to the new name, for example in `CATALOG_MODELS` in `server/packages/db/src/catalog.ts`.
5. Add focused tests for the adapter's request and response mapping.

## Gemini Decision

`gemini-decision-2` is Google's decision model. It writes no text, so it is only offered for decision nodes. Google calls its probabilities calibrated; still measure your own thresholds, as described in [Calibration](#calibration).

- **The order of choices has no effect.** Google sorts the values of a `choice` by name before the model reads them.
- **A choice value has at most 128 characters**, without control characters such as line breaks, and with no spaces other than the plain one. Another value fails the node with an error that names the question. Use a short value with a description.
- **A `predicate` has a probability and no confidence**, as with the other providers. Google also sends a confidence for it, which is left out.
- **A blocked input fails the node.** When Google's filters stop a request, the error has the status `refused`.
- **Images** can be JPEG, PNG, WebP, HEIC or HEIF. A GIF is sent as a JPEG of its first frame.

Google does not say which version answered and reports no cached tokens, so `model_version` is left out and those counts stay 0. The Decisions API is in `v1beta`, so Google can still change it.

## Jev from TypeSafe AI

[Jev](https://docs.typesafe.ai) is a decision model. It writes no text, so it is only offered for decision nodes, not for workers, supervisors, document chat or workflow drafting. The catalog pins `jev-1.16.0`, which has long-term support, because the alias `jev-latest` can move to another version.

A `predicate` becomes Jev's yes/no question, `noul`. Jev returns a probability for it and no confidence, and Arcnem Vision shows none. `choice` and `score` come back with Jev's own confidence and probabilities, unchanged. Jev reports no cached tokens, so those counts stay 0.

### Image decisions are experimental

TypeSafe does not call image input ready for production yet, and its format, limits and accuracy can change between releases. Use `image_url` with Jev for trials, and measure it on your own images first.

The agents fit a copy of the image to Jev's limits. The stored original does not change:

- An image with a side over 1568 pixels is scaled down and sent as a JPEG. A GIF is sent as a JPEG of its first frame. Transparent parts become white in a JPEG, and a photo with an EXIF rotation is turned upright.
- An image with a side under 280 pixels fails the node with an error that gives its size. It is not scaled up, because added pixels hide that the image is too small to judge. The same applies to a long, narrow image whose short side falls under 280 pixels once it is scaled down.
- Other formats, such as WebP and HEIC, fail with an error. Convert them to PNG or JPEG before the upload.

### Known weak spots

- **It does not count reliably.** Count in a tool, or ask one question per item.
- **It leans toward the first option of a choice.** The options are sent in the order you set. Change the order and check that the answer stays the same.
- **Text inside the image or the input can move its answer.** A document can contain text written to do that.

Never let its answer alone approve something that cannot be undone. Put a person or a deterministic check in between. TypeSafe keeps a longer list in [Model jaggedness](https://docs.typesafe.ai/model-jaggedness).

## Cost

OpenAI prices `gpt-6-luna` decisions at $0.10 per million uncached input tokens, with no charge for output. `input_tokens` in the provenance already includes `cached_input_tokens` and `cache_write_tokens`. All questions in one node share one request and one copy of the input, so asking another question in the same node usually costs less than adding a second node that sends the same image again. Check the token counts on real runs before estimating volume.

Google prices `gemini-decision-2` at $0.10 per million input tokens on its paid tier, with no charge for output. Each question adds the tokens of its own text.

TypeSafe prices `jev-1.16.0` at $0.042 per million input tokens from January 1, 2027 (half that until then), with no charge for output. Images count as input tokens.

## Calibration

Treat the probabilities as scores to compare, not as calibrated odds. They may not be calibrated, and different question types can disagree about the same thing: one tester saw a choice question report 98% while a predicate reported about 70% for a coin that came up heads 70% of the time. Pick thresholds such as `0.8` from your own measurements, on a sample of your own inputs, and re-check them when you change the model or the question wording.
