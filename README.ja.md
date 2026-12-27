<p align="center">
  <img src="arcnem-logo.svg" alt="Arcnem" width="120" />
</p>

<h1 align="center">Arcnem Vision</h1>

<p align="center">
  <strong>機械に「見る」を教え、エージェントに「次の判断」を任せる。</strong>
</p>

<p align="center">
  <a href="https://deepwiki.com/arcnem-ai/arcnem-vision">
    <img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" />
  </a>
  <a href="https://railway.com/deploy/arcnem-vision">
    <img src="https://railway.com/button.svg" alt="Deploy on Railway" />
  </a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#クイックスタート">クイックスタート</a> ·
  <a href="#アーキテクチャ">アーキテクチャ</a> ·
  <a href="server/packages/site/">ドキュメントサイト</a>
</p>

---

Arcnem Visionは、オープンソースの画像解析基盤です。デプロイせずに変更できるAIワークフローで画像を処理し、すべての結果を保存し、すべての実行をステップごとに確認できます。

ワークフローAPIキーは組織/プロジェクト単位で画像を送信でき、運用担当者はダッシュボードから単発アップロードして任意のワークフローを流せます。どちらの経路でも、最終的にはPostgres上に保存されたエージェントグラフが読み込まれ、Goのサービスが実行を担います。

このリポジトリの中心はサーバー側の仕組みです。価値の中心にあるのは、ワークフロー定義、ワークフローキーへの割り当て、OCR・説明文・埋め込み・セグメンテーションの保存、そして各ステップの状態変化まで追える運用基盤です。

## コアとなる機能

- **取り込み経路は2つ**: ワークフローAPIキー経由の自動処理と、ダッシュボードからの単発アップロードに対応
- **ワークフローはデータとして管理**: グラフはデータベースに保存され、作成・編集・テンプレート化・複製・割り当てを再デプロイなしで行える
- **解析方法を組み合わせられる**: OCR、説明文生成、画像埋め込み、説明文埋め込み、プロンプト駆動セグメンテーション、セマンティックセグメンテーション、類似検索、根拠付きコレクションチャット
- **オーケストレーションを混在できる**: LLMワーカー、MCPツールノード、supervisor、decision、conditionを同じグラフに混ぜて構成できる
- **実行履歴を細かく追える**: `agent_graph_runs` と `agent_graph_run_steps` に初期状態、最終状態、各ステップの差分、所要時間、エラーを保存
- **運用の中心はダッシュボード**: プロジェクト、ワークフローキー、サービスキー、ワークフロー、アップロード、検索、チャット、実行状況を1つの画面で扱える

## どこを自由に変えられるか

- **workerノード**: モデル、プロンプト、入力モード、利用ツールを選べる
- **toolノード**: 1つのMCPツールを入出力マッピング付きで呼び出せる
- **supervisorノード**: 担当ワーカー、反復回数の上限、終了先を設定できる
- **decisionノード**: 1つの状態値について型付きの質問（predicate / choice / score）を投げ、確率付きの回答を構造化された状態として受け取れる。OpenAI、GoogleのGemini Decision、またはTypeSafe AIのJevで動く（Jevでの画像の判定は実験的）。詳しくは[decisionノードガイド](server/packages/site/src/content/docs/ja/guides/decision-nodes.md)を参照
- **conditionノード**: `contains` / `equals` で状態を判定するか、`gt` / `gte` / `lt` / `lte` で数値を比較して分岐先を明示できる。`source_path` を使うと `sharp.probability` のように構造化された値の中のフィールドを読める
- **state reducer**: キーごとに追記するか上書きするかを制御できる
- **テンプレートライブラリ**: 再利用可能な版付きワークフローを保存し、ダッシュボードから編集可能なコピーを起動できる
- **AIによるワークフロー下書き生成**: やりたい処理を自然文で書くと、ライブのモデル/ツールカタログを使った未保存のグラフ下書きから始められる

## 想定している解析パターン

シードには、次のようなワークフローが入っています。

