---
title: Deploy on Railway
description: Run Arcnem Vision on Railway from the template, with your own S3-compatible bucket.
---

The Railway template deploys the whole service in one project. You bring an S3-compatible bucket and your model provider keys.

| Service | What it runs |
| --- | --- |
| `vision-api` | The API. Before each deploy it runs migrations and the [production bootstrap](/reference/commands/#production-bootstrap). |
| `vision-dashboard` | The operator dashboard, the only public service besides the API. |
| `vision-agents` | Workflow execution. |
| `vision-mcp` | The internal analysis tools. |
| `pgvector` | Postgres with pgvector, on a volume. |
| `redis` | Realtime updates and caching. |
| `inngest`, `inngest-postgres`, `inngest-redis` | A self-hosted Inngest server for queued work. |

The services reach each other over Railway's private network. Only the API and the dashboard get public domains.

## Before you start

You need:

- **A bucket** on any S3-compatible storage, such as Cloudflare R2, Amazon S3 or Backblaze B2, and an access key that can read and write it. Images are uploaded straight from the browser to the bucket, so it must accept requests from the dashboard (see [Allow uploads from the dashboard](#allow-uploads-from-the-dashboard)).
- **No public access on the bucket.** Leave out an R2 custom domain, an `r2.dev` URL or a policy for anonymous reads: public access opens every picture to anyone who has its object key, whether it is published or not. The API serves the pictures that you publish. See [Who can open a picture](#who-can-open-a-picture).
- **An OpenAI API key** for the starter workflow, semantic search and decision nodes, and for chat and workflow drafting by default.
- **A Replicate API token** for embeddings, OCR and segmentation, including the starter workflow's embeddings.
- **An Anthropic API key** if you want Claude models. It can be your only provider key: see [Run with one key](/guides/model-providers/#run-with-one-key).
- **A Gemini API key** if you want Gemini models. It can also be your only provider key.
- **An OpenRouter API key** if you want models through OpenRouter. Read [Where your images go](/guides/model-providers/#where-your-images-go) first.

With Cloudflare R2, the endpoint is `https://<account-id>.r2.cloudflarestorage.com` and the region is `auto`.

## Deploy the template

Open the [Arcnem Vision template](https://railway.com/deploy/arcnem-vision) (also linked from the **Deploy on Railway** button in the README) and fill in the variables:

| Variable | Service | Value |
| --- | --- | --- |
| `BOOTSTRAP_OWNER_EMAIL` | `vision-api` | Your email. This account becomes the first owner. Needed only for the first deploy. |
| `BOOTSTRAP_ORGANIZATION_NAME` | `vision-api` | The name of your organization. Needed only for the first deploy. |
| `AUTH_EMAIL_DELIVERY` | `vision-api` | `log` to read sign-in codes from the deploy logs, or `resend` to email them (also set `RESEND_API_KEY` and `TRANSACTIONAL_EMAIL_ADDRESS`). |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `vision-api` | Your bucket. The other services use the same values. |
| `S3_USE_PATH_STYLE` | `vision-api` | `true` for R2 and most S3-compatible stores. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | `vision-api` | The keys of the providers you use. Shared with the agents and tools. |
| `OPENROUTER_DATA_POLICY` | `vision-api` | Which OpenRouter hosts may see your images and text. The default, `zdr`, is the strictest. Shared with the agents. |
| `TYPESAFE_API_KEY` | `vision-agents` | Your TypeSafe key, if decision nodes use Jev. |
| `DOCUMENT_CHAT_MODEL`, `WORKFLOW_DRAFT_MODEL` | `vision-api` | The chat and drafting models, as `PROVIDER/model`. Each needs its provider's key. |
| `DOCUMENT_SEARCH_MODE` | `vision-mcp` | `hybrid`, or `lexical` to search without OpenAI embeddings. |
| `REPLICATE_API_TOKEN` | `vision-mcp` | Your Replicate token. |

Secrets such as the auth secret, database password, webhook encryption key, internal service token and Inngest keys are generated for you.

When the deploy finishes, the API has created your owner account, an organization, a **Default Project** and a starter workflow, **Describe and index images**. Redeploys keep the model and tool catalog up to date and skip the owner step, because an owner exists. After the first deploy you can remove both `BOOTSTRAP_` variables. Changing `BOOTSTRAP_OWNER_EMAIL` later does not create a second owner: the deploy log says it is ignored. Invite other people from the dashboard instead.

## Allow uploads from the dashboard

Once the dashboard has its domain, add a CORS rule to the bucket that allows it to `PUT` and `GET`. In R2, open the bucket's **Settings**, then **CORS policy**:

```json
[
  {
    "AllowedOrigins": ["https://<your-dashboard-domain>"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

Uploads through the API with a workflow key don't need this. Only the browser does.

## Who can open a picture

This holds when the bucket has no public access:

- **Every picture is opened through a signed link** that works for 5 minutes. The API and the dashboard give one only to a member or a key that may read the picture. The links that a workflow run makes for its models and tools work for 15 minutes. Anyone who has a signed link can open it until it expires, and it cannot be ended earlier.
- **A published picture also has a public address** in the API, `https://<your-api-domain>/api/public/documents/<document-id>`. Anyone can open it without signing in. The API checks on every request that the picture is published, and then redirects to a signed link of 5 minutes.
- **Taking a picture back closes its public address at once.** A signed link that was handed out just before still works until its 5 minutes are over. A copy that someone saved is out of reach.
- **A mask picture is a document of its own.** A segmentation of a published picture is published too, and stays published until you take it back itself.

The API cannot see whether the bucket has public access. To check, open a signed link without everything from the `?` on: the storage must refuse it.

### Close a bucket that was public

Earlier versions asked for a public base URL of the bucket and used it for published pictures. While that public access is on, every object can be opened by its old address, also a picture that was taken back or never published. Close it once per deployment. No picture is moved, copied or changed, and no database row changes.

1. Deploy this version. Published pictures have their new address from then on, and the old addresses still work.
2. List the published pictures, whose old addresses are the ones that people may use: `SELECT id, object_key FROM documents WHERE visibility = 'public';`
3. Replace the old addresses wherever you shared them, such as on a website. The new one is the `publicUrl` in the API, or **Copy public address** on the page of the picture.
4. Turn off public access to the bucket. In R2, remove the custom domain and disable the `r2.dev` URL in the bucket's **Settings**. On other storage, remove the policy for anonymous reads. If a CDN was in front of the bucket, clear its cache.
5. Check that an old address is refused, that a published picture opens at its new address, and that the dashboard still shows pictures.
6. Remove `S3_PUBLIC_BASE_URL` from `vision-api`. Nothing reads it any more.

From step 4 on, every old address is closed, also those of published pictures. To go back, turn public access on again.

## Sign in

Open the dashboard and sign in with the owner email. With `AUTH_EMAIL_DELIVERY=log`, the code appears in the `vision-api` deploy logs as `[auth] sign-in OTP for <email>`. Anyone who can read those logs can sign in, so switch to `resend` before you share the project with anyone.

Sign-up and organization creation are off. The owner invites everyone else.

## Try it

- In the dashboard, open **Pictures**, upload an image, and run **Describe and index images** on it.
- Or create a workflow key under **Keys** and upload through the API. Workflow key uploads run the key's workflow automatically. See the [API reference](/reference/api/).

Each run's steps are shown under **Runs**.

## Keep in mind

- Railway builds the application services from the Arcnem Vision repository. Pinning or updating them follows Railway's usual source settings.
- The pgvector, Redis and Inngest data live on Railway volumes. Back up `pgvector` like any production database.
- `vision-api`, `vision-agents` and `vision-mcp` need the same `MCP_INTERNAL_TOKEN`, at least 32 characters (the template generates it). They refuse to start without it, and `vision-mcp` answers only callers that send it. They also refuse the example value from the repository, which is public.
- Release `vision-api`, `vision-agents` and `vision-mcp` together, and roll them back together too: they must agree on how they call each other. A workflow run that calls a tool during those minutes can fail. Start it with **Run again** in the dashboard when all three are up.
- `vision-agents` needs `AGENTS_ORG_CONCURRENCY_LIMIT`, the number of graph runs one organization can execute at the same time (the template sets `4`). Runs over the limit wait in the queue. The agents refuse to start without it, and a change takes effect when the agents restart.
- `SENTRY_DSN` on `vision-agents` is optional. With it, the agents send one message a day for each workflow that keeps failing. See [When a provider refuses](/guides/model-providers/#when-a-provider-refuses).
- Leave `INNGEST_DEV` unset on every deployed service. The Go SDK treats any value, even `0`, as dev mode, so the agents refuse to start with `0` or `false`.
