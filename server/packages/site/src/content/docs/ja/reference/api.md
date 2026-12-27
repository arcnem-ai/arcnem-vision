---
title: APIの例
description: ワークフローキー経由の自動取り込み、ダッシュボード経由の単発アップロード、ワークフロー投入、リアルタイム監視の例。
---

Arcnem Vision には、大きく分けて2つの運用APIがあります。

- **ワークフローAPIキー経路**: 自動取り込み向け
- **ダッシュボード / セッション経路**: 運用担当者によるアップロード、閲覧、ワークフロー投入向け

エージェントは [OAuth MCP](/ja/guides/oauth-mcp/) から接続し、許可された範囲でワークフローの編集・実行やドキュメントの参照を行えます。

## ワークフローキー経路

この経路は、ワークフローキーのクライアントや外部連携から自動で画像を受け取るためのものです。

### 1. 署名付きアップロードURLを取得

```bash
curl -X POST http://localhost:3000/api/uploads/presign \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"contentType":"image/png","size":12345,"fileName":"photo.png"}'
```

`fileName` は任意です。ほかの2つの presign エンドポイントでも指定できます。画面に表示される画像の名前になり、検索の対象にもなります。パスの部分と制御文字は取り除かれ、最大200文字が保存されます。指定しない場合は、説明文の冒頭が表示されます。

### 2. ストレージへ直接アップロード

```bash
curl -X PUT "${UPLOAD_URL}" -H "Content-Type: image/png" --data-binary @photo.png
```

このURLで保存できるのは、指定した `contentType` と `size` に完全に一致するファイルだけです。それ以外はストレージが拒否します。同じ `Content-Type` ヘッダーを付けてください。

### 3. アップロードを確定

```bash
curl -X POST http://localhost:3000/api/uploads/ack \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{"objectKey":"uploads/.../photo.png"}'
```

3番目の `ack` の後で、API はオブジェクトを検証し、ドキュメントを作成し、`document/process.upload` を発火します。以後は、そのワークフローキーに割り当てられたワークフローが読み込まれ、OCR、説明文生成、埋め込み、分岐、セグメンテーションなどが実行されます。

レスポンスには `processing.status`（`queued`、`skipped`（`workflow_unavailable`）、`failed`（`processing_enqueue_failed`））が含まれます。確定は繰り返しても安全です。同じ `objectKey` をもう一度送ると同じドキュメントが返り、キューへの登録が再試行されます。処理がキューに登録された後は、確定を繰り返してもイベントは再送されません。また、イベントIDはドキュメントごとに固定されています。再試行によってアップロードが二重に処理されることはありません。

確定すると、ファイルはURLから書き込めない場所へ移されるため、そのURLでドキュメントを変更することはできません。24時間以内に確定されなかったアップロードは削除されます。

## サービスAPI

サービス API は、サーバー側のクライアント向けの、画面に依存しないオーケストレーション用インターフェースです。

### ワークフローを調べる

```http
GET /api/service/workflows
```

### 署名付きアップロードを作成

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

公開範囲は presign の時点で指定します。`ack` はアップロードされたオブジェクトを確認し、ドキュメントを作成するだけです。

### アップロードを確定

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

### ワークフローの実行をキューに登録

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

`idempotencyKey` は互換性のため任意です。指定した場合、認証されたサービスキーとエンドポイントの範囲で有効です。同じリクエストを再送すると元のレスポンスが返ります。別の入力で再利用すると `409` になります。

ドキュメントはスコープでも指定できます。

```json
{
  "workflowId": "<agentGraphId>",
  "scope": {
    "apiKeyBound": false
  }
}
```

### 実行を確認

```http
GET /api/service/workflow-executions/:id
```

ポーリングの代わりに通知を受けるには、Webhook エンドポイントを登録します（下の「ワークフローのWebhook」を参照）。

### ドキュメントの一覧と取得

```http
GET /api/service/documents?limit=20&apiKeyBound=false
GET /api/service/documents/:id
```