- **`Document Processing Pipeline`**: 画像を説明し、その説明を保存し、画像と説明文の両方を埋め込み、類似項目を探す
- **`Image Quality Review`**: supervisorが画像品質を見て、良好担当か不良担当に振り分ける
- **`Document Segmentation Showcase`**: 画像から短いセグメンテーション用プロンプトを作り、セグメント結果を要約する
- **`Semantic Document Segmentation Showcase`**: セマンティックセグメンテーションを直接実行し、その結果を説明する
- **`OCR Keyword Condition Router`**: OCR抽出後、キーワードで決定論的に分岐して要約を保存する
- **`OCR Review Supervisor`**: 信頼度付きOCRを取り、専門ワーカーに振り分けてレビュー結果を保存する
- **`Image Quality Gate`**: decisionモデルに画像がシャープかどうかを尋ね、確率が `0.8` 以上のときだけOCRを実行する

これらを支えるMCP層では、説明文生成、画像埋め込み、OCR、セグメンテーション、説明文埋め込み、類似検索、範囲を絞った検索・一覧取得、文脈付きドキュメント取得を提供しています。

## 技術スタック

| レイヤー | 技術 | 役割 |
| --- | --- | --- |
| **API** | Bun, Hono, better-auth, Inngest, Pino | 署名付きアップロード、認証、実行トリガー、リアルタイム通知 |
| **ダッシュボード** | React 19, TanStack Router, Tailwind, shadcn/ui | プロジェクト/ワークフローキー/サービスキー管理、ワークフロー編集、AI下書き生成、ドキュメント閲覧、検索、チャット、実行確認 |
| **エージェント** | Go, Gin, LangGraph, LangChain, inngestgo | DBからグラフを読み込み、worker/tool/supervisor/decision/conditionを実行 |
| **MCP** | Go, MCP go-sdk, GORM | OCR、説明文生成、埋め込み、セグメンテーション、取得系ツール |
| **ストレージ** | Postgres 18 + pgvector, S3互換ストレージ, Redis | ドキュメント、派生データ、ベクター検索、セッション、リアルタイム配信 |

## アーキテクチャ

```text
┌──────────────────────┐          ┌──────────────────────────┐
│ Device / Integration │──x-api-key upload flow────────────▶│
└──────────────────────┘          │        Hono API          │
                                  │   presign / ack / auth   │
┌──────────────────────┐          │                          │
│ Dashboard Operators  │──session-based uploads / queue────▶│
└──────────┬───────────┘          └─────────────┬────────────┘
           │                                    │
           │ search, chat, runs, config         │ enqueue
           ▼                                    ▼
     ┌──────────────┐                    ┌──────────────┐
     │  Dashboard   │◀──realtime SSE────▶│    Inngest    │
     │  Control UI  │                    └──────┬───────┘
     └──────┬───────┘                           │
            │                                    ▼
            │                            ┌──────────────┐
            └──────────────▶ Postgres ◀──│  Go Agents    │
                           + pgvector    │  LangGraph    │
                                         └──────┬───────┘
                                                │
                                                ▼
                                         ┌──────────────┐
                                         │  MCP Server   │
                                         │ OCR / desc /  │
                                         │ embed / seg / │
                                         │ retrieval     │
                                         └──────────────┘
```

**ワークフローキー経路**: ワークフローキーのクライアントや外部連携先が `/api/uploads/presign` を呼び、S3へ直接アップロードし、最後に `/api/uploads/ack` を呼びます。APIはオブジェクトを検証してドキュメントを作成し、`document/process.upload` を発火します。その後、エージェントサービスがそのキーに紐づくデフォルトワークフローを読み込んで実行します。

**ダッシュボード経路**: 運用担当者は **Pictures** から画像をプロジェクトにアップロードできます。この経路では、まずワークフローキーに紐付かないドキュメントを作り、その後で保存済みワークフローを任意に投入します。

**実行経路**: エージェントサービスがDBのグラフ定義からLangGraphを組み立て、必要に応じてMCPツールを呼び出し、OCR、説明文、埋め込み、セグメンテーション、実行ログをPostgresに保存します。

