---
title: コマンド一覧
description: 各サービスの開発でよく使うコマンド。
---

## サービスの起動

```bash
tilt up
```

Tiltが依存関係をインストールし、インフラを起動し、マイグレーションを実行し、すべてのサービスを起動します。Tilt UI（`http://localhost:10350`）でログの確認やシード・イントロスペクトなどの手動リソース実行ができます。

## データベース

```bash
cd server/packages/db && bun run db:generate   # マイグレーション生成
cd server/packages/db && bun run db:migrate    # マイグレーション適用
cd server/packages/db && bun run db:studio     # Drizzle Studio UI
cd server/packages/db && bun run db:seed       # シードデータ
```

Tiltは起動時に`db:migrate`を自動実行。マイグレーション生成、シード、イントロスペクトはTilt UIの手動トリガーとして利用可能。

### 本番環境のブートストラップ

```bash
cd server/packages/api && bun run bootstrap    # カタログとサンプルワークフローをインストールし、オーナーがいなければ最初のオーナーを作成
cd server/packages/api && bun run deploy:prepare # データベースを待ってマイグレーションし、ブートストラップ
```

`db:seed` は使い捨てのローカルデータベースにデモデータを入れるものです。最初にデータベースを空にするため、`SEED_ALLOW_REMOTE_DATABASE=true` を設定しない限り、ローカルでないホストは拒否します。デプロイ環境では、マイグレーションの後に代わりに `bootstrap` を実行します。モデルとツールのカタログをインストールし、データベースにオーナーがいない間は、最初のオーナー（`BOOTSTRAP_OWNER_EMAIL`）と組織（`BOOTSTRAP_ORGANIZATION_NAME`）、デフォルトのプロジェクト、スターターワークフローを作成します。この2つの設定が必要なのは最初のデプロイだけです。オーナーが一人でもいればオーナーの手順はスキップされ、設定は未設定でも構いません。別の `BOOTSTRAP_OWNER_EMAIL` を指定しても2人目のオーナーは作成されず、無視されたことがログに出力されます。実行のたびに、足りないサンプルワークフローを最初の組織に追加します。既存のものは変更しないため、編集、名前の変更、アーカイブをしたサンプルはそのまま残ります。カタログの手順は既存のものをスキップするので、デプロイのたびに実行しても安全です。オーナーはメールのコードでサインインするため、サインアップは無効のままにできます。

APIは `AUTH_EMAIL_DELIVERY` の設定に従ってサインインコードを送ります。`resend` はメールで送り（`RESEND_API_KEY` と `TRANSACTIONAL_EMAIL_ADDRESS` が必要）、`log` はAPIのログに書き出します。ログを読める人は誰としてでもサインインできるため、`log` はローカル環境か、デプロイのログにアクセスできるのが自分だけの場合にのみ使ってください。

## Goモデル生成

スキーマ変更後、Drizzle管理のPostgresスキーマからGoモデルを再生成：

```bash
cd models/db && go run ./cmd/introspect
```

Tilt UIの手動トリガーとしても利用可能。

## リント＆解析

```bash
cd server && bunx biome check packages         # TypeScriptリント/フォーマット
```

## テスト

```bash
cd server && bun test                          # API and shared contract tests
```

## ドキュメントサイト

`tilt up`で自動起動、または単体で実行：

```bash
cd server
bun install --frozen-lockfile
bun run --filter arcnem-vision-docs dev         # ドキュメントサイト :4321
```
