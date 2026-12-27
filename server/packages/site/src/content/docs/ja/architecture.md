---
title: アーキテクチャ
description: 画像の取り込み、ワークフロー実行、MCPによる解析、実行追跡がどうつながっているかの全体像。
---

Arcnem Vision の中心にあるのは、画像解析のためのサーバーサイド基盤です。画像はワークフローAPIキー経由またはダッシュボード経由で取り込まれ、ワークフローはデータベース上の定義から読み込まれ、エージェントが MCP ツールを呼び出して解析し、その結果と実行履歴がダッシュボードに集約されます。

## システム図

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

## 取り込み経路は2つある

### ワークフローAPIキー経路

ワークフローAPIキーは、組織とプロジェクトにひもづき、デフォルトワークフローを直接指します。クライアントや外部連携先は次の順で画像を送ります。

1. `/api/uploads/presign` を呼ぶ
2. S3互換ストレージへ直接アップロードする
3. `/api/uploads/ack` を呼ぶ

`ack` が来ると、API はアップロード済みオブジェクトを検証し、ドキュメントを作成し、`document/process.upload` を発火します。するとエージェントサービスが、そのワークフローキーに割り当てられたワークフローを読み込んで実行します。

### ダッシュボード経路

ダッシュボードには、運用担当者向けの別経路があります。

1. プロジェクトを選んで画像をアップロードする
2. ワークフローキーにひもづかないドキュメントを作る
3. 保存済みワークフローを任意に選んで実行する

この経路は、単発の確認、比較検証、再実行、運用中の調査に向いています。

## ワークフロー定義はコードではなくデータ

![パイプラインとスーパーバイザーワークフローを表示するワークフローライブラリ](/dashboard-workflows.png)

ワークフローエンジンは Postgres 上のデータとして管理されています。

- `agent_graphs`: 保存済みワークフロー
- `agent_graph_templates` と `agent_graph_template_versions`: 再利用可能な版付きテンプレート
- `agent_graph_nodes`: ノード定義
- `agent_graph_node_tools`: ツール割り当て
- `agent_graph_edges`: 明示的なグラフ接続

ダッシュボードのキャンバスは、これらのレコードを直接編集します。実行時にはエージェントサービスがグラフのスナップショットを読み込み、LangGraph の状態機械を組み立てます。

使えるノードタイプは5種類です。

- **worker**: モデル設定、プロンプト、任意の MCP ツールを持つ LLM ワーカー
- **tool**: 入出力マッピング付きの単一 MCP ツール呼び出し
- **supervisor**: 複数 worker を振り分ける LLM ベースの制御ノード
- **decision**: 1つの state 値について、decision モデルに型付きの質問（predicate / choice / score）を投げ、確率を state に書き込むノード
- **condition**: `contains` / `equals`、または数値比較の `gt` / `gte` / `lt` / `lte` で分岐する決定論的ノード。`source_path` で構造化された値の中のフィールドも判定できる

### decision ノードと Decider 契約

decision ノードは `input_key` の値を画像URL・テキスト・JSON のいずれか（`config.input_mode`）として読み、質問と一緒に decision モデルへ送ります。回答は質問名をキーにしたオブジェクトとして `output_key` に入り、プロバイダー、モデル、アダプター、質問、トークン使用量、レイテンシを記録した来歴が `__decision:<node_key>` に入ります。来歴に入力そのものは含まれません。どちらのキーもステップの state 差分と実行の最終 state に残ります。プロバイダーが回答を拒否した場合や、質問に合わない回答が返った場合は、ノードと実行が失敗します。

グラフのコードはプロバイダーを直接呼びません。`models/agents/clients/decider.go` の `Decider` インターフェースを呼びます。

```go
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error)
}
```

どのアダプターを使うかはモデルレコードの `config.decision_adapter` で決まり、フォールバックはありません。`openai_decisions` は `gpt-6-luna` で OpenAI の `POST /v1/decisions` を、`google_decisions` は `gemini-decision-2` で Google の `POST /v1beta/decisions` を、`typesafe_systemone` は `jev-1.16.0` で TypeSafe の `POST /v1/systemone` を呼びます。どのアダプターの結果も、state に入る前に同じ検証を通ります。worker と supervisor には OpenAI、Anthropic、Google、OpenRouter のいずれかのチャットモデルが必要で、decision ノードにはプロバイダーに対応した既知のアダプターを持つモデルが必要です。質問の種類、ルーティング、アダプターの追加方法は [decision ノード](/ja/guides/decision-nodes/) を参照してください。

