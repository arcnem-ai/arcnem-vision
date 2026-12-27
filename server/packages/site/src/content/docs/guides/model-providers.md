---
title: Model Providers
description: What OpenAI, Anthropic, Google, OpenRouter, TypeSafe and Replicate each run, which settings choose them, where your images go, and how to run with one key.
---

Worker nodes, supervisor nodes, document chat and workflow drafting run on OpenAI, on Claude through the Anthropic API, on Gemini through the Google API, or on a model you choose from OpenRouter. Decision nodes run on OpenAI, on Gemini Decision from Google, or on Jev from TypeSafe AI. The other model features each depend on one provider:

| Feature | OpenAI | Anthropic | Google | OpenRouter | TypeSafe (Jev) | Replicate |
|---|---|---|---|---|---|---|
| Worker and supervisor nodes | Yes | Yes | Yes | Yes | No | No |
| Document chat and workflow drafting | Yes | Yes | Yes | Yes | No | No |
| Decision nodes | Yes | No | Yes ([Gemini Decision](/guides/decision-nodes/#gemini-decision)) | No | Yes ([images are experimental](/guides/decision-nodes/#image-decisions-are-experimental)) | No |
| Semantic document search (text embeddings) | Yes | No | No | No | No | No |
| Image and description embeddings, similar documents | No | No | Yes ([Gemini Embedding 2](#embedding-models)) | No | No | Yes |
| OCR and segmentation | No | No | No | No | No | Yes |

There is no fallback between providers. If a feature's provider has no key, the feature stops with an error that names the missing setting.

## Keys

Set the key of each provider you use, on each service that calls it:

| Service | Settings |
|---|---|
| Agents (`models/agents/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `TYPESAFE_API_KEY` for the models your workflows use, and `OPENROUTER_DATA_POLICY` |
| API (`server/packages/api/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` for the models that chat and drafting use, and `OPENROUTER_DATA_POLICY` |
| MCP tools (`models/mcp/.env`) | `OPENAI_API_KEY` for semantic search, `REPLICATE_API_TOKEN` for embeddings, OCR and segmentation, `GEMINI_API_KEY` for Gemini embeddings |

`GEMINI_API_KEY` is a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Google Cloud credentials and `GOOGLE_API_KEY` are not read.

Every service starts without provider keys. A missing or refused key is reported when a feature needs it, and the message names the setting, never the key. When the agents have no key for a workflow's model, every run of it fails at once, and its error in the **Runs** tab names the missing setting.

### When a provider refuses

A failed run says why in words, beside the full error:

| Reason | When |
|---|---|
| The provider refused the key | 401, or a 403 that is about the key. An unsupported region, and any 403 of OpenRouter, is not |
| The account has no credit left or reached its limit | 402, a 429 that says the quota is used up, or Anthropic's "You have reached your specified API usage limits" |
| The provider does not offer the model | 404, or an answer that says the model does not exist |
| The provider did not answer | A 5xx, a time-out or a lost connection, after the repeats |

Each names the provider and the setting of the key, such as `OPENAI_API_KEY`, and never the key.

**Overview** has a notice while the last three or more runs of a workflow all failed, and already after one run when the provider refuses the key. It says which workflow, why, since when and how many runs, and links to those runs. The warning goes away with the next run that works. After you set a key that works and restart the service, an owner or admin can choose **Run again** there: the newest failed runs start again, as many as you say and at most 500 at once. When the key was refused or the credit was used up, start with one: it shows whether the fix worked. While failed runs are left, a calm line keeps **Run again** for an owner or admin, also when newer runs worked. Each picture is read once, also when it failed several times. A picture that has a newer run is left out.

To hear about it outside the dashboard, set `SENTRY_DSN` on the agents. They send one message per workflow and reason per UTC day, with the ID of the workflow, the reason, the provider, the name of the setting and the number of runs. Without `SENTRY_DSN` nothing is sent.

## Workflows

Pick the model on each worker or supervisor node in the workflow editor. The catalog includes these Claude and Gemini models, all with image input:

| Provider | Model |
|---|---|
| `ANTHROPIC` | `claude-fable-5-2` |
| `ANTHROPIC` | `claude-opus-5-6` |
| `ANTHROPIC` | `claude-sonnet-5-6` |
| `ANTHROPIC` | `claude-haiku-5-5` |
| `GOOGLE` | `gemini-4-carbon` |
| `GOOGLE` | `gemini-4-neon` |
| `GOOGLE` | `gemini-helium` |
| `GOOGLE` | `gemini-4-hydrogen` |

One workflow can mix providers. Some details differ on Claude:

- `reasoning_effort` accepts `low`, `medium`, `high`, `xhigh` and `max`. `none` and `minimal` are rejected when you save.
- `max_output_tokens` includes the model's thinking. It defaults to 16,000.
- With `provider_strict_output`, limits that Claude's structured output cannot enforce, such as `maximum` or `maxItems`, are sent as descriptions. The worker still checks its final JSON against the whole `output_schema`.
- An image over Claude's size limits is scaled down or re-encoded before it is sent.
- Claude Fable 5.2 and Claude Opus 5.6 need 30-day data retention at Anthropic, so an organization with zero data retention cannot use them.

Some details differ on Gemini:

- `reasoning_effort` depends on the model, and none of them has `none` or `max`:

  | Model | `reasoning_effort` |
  |---|---|
  | `gemini-4-carbon` | `low`, `medium`, `high` |
  | `gemini-4-neon`, `gemini-4-hydrogen` | `low`, `medium`, `high`, `xhigh` |
  | `gemini-helium` | `minimal`, `low`, `medium`, `high`, `xhigh` |

  Saving a workflow and starting a run refuse the others. The values come from `reasoning_efforts` in the model record's `config`, which works for every provider.
- `max_output_tokens` includes the model's thinking. Without it, Google's own limit applies.
- `output_tokens` in the agents log includes thinking, as with the other providers.
- Images can be JPEG, PNG, WebP, HEIC or HEIF. A GIF is sent as a JPEG of its first frame, and an image over 7.5 MB is scaled down or re-encoded.
- An answer that reaches Google's limit for one call (`requires_continuation`) ends the node with an error. It is not continued.
- An answer that Google's filters block counts as refused and is not tried again.

When a tool node records which model wrote something, as `create_document_description` does, change its `model_provider` and `model_name` constants together with the worker's model.

## Segmentation models

A `create_document_segmentation` tool node names its model in the constants `model_provider`, `model_name` and `model_version`. The catalog has three:

| Provider and model | Choose it when | Input | Result |
|---|---|---|---|
| `REPLICATE` / `vufinder/sam3` | You can name what to find. The first choice for new workflows, and the only one that gives the pixels of each object. | `text_prompt`, `confidence_threshold` (0.5) | Each object with a score, a box and its pixels |
| `REPLICATE` / `tmappdev/lang-segment-anything` | An existing workflow uses it. | `text_prompt` | Only a picture of the mask |
| `REPLICATE` / `cjwbw/semantic-segment-anything` | You want every region labeled and have no prompt. | none | The model's own JSON and a picture. The slowest and most expensive of the three. |

### SAM 3

SAM 3 is a model of Meta that finds every object that fits a text prompt. Set these fields in the tool node:

| Field | Value |
|---|---|
| `model_provider` | `_const:REPLICATE` |
| `model_name` | `_const:vufinder/sam3` |
| `model_version` | `_const:1bf97763d5dfd3a1584adca913a8ef4b43c684fca97e04e39e4c50a3a5e09650` |
| `input_params.text_prompt` | A state key that holds the prompt, or `_const:` and a fixed one, such as `_const:pallet` |

A prompt is one short noun phrase. One call finds all objects that match it; use one tool node for each kind of thing. A call without a prompt fails before anything is sent. A workflow that used `lang-segment-anything` only needs the new constants, unless it reads `result`.

The result has one entry per object, and an image without the object gives an empty list:

```json
{ "masks": [{ "label": "pillow", "score": 0.945, "box": [0.672, 0.603, 0.752, 0.674], "rle": { "size": [1024, 1024], "counts": "..." } }] }
```

`box` is left, top, right and bottom as fractions of the image. `rle` is the mask in COCO's compressed run-length encoding, which `pycocotools` reads; `size` is the height and width of the copy that the model got, at most 1024 pixels on the longer side. The picture with the objects marked is saved as a document, as with the other models.

What to know before you use it:

| | SAM 3 on Replicate |
|---|---|
| Key on the MCP service | `REPLICATE_API_TOKEN` |
| Cost | About $0.0022 per run, billed by the second |
| Time | About 3 seconds. The first run after a quiet time can wait more than five minutes for a machine. |
| Time limit in the catalog | 420 seconds |
| Number of objects | More than 150; the size of the answer is the limit |
| `confidence_threshold` | Leaves out objects with a lower score |
| Nothing found | An empty list |
| Who runs it | [VuFinder](https://replicate.com/vufinder/sam3), which is not part of Meta or Replicate, packaged it. The catalog pins one version, so a new one of theirs changes nothing here. |

The price and the time are from the pages of Replicate, read on 2026-12-24. The real time and an estimate of the cost of each call are in `model_inference_calls`.

Meta's [SAM License](https://github.com/facebookresearch/sam3/blob/main/LICENSE) covers the model. It allows commercial use and forbids some uses, among them military, weapons, nuclear and espionage.

## Embedding models

An embedding is a list of numbers that stands for an image or a text. Similar documents are found by comparing them. The tools `create_document_embedding`, `create_description_embedding`, `find_similar_documents` and `find_similar_descriptions` use CLIP unless the node names another model:

| Field | CLIP on Replicate (default) | Gemini Embedding 2 |
|---|---|---|
| `model_provider` | leave out, or `_const:REPLICATE` | `_const:GOOGLE` |
| `model_name` | leave out, or `_const:openai/clip` | `_const:gemini-embedding-2` |
| `model_version` | leave out | leave out |
| Key on the MCP service | `REPLICATE_API_TOKEN` | `GEMINI_API_KEY` |
| Length of a description that it reads | 77 tokens | 8,192 tokens |
| Cost | Replicate names no price | About $0.00012 per image, and $0.20 per million tokens of text |

Google's price and limit are from its pages, read on 2026-12-25.

**Embeddings of two models cannot be compared.** Each is stored with its model, and a search compares only those of one model:

- A document can have both. Add a second `create_document_embedding` node with the constants of the other model.
- `find_similar_documents` needs the same constants as the node that made the embeddings. When the document has no embedding of that model, it finds nothing.
- Documents that were embedded with CLIP only do not appear in a search with Gemini. Run them through the workflow again first.
- An embedding whose length is not the model's `embedding_dim` is refused and not stored.

Descriptions are embedded in the form that Google names for comparing texts with each other. Document search does not use these embeddings; it uses OpenAI's.

## Models through OpenRouter

One OpenRouter key runs models of many companies. The catalog starts with none of them; add the ones you want:

1. In the workflow editor, select a worker or supervisor node and click **Add a model from OpenRouter**.
2. Enter the model's ID from [openrouter.ai/models](https://openrouter.ai/models), such as `mistralai/mistral-5-flash`.
3. Select the model on the node.

Only an owner or admin of an organization can add a model. Other members do not see the form, but can use a model that is there. A model you add is available to every organization of the installation. Adding it needs no key; running it needs `OPENROUTER_API_KEY` on the agents.

Every organization's runs are paid from the account of that key, so set a spending limit on the key in OpenRouter. With `AUTH_ENABLE_ORGANIZATION_CREATION=true`, any user can create an organization, become its owner, and add models.

The dashboard asks OpenRouter what each host of the model can do and stores the answer with the model. A node's model list only has models that can do what the node needs:

| The node | The model needs |
|---|---|
| Reads an image, or belongs to a supervisor that does | Image input |
| Worker with tools | Tool calls |
| Supervisor | A host that can be made to call one tool |
| `provider_strict_output` | Structured output |
| `reasoning_effort` | Reasoning |

One host must do all of it, except that image input counts for the whole model. Saving a workflow and starting a run check the same rules. When OpenRouter's hosts change, or you change `OPENROUTER_DATA_POLICY`, add the model again to update what is stored.

A step in the run details shows the model and the host that answered each call, the tokens, and the cost in US dollars when OpenRouter gives it. The record is in the run's state at `__model:<node_key>`. A step that failed or ran out of time has the record too, with the calls that were answered before the failure.

An error says what to correct: no credit left, a spending limit that is used up, a refused key, or no host that fits the request and the data policy. A host that is away is tried again, as with the other providers. OpenRouter gives the same status (503) when hosts are away and when no host follows the data policy, so that message names both.

## Where your images go

With OpenAI, Anthropic or Google, one company sees your images and text. With OpenRouter, at least two do: OpenRouter, and the host that it picks for each request. Hosts have different rules. Some keep requests, and some train on them.

**With Google, use a paid account for private images.** On the free tier, Google uses what you send, and the answers, to improve its products. On the paid tier it does not, but it keeps prompts and answers for a limited time to look for abuse. Google also stores each request of its Interactions API by default; Arcnem Vision always turns that off (`store: false`).

Google also caches the start of prompts, which can include your images, and `store: false` does not turn that off. With Gemini 4 models, parts of this cache may be on Google's disks for up to 12 hours, also on the paid tier. With Gemini 3 and earlier models it stays in memory. Only a project with a zero data retention exception that Google approved keeps Gemini 4's cache off the disks. See Google's [zero data retention page](https://ai.google.dev/gemini-api/docs/zdr).

`OPENROUTER_DATA_POLICY` limits which hosts OpenRouter may pick. Set it to the same value on the agents and the API:

| Value | Hosts that may see your images and text |
|---|---|
| `zdr` (default) | Only hosts that OpenRouter lists for zero data retention. This is the strictest setting. |
| `deny` | Hosts that OpenRouter lists as not collecting your data. Zero retention is not required, so a host may keep requests for a time. |
| `allow` | Every host, including those that keep your data or train on it. |

If no host fits, the request fails. It never goes to a host outside the policy.

**`zdr` has one exception that you must close in your OpenRouter account.** OpenRouter also allows hosts with *Safety Retention* under zero data retention, unless your account forbids it. Such a host may keep any request for a time to look for abuse, but not for training. Google's hosts, for example, may keep flagged prompts for up to 90 days. A request cannot turn this off. To exclude these hosts, choose **ZDR only** in OpenRouter's [privacy settings](https://openrouter.ai/settings/privacy). Self-serve accounts allow Safety Retention until you do. The node inspector names the hosts of a model that have it.

OpenRouter itself says that it does not keep prompts unless you opt in to logging, except for what its screening for child sexual abuse material flags. These are statements of OpenRouter and its hosts; Arcnem Vision cannot check them. If only one company may see your images, use its own API.

Images are sent as data, never as links to your storage. When a text or a tool result holds a signed storage link, workflows replace it with `[link removed]` before a model reads it. The link stays in the workflow's state, where later steps use it.

## Chat and drafting

Two settings on the API choose these models, each as `PROVIDER/model`:

```bash
DOCUMENT_CHAT_MODEL=ANTHROPIC/claude-opus-5-6
WORKFLOW_DRAFT_MODEL=OPENAI/gpt-4.1-mini
```

A Gemini model is `GOOGLE/` and its name: `GOOGLE/gemini-helium`. With OpenRouter, the model part is the model's ID: `OPENROUTER/mistralai/mistral-5-flash`. Chat needs a model with tool calls and structured output, and drafting needs structured output. These two settings do not need the model in the catalog.

When a provider limits requests or is away, chat and drafting try each model call up to four times, and start no attempt later than 20 seconds after the first. Then they say what happened.

Generated drafts use models from the drafting model's provider unless the description asks for another.

## Run with one key

An Anthropic key or a Google key can be the only one:

1. Set `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` on the agents and the API.
2. Set `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` to Claude or Gemini models.
3. Set `DOCUMENT_SEARCH_MODE=lexical` on the MCP service. The default, `hybrid`, uses OpenAI text embeddings, and no other model can replace them there.
4. In the workflows you use, pick Claude or Gemini models and remove the nodes that need another provider: the OCR and segmentation tools, and with Anthropic the embedding tools. With Google, set the embedding tools to [Gemini Embedding 2](#embedding-models) and `GEMINI_API_KEY` on the MCP service. Decision nodes can run on `gemini-decision-2` with the Google key; remove them when Anthropic is the only provider.

The starter workflow, **Describe and index images**, uses `gpt-4.1-mini` and Replicate embeddings. To run it on Claude or Gemini, change the model of `describe`, change the `model_provider` and `model_name` constants of `save_description` to match, and remove `embed_document` and `embed_description`, or with a Google key set them to Gemini Embedding 2. Without them, similar-document results stay empty.

## Why Claude and OpenRouter are not in decision nodes

Decision nodes return probabilities that the provider measured. The Anthropic API returns none, so Claude models are left out. Google returns them only for its Gemini Decision models, so the other Gemini models are left out too. OpenRouter has a separate decisions endpoint that Arcnem Vision does not use yet, and its chat models give no such probabilities. See [Decision Nodes](/guides/decision-nodes/#model-records-and-adapters).