### ドキュメントの公開範囲を変更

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

### 公開したドキュメントを開く

```http
GET /api/public/documents/:id
```

キーもセッションも不要です。visibility が `public` のドキュメントの `publicUrl` がこのアドレスです。5分間有効な署名付きリンクへリダイレクト（`302`）するため、リダイレクトをたどり、署名付きリンクではなくこのアドレスを保存してください。それ以外のドキュメントと、公開をやめたドキュメントには `404` を返します。直前の署名付きリンクは期限まで使えます。バケット自体は公開しないでください。[画像を開ける人](/ja/guides/deploy-railway/#画像を開ける人)を参照してください。

### OpenAPI

```http
GET /api/openapi.json
```

この仕様は共有のサービス契約から生成されるため、公開インターフェースと実装がずれません。

## ダッシュボード経路

ダッシュボードからのアップロードはセッション認証で行われ、単発の確認や比較検証向けです。

### 単発アップロード用の presign を取得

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

### 単発アップロードを確定

```http
POST /api/dashboard/documents/uploads/ack
```

Body:

```json
{
  "objectKey": "uploads/.../dashboard/.../image.png"
}
```

この経路では、ドキュメント作成とダッシュボード向けイベント配信までは行われますが、**ワークフローは自動実行されません**。次にどの保存済みワークフローを流すかは、運用担当者が選びます。

## 保存済みドキュメントにワークフローを投入する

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

このエンドポイントを使うと、同じ画像に対して別のワークフローを比較したり、あとから再実行したりできます。ワークフローキーのデフォルト割り当てを書き換える必要はありません。

## ワークフローのWebhook

サービスキーで開始した実行の完了・失敗を、ポーリングせずに署名付きイベントで受け取れます。

```http
POST   /api/service/webhook-endpoints
GET    /api/service/webhook-endpoints
DELETE /api/service/webhook-endpoints/:id
GET    /api/service/webhook-deliveries?endpointId=&executionId=&limit=&cursor=
POST   /api/service/webhook-deliveries/:id/resend
```

`{"url": "https://example.com/webhooks/vision"}` で登録すると、エンドポイントと一度だけ表示される `signingSecret` が返ります。検証、再試行、再送、ローテーションは [ワークフローのWebhookを受け取る](/ja/guides/workflow-webhooks/) を参照してください。

## 認証モデル

- **ワークフローキー経路** は、組織・プロジェクト単位にスコープされ、直接ワークフローへ結び付いた API キーを使います。
- API キー自体は SHA-256 ハッシュで保存されます。
- **ダッシュボード経路** は better-auth のセッション Cookie を使います。
- ローカル開発では、`API_DEBUG=true` のときシード済みセッションを起動できます。

## ダッシュボードの概要API

```http
GET /api/dashboard/overview?startOfToday=<time>&needsLimit=<n>&organizationId=<orgId>
```

概要画面に表示する内容を1回の応答で返します。`startOfToday` は利用者の1日が始まる時刻（UTC）です。`needsLimit` は 1 から 100 で、既定値は 20 です。`organizationId` は任意で、セッションで有効な組織と異なる場合は `409` を返します。

- `failing`: 毎回失敗しているワークフローと、復旧したものの再実行できる失敗が残っているワークフローです。
- `needsPerson` と `read`: [ダッシュボードの結果API](#ダッシュボードの結果api)の2つの一覧です。それぞれ `results`、`count`、`nextCursor` を持ちます。`read` は最大8行です。
- `isReadToday`: `startOfToday` 以降に読み取りがなければ false です。その場合、`read` には最後に読み取ったものが入ります。
- `hasPictures`: 組織に画像が1枚でもあるかどうかです。

## ダッシュボードの結果API

```http
GET /api/dashboard/results?list=<needs_person|read>&since=<time>&limit=<n>&cursor=<nextCursor>
```

セッションの組織について、概要画面の2つの一覧を新しい順で返します。

- `needs_person`: 直近14日間に失敗した実行と確認が必要な実行です。同じワークフローが同じドキュメントで再び実行されるか、誰かが[結果を評価する](#結果を評価する)と、一覧から外れます。同じワークフローで `reason` も同じ失敗は1行にまとまります。
- `read`: ワークフローと画像の組み合わせごとの最新の実行のうち、完了したもの、実行中のもの、確認が必要だったが評価が付いたものです。`since` を付けると、その UTC 時刻以降に始まった実行だけになります。

`limit` は 1 から 100 で、既定値は 20 です。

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

- `state` は `running`(待機中を含む)、`failed`、`needs_review`、`done` のいずれかです。[実行に確認が必要になる条件](/ja/guides/decision-nodes/#実行に確認が必要になる条件) を参照してください。
- `runCount` が 1 より大きいのは同じ失敗をまとめた行だけで、行の内容は最新の実行です。`GET /api/dashboard/runs?workflowId=<workflowId>&reason=<reason>` で全件を取得できます。`reason` を省くと、そのワークフローのすべての実行を返します。各実行には、その行の `state`、`answer`、`question`、`reason`、`document`、`documentCount` が含まれます。
- `count` はページ内だけでなく一覧全体の行数です。
- `document.name` はアップロード時のファイル名です。以前のアップロードなどでファイル名がない場合は説明の先頭、説明もなければ null です。
- `answer` と `question` には、次のうち実行に最初に見つかったものが入ります: decision の回答、worker の構造化出力、condition の出力、supervisor が選んだメンバー、テキスト。
- `confidence` は decision では 0 から 1 の数値、worker が示した場合は `low`、`medium`、`high`、それ以外は null です。
- `reason` は、失敗した実行と確認が必要な実行の理由を1文で示します。`failedNodeKey` は失敗した実行が止まったステップです。エラーの全文は実行の詳細に残ります。
- `advice` は、失敗した実行への対処を示します。ない場合は null です。
- `review` は、回答について人が付けた評価です。`verdict`(`right` または `wrong`)、`note`、`correctAnswer`、`by`、`at` を持ちます。評価がなければ null で、そのアカウントがなくなった場合、`by` は null です。`state` は変わりません。

### 結果を評価する

```http
PUT /api/dashboard/runs/:id/review
DELETE /api/dashboard/runs/:id/review
```

`PUT` は、`done` または `needs_review` の実行について、回答が正しいかどうかを記録します。ボディは `{ "verdict": "right" }` です。誤っている場合は次のように送ります。

```json
{ "verdict": "wrong", "note": "One strap is open.", "correctAnswer": "No" }
```

`note`(500文字まで)と `correctAnswer`(200文字まで)は任意です。回答のない実行に `correctAnswer` は付けられません。`DELETE` はボディなしで評価を取り消します。どちらも組織のメンバー全員が使えます。確認が必要だった実行は、組織の全員の `needs_person` から外れるか、一覧に戻ります。レスポンスは現在の評価です。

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

`DELETE` の後、`review` は null ですが、記録は取り消した時刻と人とともにデータベースに残ります。どちらも繰り返して安全で、`by` には最初に評価した人が残ります。実行中または失敗した実行への `PUT` と、別の評価がすでにある場合の `PUT` は409になります。後者は、先にその評価を取り消してください。ほかの組織の実行は404になります。同じワークフローが同じドキュメントで新しく実行されると、その実行は評価のない状態で始まります。

### 評価の一致率

```http
GET /api/dashboard/workflows/agreement?organizationId=<orgId>
```

組織の実行に付いた評価を、ワークフローのバージョン、ステップ、モデルごとに数えます。各ワークフローの新しいバージョンが先に並びます。取り消された評価は数えません。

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

- `version` は、実行が使ったワークフローのハッシュです。保存するたびに新しくなります。`versionSince` は、そのバージョンが最初に実行された時刻です。ハッシュが保存される前の実行では `version` が null です。
- `step` は回答を出したステップです。わからない場合、`step` と `model` は null です。

## 失敗が続くワークフロー

```http
GET /api/dashboard/failing-workflows
```

セッションの組織のワークフローのうち、直近の実行がすべて失敗しているものを返します。条件は3件以上の連続した失敗です。プロバイダーがキーを拒否した場合は1件で対象になります。次の実行が成功すると、この状態は終わります。その後も、もう一度実行できる失敗した実行が残っている間は、`isFailing` が false のまま一覧に残ります。アーカイブ済みのワークフローは含まれません。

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

- `runCount`、`since`、`latestRunId` は、最後に成功した実行より後の失敗が対象です。`GET /api/dashboard/runs?failingWorkflow=<workflowId>` で一覧を取得できます。`isFailing` が false の場合は、もう一度実行できる失敗した実行が対象です。
- `reason` と `advice` は `latestRunId` の実行のものです。
- `canRunAgainCount` は、もう一度読み取れる画像の数です。このワークフローの最新の実行が失敗していて、まだ存在する画像を数えます。後でほかの実行が成功していても、以前の失敗を数えます。複数のドキュメントを読む実行は数えません。
- `tryOneFirst` は、キーの拒否または残高不足が原因で、その後に成功した実行がない場合に true です。

```http
POST /api/dashboard/failing-workflows/<workflowId>/run-again
```

```json
{ "count": 50 }
```

失敗した実行を新しい順に再び実行します。件数は1から500です。実行できるのは owner と admin だけで、それ以外は403になります。レスポンスは `{ "queued": 50 }` で、残りが少なければ値も小さくなります。各画像の読み取りは1回だけです。24時間以内に同じリクエストを繰り返しても、同じ失敗した実行が2回始まることはありません。

## ダッシュボードのドキュメントAPI

### 一覧取得 / 検索

```http
GET /api/dashboard/documents?organizationId=<orgId>&query=<text>&limit=<n>&cursor=<id>
```

補足:

- `organizationId` は任意です。画面に表示中の組織を指定します。セッションで有効な組織と異なる場合は `409` を返します。`GET /api/dashboard/runs` と `GET /api/dashboard/overview` でも指定できます。
- `query` は任意です。
- 検索では常に語彙検索を含めます。ファイル名の一部でも画像が見つかります。
- `DOCUMENT_SEARCH_MODE=hybrid` の場合は、埋め込みがあると説明文ベースのセマンティック検索もブレンドします。OpenAIが10秒以内にクエリを埋め込めない場合は、テキストの一致だけを返します。一致が1件もなければ、「見つからない」とは答えずにエラーになります。`OPENAI_API_KEY` がない場合、`hybrid` の検索は常にエラーになります。

レスポンスには次のようなフィールドが含まれます。

- `id`
- `objectKey`
- `contentType`
- `sizeBytes`
- `createdAt`
- `description`
- `thumbnailUrl`
- `fileName`: アップロード時のファイル名、または `null`
- `name`: ファイル名。ない場合は説明文の冒頭、どちらもなければ `null`
- `latestResult`: そのドキュメントに対する最新の実行の `state`、`review`、`answer`、`question`。まだ実行がなければ `null`

### OCR結果を読む

```http
GET /api/dashboard/documents/:id/ocr
```

各 OCR 結果には次の情報が含まれます。

- `ocrResultId`
- `ocrCreatedAt`
- `modelLabel`
- `text`
- `avgConfidence`
- `result`

### セグメンテーション結果を読む

```http
GET /api/dashboard/documents/:id/segmentations
```

各セグメンテーション結果には次の情報が含まれます。

- `segmentationId`
- `segmentationCreatedAt`
- `modelLabel`
- `prompt`
- 保存済みの派生画像がある場合は、その `document` 情報

### 見つかったものとその位置を読む

```http
GET /api/dashboard/documents/:id/findings
```

`results` には、ドキュメントのセグメンテーションと OCR 結果が1件ずつ、新しい順に最大50件入ります。`?runId=` を付けると、1つのワークフロー実行の結果だけを返します。各項目には次の情報が含まれます。

- `source`: `segmentation` または `ocr`
- `id`、`runId`、`modelLabel`、`createdAt`。`runId` と `modelLabel` は不明な場合 `null`
- `findings`: 見つかったもの。このフィールドができる前の結果など、位置が不明な場合は `null`。空の配列は何も見つからなかったことを表します。

1件の形はどのモデルでも同じです。

```json
{
  "kind": "text",
  "label": "Section-header",
  "text": "Directions",
  "confidence": 0.56,
  "box": [0.35, 0.401, 0.413, 0.418]
}
```

- `kind`: 物は `area`、読み取った文字は `text`
- `label`: 物の名前、または文字ブロックの種類
- `confidence`: 0〜1。モデルが返さない場合は `null`
- `box`: 正しい向きの画像の左上を原点とした割合 `[xMin, yMin, xMax, yMax]`、または `null`

### 1つのドキュメントの回答を読む

```http
GET /api/dashboard/documents/:id/results
```

`results` には、ドキュメントに対する直近20件の実行が新しい順に入ります。各項目は `/api/dashboard/results` の1行から `document`、`documentCount`、`runCount` を除いたもので、次の情報が加わります。

- `explanation`: モデル自身の言葉による回答の理由、または `null`
- `decidedFrom`: 回答の根拠になった結果の種類（`text`、`area`、または両方）。モデルが画像全体を見た場合は空です。
- `steps`: 各ステップの `nodeKey`、`label`、`startedAt`、`finishedAt`

### 前後のドキュメントを調べる

```http
GET /api/dashboard/documents/:id/neighbors
```

ドキュメント一覧と同じプロジェクトとソースのフィルターを受け取り、同じ順序（新しい順）で `previousId`、`nextId`、`position`（1から。フィルターに含まれない場合は `null`）、`total` を返します。

### ドキュメントを公開する

```http
GET /api/dashboard/documents/:id/publication
PUT /api/dashboard/documents/:id/publication
```

`PUT` は `{ "isPublished": true }` または `{ "isPublished": false }` を受け取ります。どちらも `isPublished` と `publicUrl` を返し、公開していない間の `publicUrl` は `null` です。公開するとサービス API と同じく visibility が `public` になり、取り消すと `org` になります。公開していないドキュメントは変わりません。`publicUrl` は[公開アドレス](#公開したドキュメントを開く)で、公開をやめると閉じます。

## 根拠付きコレクションチャット

```http
POST /api/dashboard/documents/chat
```

補足:

- セッション認証済みで、アクティブな組織コンテキストに入っている必要があります。
- リクエストボディは TanStack AI のチャット形式に沿っています。
- `messages` に加えて `conversationId` と `scope` を任意で渡せます。
- 現在の UI は組織単位で使いますが、API 側では `projectIds`、`apiKeyIds`、`documentIds` も受け取れます。
- レスポンスは Server-Sent Events でストリーミングされます。
- 出典カードは `assistant_sources` イベントとして流れ、ドキュメント情報や一致箇所の抜粋を含みます。
- ダッシュボード本体はこのエンドポイントをローカルの `/api/documents/chat` からプロキシします。

## ダッシュボードのリアルタイムフィード

```http
GET /api/dashboard/realtime
```

- Server-Sent Events を使います。
- ドキュメント系イベント: `document-created`, `ocr-created`, `description-upserted`, `segmentation-created`
- 実行系イベント: `run-created`, `run-step-changed`, `run-finished`, `run-reviewed`, `run-review-undone`
- ダッシュボード本体ではローカルの `/api/realtime/dashboard` にプロキシして利用します。

## ヘルスチェック

```text
GET http://localhost:3000/health   # API
GET http://localhost:3020/health   # Agents
GET http://localhost:3021/health   # MCP
```