画像モデルを呼ぶMCPツールも同じ方針です。`models/mcp/inference` に処理ごとのインターフェースがあり、使うアダプターはモデルレコードの config で決まります。

| 処理 | インターフェース | config のキー | アダプター |
|---|---|---|---|
| セグメンテーション | `Segmenter` | `segmentation_adapter` | `replicate_segmentation` |
| OCR | `TextReader` | `text_reader_adapter` | `replicate_deepseek_markdown`、`replicate_dots_confidence` |
| 画像と説明文の埋め込み | `Embedder` | `embedding_adapter` | `replicate_clip` |

各アダプターは1つのプロバイダーに対応します。未知のアダプターや、別のプロバイダーのモデルを指定した場合は、画像を送る前に失敗します。

状態 reducer もグラフ定義に含められるため、実行中に各 state key を追記するのか上書きするのかも制御できます。

## OAuth MCPによる外部エージェントの接続

Bun API は `/api/mcp` で外部エージェントを受け付けます。OAuth 権限と現在の組織メンバーシップの範囲内で、プロジェクトの参照やワークフローの編集・実行を行います。Go MCP は実行時の内部解析ツールを提供します。接続方法と実験手順は [OAuth MCP](/ja/guides/oauth-mcp/) を参照してください。

## MCP が解析レイヤーを担う

MCP サーバーは、ワークフロー実行とダッシュボードの検索・チャットの両方を支える解析レイヤーです。現在は次のツールを提供しています。

- ドキュメント説明文の生成
- 画像埋め込みの生成
- OCR 結果の生成
- セグメンテーション結果の生成
- 説明文埋め込みの生成
- 類似ドキュメントの検索
- 類似説明文の検索
- スコープ付きドキュメント検索
- スコープ付きドキュメント一覧
- 根拠付きドキュメント文脈の取得

これらのツールを使って、シードには次のようなワークフローが用意されています。

- `Document Processing Pipeline`
- `Image Quality Review`
- `Document Segmentation Showcase`
- `Semantic Document Segmentation Showcase`
- `OCR Keyword Condition Router`
- `OCR Review Supervisor`
- `Image Quality Gate`

## 元画像も派生結果も保存する

Arcnem Vision は「一回推論して終わり」の仕組みではありません。元画像と派生結果をまとめて保存し、後から検索・確認・再利用できる状態を作ります。

- `documents`: 元画像と派生画像
- `document_descriptions`: 保存済み説明文
- `document_embeddings`: 画像埋め込み
- `document_description_embeddings`: 説明文埋め込み
- `document_ocr_results`: OCR テキスト、メタデータ、生ペイロード
- `document_segmentations`: セグメンテーションのメタデータと派生ドキュメントへの参照

## 実行履歴と状態遷移を追える

すべての実行は次のテーブルで追跡されます。

- `agent_graph_runs`
- `agent_graph_run_steps`

記録されるのは、主に次の内容です。

- 初期状態
- 最終状態
- 各ステップの state 差分
- 開始時刻と終了時刻
- エラー

ダッシュボードは Server-Sent Events を購読しているため、ドキュメント作成、OCR保存、説明文更新、セグメンテーション作成、実行の作成、ステップ更新、完了をリアルタイムで確認できます。

### 組織ごとの同時実行数

組織ごとに、同時に実行できるグラフ実行ステップの枠が1つあり、エージェントの `AGENTS_ORG_CONCURRENCY_LIMIT` で設定します。アップロード処理（`document/process.upload`）と明示的な実行（`workflow/execute`）はこの枠を共有します。両方のInngest関数が、環境スコープで同じステップ同時実行キー `"org:" + event.data.organization_id` を登録するためです。グラフは1つの `run-graph` ステップの中で実行されるので、この上限は組織が同時に実行するグラフの数を制限します。短い読み込み・確定のステップも、実行中は枠を1つ使います。ドキュメントの署名付きURL（有効期間15分）は枠を確保した後に `run-graph` の中で作成されるため、待機した実行でも期限切れでないURLを受け取ります。上限を超えた処理はInngestのキューで待ちます。そのため、1つの組織が忙しくても他の組織は遅くなりません。

