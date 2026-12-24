---
title: Model Providers
description: What OpenAI, Anthropic, TypeSafe and Replicate each run, which settings choose them, and how to run with Anthropic only.
---

Worker nodes, supervisor nodes, document chat and workflow drafting run on OpenAI or on Claude through the Anthropic API. Decision nodes run on OpenAI or on Jev from TypeSafe AI. The other model features each depend on one provider:

| Feature | OpenAI | Anthropic | TypeSafe (Jev) | Replicate |
|---|---|---|---|---|
| Worker and supervisor nodes | Yes | Yes | No | No |
| Document chat and workflow drafting | Yes | Yes | No | No |
| Decision nodes | Yes | No | Yes ([images are experimental](/guides/decision-nodes/#image-decisions-are-experimental)) | No |
| Semantic document search (text embeddings) | Yes | No | No | No |
| Image and description embeddings, similar documents | No | No | No | Yes |
| OCR and segmentation | No | No | No | Yes |

There is no fallback between providers. If a feature's provider has no key, the feature stops with an error that names the missing setting.

## Keys

Set the key of each provider you use, on each service that calls it:

| Service | Settings |
|---|---|
| Agents (`models/agents/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `TYPESAFE_API_KEY` for the models your workflows use |
| API (`server/packages/api/.env`) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` for the models that chat and drafting use |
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

## Chat and drafting

Two settings on the API choose these models, each as `PROVIDER/model`:

```bash
DOCUMENT_CHAT_MODEL=ANTHROPIC/claude-opus-5-6
WORKFLOW_DRAFT_MODEL=OPENAI/gpt-4.1-mini
```

Generated drafts use models from the drafting model's provider unless the description asks for another.

## Run with Anthropic only

1. Set `ANTHROPIC_API_KEY` on the agents and the API.
2. Set `DOCUMENT_CHAT_MODEL` and `WORKFLOW_DRAFT_MODEL` to Claude models.
3. Set `DOCUMENT_SEARCH_MODE=lexical` on the MCP service. The default, `hybrid`, uses OpenAI text embeddings, and Anthropic has no embedding model.
4. In the workflows you use, pick Claude models and remove the nodes that need another provider: the embedding, OCR and segmentation tools, and decision nodes.

The starter workflow, **Describe and index images**, uses `gpt-4.1-mini` and Replicate embeddings. To run it on Claude, change the model of `describe`, change the `model_provider` and `model_name` constants of `save_description` to match, and remove `embed_document` and `embed_description`. Similar-document results need those embeddings, so they stay empty.

## Why Claude is not in decision nodes

Decision nodes return probabilities that the provider measured. The Anthropic API returns none, so Claude models are left out. See [Decision Nodes](/guides/decision-nodes/#model-records-and-adapters).