## スクリーンショット

| 概要（Overview） |
|---|
| ![対応が必要なものと今日読み取ったものを表示するOverview](server/packages/site/public/dashboard-overview.png) |

| プロジェクトとAPIキー | グラフ編集ペイン |
|---|---|
| ![ダッシュボード プロジェクト](server/packages/site/public/dashboard-projects.png) | ![ワークフロー編集キャンバスとインスペクター](server/packages/site/public/dashboard-workflow-editor.png) |

| Pictures検索とコレクションチャット | 実行の詳細 |
|---|---|
| ![画像の検索とチャット](server/packages/site/public/dashboard-docs-chat.png) | ![エージェント実行詳細](server/packages/site/public/dashboard-run-detail.png) |

| 画像ページ | AIワークフロー下書き |
|---|---|
| ![回答と枠を表示した画像ページ](server/packages/site/public/dashboard-docs-segmentation-detail.png) | ![AIワークフロー下書き生成](server/packages/site/public/dashboard-workflow-ai-draft.png) |

## クイックスタート

### 1. クローンと設定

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
- **[OpenRouter APIキー](https://openrouter.ai/settings/keys)（任意）** → 同じ2つのファイルの `OPENROUTER_API_KEY`。1つのキーで多くの会社のモデルを使えます。OpenRouterと、OpenRouterが選ぶホストが画像を見ることになるので、先に[画像の送り先](server/packages/site/src/content/docs/ja/guides/model-providers.md#画像の送り先)を読んでください
- **[TypeSafe APIキー](https://console.typesafe.ai)（任意）** → decisionノードでJevを使うなら `models/agents/.env` の `TYPESAFE_API_KEY`
- **同じOpenAIキー** → 意味検索（MCP、サービスAPI、コレクションチャット）用に `models/mcp/.env` の `OPENAI_API_KEY`
- **[Replicate APIトークン](https://replicate.com/account/api-tokens)** → `models/mcp/.env` の `REPLICATE_API_TOKEN`

チャットと下書き生成のモデルは、`server/packages/api/.env` の `DOCUMENT_CHAT_MODEL` と `WORKFLOW_DRAFT_MODEL` で選びます（例: `ANTHROPIC/claude-opus-5-6`、`GOOGLE/gemini-helium`、`OPENROUTER/mistralai/mistral-5-flash`）。各プロバイダーでできることと、AnthropicまたはGoogleのキーだけで動かす方法は[モデルプロバイダー](server/packages/site/src/content/docs/ja/guides/model-providers.md)を参照してください。

`models/agents/.env` では `AGENTS_ORG_CONCURRENCY_LIMIT`（サンプルの値は `4`）も設定します。1つの組織が同時に実行できるグラフ実行の数です。上限を超えた実行はキューで待ち、空きができると開始します。破棄されることはありません。この設定がないとエージェントは起動しません。

それ以外はローカル開発向けに初期設定済みです。API、エージェント、MCPサービスが共有する `MCP_INTERNAL_TOKEN` には開発専用の値が入っています。デプロイ環境では `openssl rand -hex 32` で別の値を生成してください。Postgres、Redis、S3互換ストレージは `docker-compose.yaml` 側で起動します。

### 2. スタックを起動

```bash
tilt up
```

Tiltは、API、ダッシュボード、エージェント、MCP、Inngest、ドキュメントサイトまでまとめて立ち上げます。コア機能を確認したい場合は、まず `http://localhost:3001` のダッシュボードを見るのがおすすめです。

### 3. データベースをシード

Tilt UI で **seed-database** を実行します。

シードでは次のものが用意されます。

- デモ用の組織、プロジェクト、ワークフローキー、サービスキー、APIキー
- 編集可能なワークフローと再利用用テンプレート
- 説明文生成、OCR、品質判定、セグメンテーション向けのサンプル画像
- OCR結果、説明文、埋め込み、セグメンテーション、実行履歴のサンプル
- ローカル開発用のダッシュボードセッション

`server/packages/api/.env.example` では `API_DEBUG=true` が有効なので、シード後はダッシュボードがローカル用セッションに自動で入れる状態になります。

### 4. コア機能を順に見る

1. `http://localhost:3001` を開く
2. **Keys** でシード済みワークフローキー、サービスキー、割り当て済みワークフローを確認する
3. **Workflows** でテンプレートを見たり、**Generate with AI** から下書きを作ったり、グラフ構成を確認する
4. **Pictures** でシード済みドキュメントを見るか、ダッシュボードから新しい画像をアップロードする
5. **Runs** で初期状態、各ステップ差分、最終状態、エラーを確認する

### 5. ワークフローキー経路の自動処理を試す

ワークフローAPIキーを使うと、自動処理の流れを確認できます。

```bash
# 1. 署名付きアップロードURLを取得
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345}'

# 2. ストレージへ直接アップロード
curl -X PUT "${UPLOAD_URL}" -H "Content-Type: image/png" --data-binary @photo.png

# 3. アップロードを確定
curl -X POST http://localhost:3000/api/uploads/ack \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"objectKey":"uploads/.../photo.png"}'
```

ワークフローキーに紐づいたアップロードでは、3番目の `ack` でドキュメントが作成され、そのキーに設定されたワークフローが `document/process.upload` 経由で実行されます。

## Railwayにデプロイ

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/arcnem-vision)

Railwayのテンプレートは、API、ダッシュボード、エージェントとツール、pgvector入りのPostgres、Redis、セルフホストのInngestサーバーをひとつのプロジェクトで動かします。Cloudflare R2などのS3互換バケットと、プロバイダーのキー（スターターワークフロー用にOpenAIとReplicate、Claudeを使うならAnthropic、Geminiを使うならGoogle、OpenRouter経由のモデルを使うならOpenRouter）を用意してください。最初のデプロイで `BOOTSTRAP_OWNER_EMAIL` と `BOOTSTRAP_ORGANIZATION_NAME` からオーナーのアカウント、組織、スターターワークフローが作成されます。以降のデプロイではこの手順はスキップされ、これらの設定は不要です。バケットの設定と最初のサインインは[Railwayへのデプロイガイド](server/packages/site/src/content/docs/ja/guides/deploy-railway.md)を参照してください。

## 必要条件

- Docker + Docker Compose
- Bun
- Go 1.27+
- CompileDaemon（`go install github.com/githubnemo/CompileDaemon@latest`）
- Tilt

## リポジトリ構成

```text
arcnem-vision/
├── server/                 Bunワークスペース
│   ├── packages/api/       アップロード/認証ルート、ダッシュボードAPI、Inngest連携
│   ├── packages/db/        Drizzleスキーマ、マイグレーション、シード、テンプレート
│   ├── packages/dashboard/ 運用用Reactダッシュボード
│   ├── packages/shared/    共通のコントラクト、認可、Envヘルパー
│   └── packages/site/      ドキュメントサイト
└── models/                 Goワークスペース
    ├── agents/             ワークフロー読み込み、LangGraph実行、run tracker
    ├── mcp/                OCR・埋め込み・説明文・セグメンテーション・取得系ツール
    ├── db/                 GORMモデル生成
    └── shared/             S3やリアルタイム配信の共通処理
```

## テスト

日常の確認には、CI で安全に実行できるテストを使います。

- `cd server && bun test`
- `cd models/agents && go test ./...`

サービス API の一連の流れをローカルで確認するには、次を実行します。

```sh
make live-service-test
```

このコマンドだけで完結します。インフラを起動し、データベースのマイグレーションとシードを行い、必要なサービスを起動してヘルスチェックしたあと、実際の画像をアップロードして確定し、選んだワークフローを実行して完了までポーリングし、ドキュメントを公開できることを確認します。

シークレットとサービス設定には既存の `.env.docker` ファイルを使いますが、実行時にインフラの接続先を上書きするため、普段の開発環境ではなく、別のローカル Postgres、Redis、ストレージに対して実行されます。公開のステップでは、キーなしで公開アドレスを開けること、署名のないアドレスをストレージが拒否すること、公開をやめると公開アドレスが閉じることを確認します。

テストが起動したスタックを停止し、分離されたボリュームを削除するには、`make live-service-stack-down` を実行します。

## サービスAPI

サービス API は、サービス連携などダッシュボード以外のクライアント向けの、プロジェクト単位のオーケストレーション用インターフェースです。

- `GET /api/service/workflows` は、API キーの組織で使えるワークフローを一覧で返します。
- `POST /api/service/uploads/presign` は、公開範囲を含むアップロードの意図を宣言します。
- `POST /api/service/uploads/ack` は、オブジェクトを検証してドキュメントを作成します。
- `POST /api/service/workflow-executions` は、指定したドキュメント ID またはスコープで選んだドキュメントに対してワークフローをキューに登録します。
- `GET /api/service/workflow-executions/:id` は、実行の状態を返します。
- `POST /api/service/webhook-endpoints` は、署名付きの `workflow.completed` / `workflow.failed` イベントを受け取るエンドポイントを登録します。これによりポーリングが不要になります。`/api/service/webhook-deliveries` 以下のルートで配信履歴の確認と再送ができます。[Webhook ガイド](server/packages/site/src/content/docs/ja/guides/workflow-webhooks.md)を参照してください。
- `GET /api/service/documents` と `POST /api/service/documents/visibility` で、ドキュメントの確認と公開を行います。
- `POST /api/service/documents/search` は、サービスキーのプロジェクト内で、明示した許可リストのドキュメントを検索します。
- `GET /api/openapi.json` は、このインターフェースの OpenAPI 仕様を返します。

アップロードの確定とワークフローの実行には、任意の `idempotencyKey` を指定できます。同じサービスキーで同じリクエストを繰り返すと、元のドキュメントまたは実行が返ります。同じキーを別の入力で再利用すると `409` になります。

## OAuth MCP

外部エージェントを API ホストの `/api/mcp` に接続すると、プロジェクトの参照、グラフの編集、実験の実行、ドキュメントと実行結果の確認ができます。ブラウザーの OAuth 同意画面で参照・編集・実行の権限を許可します。クライアントには CIMD と PKCE を使う OAuth への対応が必要です。

18 個のツール（Webhook の管理を含む）、接続設定、リビジョン確認、実験手順、接続の取り消しについては [OAuth MCP ガイド](server/packages/site/src/content/docs/ja/guides/oauth-mcp.md) を参照してください。

## ドキュメント

| ドキュメント | 内容 |
| --- | --- |
| [server/packages/site/](server/packages/site/) | オンボーディング、アーキテクチャ、ガイド、API例をまとめたドキュメントサイト |
| [server/packages/site/src/content/docs/ja/architecture.md](server/packages/site/src/content/docs/ja/architecture.md) | 取り込み経路、ワークフロー、保存データ、実行追跡の全体像 |
| [server/packages/site/src/content/docs/ja/guides/dashboard-workflow-editor.md](server/packages/site/src/content/docs/ja/guides/dashboard-workflow-editor.md) | ダッシュボード運用、ワークフロー編集、Pictures、Runs |
| [docs/dashboard-look.md](docs/dashboard-look.md) | ダッシュボードの見た目（色、文字、余白、角、アイコン）と新しい画面のルール（英語） |
| [server/packages/site/src/content/docs/ja/reference/api.md](server/packages/site/src/content/docs/ja/reference/api.md) | ワークフローキー経路、ダッシュボードアップロード、ワークフロー投入、リアルタイムAPI |

## コントリビューション

[CONTRIBUTING.md](CONTRIBUTING.md) にコントリビューション手順があります。AIコーディングエージェントを使う場合は [AGENTS.md](AGENTS.md) も参照してください。

リリースノートと既知の制限は [CHANGELOG.md](CHANGELOG.md)（英語）にあります。脆弱性の報告方法は [SECURITY.md](SECURITY.md)（英語）を参照してください。

---

<p align="center">
  東京の<a href="https://arcnem.ai">Arcnem AI</a>が開発。
</p>