サービス実行は `run-graph` ステップが始まるまで `queued` として保存され、その後 `running` になります。ダッシュボードの実行履歴には `queued` の実行が表示されます。サービスAPIとMCPツールは待機中の実行を `running` として返すため、ステータスが `running` でなくなるまでポーリングするクライアントはそのまま動きます。待機中のアップロードには、グラフが始まるまで実行の行がありません。

### 実行の終わり方

- **時間制限:** 1つの実行が動作できるのは最長30分です。グラフが最初に始まった時点から、繰り返しも含めて数えます。超えると `failed` になります。
- **実行の中の制限:** ノードの1回の実行は最長15分、supervisor のルーティングは60秒（`timeout_seconds` で変更できます）、メンバーの worker は2分です。ツールの呼び出しは最長10分です。1つの実行が処理できるノードは200個までなので、出口のないループはエラーで終わります。supervisor とメンバーのやり取りは数えず、`max_iterations` で制限します。
- **短い障害:** モデルのプロバイダーと MCP サービスの呼び出し、画像のダウンロードは、約2秒と約8秒の間隔を空けて最大3回まで試します。対象は接続の切断、5xx、529、レート制限（429）です。相手が `Retry-After` などで待ち時間を指定した場合は、その時間を待ってから再試行します。指定が2分を超える場合、ノードの残り時間を超える場合、またはプロバイダーが割り当ての使い切りを示した場合、ノードはすぐに失敗します。
- **繰り返し:** 失敗したステップや、エージェントのプロセスが落ちたステップを、Inngestは最大2回繰り返します。`run-graph` の繰り返しは同じ実行を続けます。完了したノードは記録済みの結果を返し、途中で切れたノードだけがモデルやツールをもう一度呼び出します。OCRとセグメンテーションはステップごとに1回だけ書き込みます。ツールが結果を保存済みなら、繰り返しはその結果を受け取り、モデルは再実行されません。
- **最終的な失敗:** 繰り返しを使い切ると、実行は `failed` になり、Webhookが送られます。毎回エージェントが落ちた場合は、`close-failed-run` 関数がこれを行います。
- **スイーパー:** `fail-stale-runs` 関数が10分ごとに、もう終わることのない実行を閉じます。対象は、2時間を超えて `queued` の実行と、グラフの開始から2時間を超えて `running` の実行です。閉じた実行のWebhookは1回だけ送られ、イベントが後から届いても何も実行されません。

## 検索と根拠付きチャット

Docs タブは、保存済みコーパスの上に成り立っています。

- 意味検索では保存済み埋め込みとベクターインデックスを使う。対象が5,000件以下の場合は全件を正確に比較する
- テキスト検索では、説明文と OCR 結果に保存された検索用の列を、オブジェクトキー、プロジェクト名、キー名と組み合わせて使う
- 説明文は保存時に埋め込みを作成し、検索時に補うのは未作成の説明文のうち最大64件
- 埋め込みがない場合は語彙検索にフォールバックする
- コレクションチャットは説明文、OCR、関連セグメントを根拠に回答する

会話が一時的なエージェント状態に依存しないので、運用画面として安定した検索・参照面になります。

## ダッシュボードが運用の中枢

ダッシュボードは補助UIではなく、プラットフォームの操作面そのものです。

- プロジェクトとワークフローキーを作る
- APIキーを発行・無効化・更新する
- ワークフローキーへワークフローを割り当てる
- ワークフローやテンプレートを編集する
- 単発の画像をアップロードする
- OCRやセグメンテーション結果を確認する
- コーパスを検索し、チャットで横断的に調べる
- 実行中・過去の実行を追う

## リポジトリ構成

```text
arcnem-vision/
├── server/                 Bunワークスペース
│   ├── packages/api/       アップロード/認証ルート、ダッシュボードAPI、Inngest連携
│   ├── packages/db/        Drizzleスキーマ、マイグレーション、シード、テンプレート
│   ├── packages/dashboard/ React運用ダッシュボード
│   └── packages/shared/    共通Envヘルパー
└── models/                 Goワークスペース
    ├── agents/             グラフ読み込み、実行、run tracker
    ├── mcp/                MCPツールサーバー
    ├── db/                 GORMモデル生成
    └── shared/             実行時の共通処理
```

## サービスポート

| サービス | ホストポート | コンテナポート |
| --- | --- | --- |
| Postgres | 5480 | 5432 |
| Redis | 6381 | 6379 |
| API | 3000 | — |
| Dashboard | 3001 | — |
| Agents | 3020 | — |
| MCP | 3021 | — |
