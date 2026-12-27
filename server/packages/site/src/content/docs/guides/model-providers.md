---
title: Model Providers
description: What OpenAI, Anthropic, OpenRouter, TypeSafe and Replicate each run, which settings choose them, where your images go, and how to run with Anthropic only.
---

Worker nodes, supervisor nodes, document chat and workflow drafting run on OpenAI, on Claude through the Anthropic API, or on a model you choose from OpenRouter. Decision nodes run on OpenAI or on Jev from TypeSafe AI. The other model features each depend on one provider:

| Feature | OpenAI | Anthropic | OpenRouter | TypeSafe (Jev) | Replicate |
|---|---|---|---|---|---|
| Worker and supervisor nodes | Yes | Yes | Yes | No | No |
| Document chat and workflow drafting | Yes | Yes | Yes | No | No |
| Decision nodes | Yes | No | No | Yes ([images are experimental](/guides/decision-nodes/#image-decisions-are-experimental)) | No |
| Semantic document search (text embeddings) | Yes | No | No | No | No |
| Image and description embeddings, similar documents | No | No | No | No | Yes |
| OCR and segmentation | No | No | No | No | Yes |

There is no fallback between providers. If a feature's provider has no key, the feature stops with an error that names the missing setting.

## Keys

Set the key of each provider you use, on each service that calls it:

| Service | Settings |
|---|---|
| Agents (`models/agents/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `TYPESAFE_API_KEY` for the models your workflows use, and `OPENROUTER_DATA_POLICY` |
| API (`server/packages/api/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` for the models that chat and drafting use, and `OPENROUTER_DATA_POLICY` |
| MCP tools (`models/mcp/.env`) | `OPENAI_API_KEY` for semantic search, `REPLICATE_API_TOKEN` for embeddings, OCR and segmentation |

Every service starts without provider keys. A missing or refused key is reported when a feature needs it, and the message names the setting, never the key. When the agents have no key for a workflow's model, an upload or dashboard run stops before it appears in the **Runs** tab; look for the message in the agents log.

## Workflows

Pick the model on each worker or supervisor node in the workflow editor. The catalog includes these Claude models, all with image input:

| Provider | Model |
|---|---|
| `ANTHROPIC` | `claude-fable-5-2` |
| `ANTHROPIC` | `claude-opus-5-6` |
| `ANTHROPIC` | `claude-sonnet-5-6` |
| `ANTHROPIC` | `claude-haiku-5-5` |

One workflow can mix providers. Some details differ on Claude:

- `reasoning_effort` accepts `low`, `medium`, `high`, `xhigh` and `max`. `none` and `minimal` are rejected when you save.
- `max_output_tokens` includes the model's thinking. It defaults to 16,000.
- With `provider_strict_output`, limits that Claude's structured output cannot enforce, such as `maximum` or `maxItems`, are sent as descriptions. The worker still checks its final JSON against the whole `output_schema`.
- An image over Claude's size limits is scaled down or re-encoded before it is sent.
- Claude Fable 5.2 and Claude Opus 5.6 need 30-day data retention at Anthropic, so an organization with zero data retention cannot use them.

When a tool node records which model wrote something, as `create_document_description` does, change its `model_provider` and `model_name` constants together with the worker's model.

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

With OpenAI or Anthropic, one company sees your images and text. With OpenRouter, at least two do: OpenRouter, and the host that it picks for each request. Hosts have different rules. Some keep requests, and some train on them.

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

With OpenRouter, the model part is the model's ID: `OPENROUTER/mistralai/mistral-5-flash`. Chat needs a model with tool calls and structured output, and drafting needs structured output. These two settings do not need the model in the catalog.

When a provider limits requests or is away, chat and drafting try each model call up to four times, and start no attempt later than 20 seconds after the first. Then they say what happened.

Generated drafts use models from the drafting model's provider unless the description asks for another.

## Run with Anthropic only

1. Set `ANTHROPIC_API_KEY` on the agents and the API.
2. Set `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` to Claude models.
3. Set `DOCUMENT_SEARCH_MODE=lexical` on the MCP service. The default, `hybrid`, uses OpenAI text embeddings, and Anthropic has no embedding model.
4. In the workflows you use, pick Claude models and remove the nodes that need another provider: the embedding, OCR and segmentation tools, and decision nodes.

The starter workflow, **Describe and index images**, uses `gpt-4.1-mini` and Replicate embeddings. To run it on Claude, change the model of `describe`, change the `model_provider` and `model_name` constants of `save_description` to match, and remove `embed_document` and `embed_description`. Similar-document results need those embeddings, so they stay empty.

## Why Claude and OpenRouter are not in decision nodes

Decision nodes return probabilities that the provider measured. The Anthropic API returns none, so Claude models are left out. OpenRouter has a separate decisions endpoint that Arcnem Vision does not use yet, and its chat models give no such probabilities. See [Decision Nodes](/guides/decision-nodes/#model-records-and-adapters).
