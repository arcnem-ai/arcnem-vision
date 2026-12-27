---
title: クイックスタート
description: コアサービスをローカルで起動し、ダッシュボードまたはワークフローAPIキー経由で画像ワークフローを試す方法。
---

:::tip[まずはコアサービスから触るのがおすすめです]
ダッシュボードとサーバー側の処理基盤から Arcnem Vision を試してください。まずは「画像を取り込む → ワークフローを動かす → 結果と実行履歴を見る」という流れから試してください。
:::

## 必要条件

- Docker + Docker Compose
- Bun
- Go 1.27+（エージェント、MCP）
- CompileDaemon（`go install github.com/githubnemo/CompileDaemon@latest`）
- Tilt


## 1. クローンと設定

```bash
git clone https://github.com/arcnem-ai/arcnem-vision.git
cd arcnem-vision
```

すべての `.env.example` を `.env` にコピーします。

```bash
cp server/packages/api/.env.example server/packages/api/.env
cp server/packages/db/.env.example  server/packages/db/.env
cp server/packages/dashboard/.env.example server/packages/dashboard/.env
cp models/agents/.env.example       models/agents/.env
cp models/mcp/.env.example          models/mcp/.env
```

外部サービスのキーを設定します。

- **[OpenAI APIキー](https://platform.openai.com/api-keys)** → `models/agents/.env` の `OPENAI_API_KEY`
- **同じOpenAIキーを使う場合（推奨）** → ダッシュボードのコレクションチャットとAIワークフロー下書き生成用に `server/packages/api/.env` の `OPENAI_API_KEY`
- **[Anthropic APIキー](https://platform.claude.com/docs/en/manage-claude/api-keys)（任意）** → ワークフローでClaudeを使うなら `models/agents/.env`、チャットや下書き生成をClaudeで動かすなら `server/packages/api/.env` の `ANTHROPIC_API_KEY`
- **[Gemini APIキー](https://aistudio.google.com/apikey)（任意）** → ワークフロー、decisionノード、チャット、下書き生成でGeminiを使うなら、同じ2つのファイルの `GEMINI_API_KEY`。Geminiの埋め込みを使うなら `models/mcp/.env` にも設定します。無料枠では、送った内容がGoogleの製品改善に使われます
- **[OpenRouter APIキー](https://openrouter.ai/settings/keys)（任意）** → 同じ2つのファイルの `OPENROUTER_API_KEY`。1つのキーで多くの会社のモデルを使えます。OpenRouterと、OpenRouterが選ぶホストが画像を見ることになるので、先に[画像の送り先](/ja/guides/model-providers/#画像の送り先)を読んでください
- **[TypeSafe APIキー](https://console.typesafe.ai)（任意）** → decisionノードでJevを使うなら `models/agents/.env` の `TYPESAFE_API_KEY`
- **同じOpenAIキー** → 意味検索（MCP、サービスAPI、コレクションチャット）用に `models/mcp/.env` の `OPENAI_API_KEY`
- **[Replicate APIトークン](https://replicate.com/account/api-tokens)** → `models/mcp/.env` の `REPLICATE_API_TOKEN`

チャットと下書き生成のモデルは、`server/packages/api/.env` の `DOCUMENT_CHAT_MODEL` と `WORKFLOW_DRAFT_MODEL` で選びます（例: `ANTHROPIC/claude-opus-5-6`、`GOOGLE/gemini-helium`、`OPENROUTER/mistralai/mistral-5-flash`）。各プロバイダーでできることと、AnthropicまたはGoogleのキーだけで動かす方法は[モデルプロバイダー](/ja/guides/model-providers/)を参照してください。

それ以外はローカル開発向けにほぼ初期設定済みです。Postgres、Redis、S3互換ストレージは `docker-compose.yaml` から起動されます。

## 2. スタックを起動

```bash
tilt up
```

Tilt が依存サービスの起動、マイグレーション、各アプリの立ち上げまでまとめて面倒を見ます。API、ダッシュボード、エージェント、MCP、Inngest、ドキュメントサイトが一緒に起動します。ログ確認や手動ジョブの実行は Tilt UI（`http://localhost:10350`）から行えます。

## 3. データベースをシード

Tilt UI で **seed-database** を実行します。

シードでは次のものが用意されます。

- デモ用の組織、プロジェクト、ワークフローキー、サービスキー、APIキー
- 編集可能なワークフローと再利用できるテンプレート
- 説明文生成、OCR、品質判定、セグメンテーション向けのサンプル画像
- OCR結果、説明文、埋め込み、セグメンテーション、実行履歴のサンプル
- ローカル開発用のダッシュボードセッション

`server/packages/api/.env.example` では `API_DEBUG=true` が有効になっているので、シード後はダッシュボードがローカル用セッションに入れる状態になります。デバッグモードはローカル専用で、`BETTER_AUTH_BASE_URL` がローカルの `http://` URLでない場合、有効にしたままではAPIが起動しません。


## 4. まず見るべきコア体験

1. `http://localhost:3001` を開きます。
2. **Keys** で、シード済みワークフローキー、サービスキー、割り当て済みワークフローを確認します。
3. **Workflows** で、**New workflow** からテンプレートや **Generate with AI** で作成するか、**Edit** でグラフの中身を確認します。
4. **Pictures** で、シード済みドキュメントを見るか、新しい画像をダッシュボードから追加します。
5. **Runs** で、実行を開き、各ステップ、最初と最後の状態、実行時間、エラーを確認します。

## 5. 2つの取り込み経路を試す

### ワークフローAPIキー経路

ワークフローAPIキーを使うと、自動処理の流れを確認できます。

```bash
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345}'
```

続いて返ってきた S3 URL に画像をアップロードし、最後に `/api/uploads/ack` を呼びます。`ack` でオブジェクト検証とドキュメント作成が行われ、そのワークフローキーに割り当てられたワークフローが `document/process.upload` としてキューに入ります。

### ダッシュボード経路

**Pictures** からは、運用担当者が単発で画像を投入できます。

1. **Add pictures** をクリックし、画像を1枚以上選びます。
2. プロジェクトと、**Read with** で読み取りに使うワークフローを選びます。
3. **Add and read** をクリックします。
4. 画像を開いて結果を確認します。**Run again** は同じワークフローを再実行し、隣のメニューからは別のワークフローを実行できます。

この経路は、スポット確認、比較検証、再実行に向いています。ワークフローキーにひもづく自動処理とは切り離されているため、既存運用を崩さずに同じ画像へ別のワークフローを試せます。

## ヘルスチェック

```text
GET http://localhost:3000/health   # API
GET http://localhost:3020/health   # Agents
GET http://localhost:3021/health   # MCP
```

## S3設定の詳細

ローカル開発では `docker-compose.yaml` の `storage` サービス（[Versity S3 Gateway](https://github.com/versity/versitygw)）を使います。`.env.example` にはそのまま動くデフォルト値が入っています。

- `S3_ACCESS_KEY_ID=storageadmin`
- `S3_SECRET_ACCESS_KEY=storageadmin`
- `S3_BUCKET=arcnem-vision`
- `S3_ENDPOINT=http://localhost:9000`
- `S3_REGION=auto`
- `S3_USE_PATH_STYLE=true`

ホスト型ストレージを使う場合は、AWS S3、Cloudflare R2、Railway Object Storage、Backblaze B2 などの認証情報に置き換えてください。

- `S3_USE_PATH_STYLE` はプロバイダーごとに明示的に設定してください。
- Cloudflare R2 では `S3_REGION=auto` と `S3_USE_PATH_STYLE=false` が必要になることがあります。
- ダッシュボードがブラウザからストレージへ直接アップロードする場合、R2 のようなプロバイダーではダッシュボードの origin と `PUT` を許可するバケット CORS 設定も必要です。
