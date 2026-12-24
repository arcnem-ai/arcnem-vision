---
title: モデルプロバイダー
description: OpenAI、Anthropic、TypeSafe、Replicateがそれぞれ担当する機能、モデルを選ぶ設定、Anthropicだけで動かす方法。
---

worker ノード、supervisor ノード、ドキュメントチャット、ワークフローの下書き生成は、OpenAI、またはAnthropic API経由のClaudeで動きます。decision ノードは、OpenAI、またはTypeSafe AIのJevで動きます。そのほかのモデル機能は、それぞれ1つのプロバイダーに依存します。

| 機能 | OpenAI | Anthropic | TypeSafe（Jev） | Replicate |
|---|---|---|---|---|
| worker と supervisor ノード | 可 | 可 | 不可 | 不可 |
| ドキュメントチャットと下書き生成 | 可 | 可 | 不可 | 不可 |
| decision ノード | 可 | 不可 | 可（[画像は実験的](/ja/guides/decision-nodes/#画像の判定は実験的)） | 不可 |
| ドキュメントの意味検索（テキスト埋め込み） | 可 | 不可 | 不可 | 不可 |
| 画像と説明文の埋め込み、類似ドキュメント | 不可 | 不可 | 不可 | 可 |
| OCRとセグメンテーション | 不可 | 不可 | 不可 | 可 |

プロバイダー間のフォールバックはありません。必要なキーがない機能は、足りない設定名を示すエラーで停止します。

## キー

使うプロバイダーのキーを、それを呼び出すサービスごとに設定します。

| サービス | 設定 |
|---|---|
| エージェント（`models/agents/.env`） | ワークフローで使うモデルに応じて `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`TYPESAFE_API_KEY` |
| API（`server/packages/api/.env`） | チャットと下書き生成で使うモデルに応じて `OPENAI_API_KEY`、`ANTHROPIC_API_KEY` |
| MCPツール（`models/mcp/.env`） | 意味検索に `OPENAI_API_KEY`、埋め込み・OCR・セグメンテーションに `REPLICATE_API_TOKEN` |

どのサービスもプロバイダーのキーなしで起動します。キーがない、または拒否された場合は、その機能を使うときに報告されます。メッセージに出るのは設定名だけで、キーは出ません。エージェントにワークフローのモデルのキーがない場合、アップロードやダッシュボードからの実行は **Runs** タブに表示される前に停止します。メッセージはエージェントのログで確認してください。

## ワークフロー

ワークフローエディターで、worker や supervisor ノードごとにモデルを選びます。カタログには次のClaudeモデルがあり、すべて画像入力に対応しています。

| プロバイダー | モデル |
|---|---|
| `ANTHROPIC` | `claude-fable-5-2` |
| `ANTHROPIC` | `claude-opus-5-6` |
| `ANTHROPIC` | `claude-sonnet-5-6` |
| `ANTHROPIC` | `claude-haiku-5-5` |

1つのワークフローで複数のプロバイダーを組み合わせられます。Claudeでは次の点が異なります。

- `reasoning_effort` に使えるのは `low`、`medium`、`high`、`xhigh`、`max` です。`none` と `minimal` は保存時に拒否されます。
- `max_output_tokens` にはモデルの思考も含まれます。既定値は16,000です。
- `provider_strict_output` を使う場合、`maximum` や `maxItems` のようにClaudeの構造化出力が強制できない制限は、説明文として送られます。workerは最終的なJSONを `output_schema` 全体に対して検証します。
- Claudeのサイズ上限を超える画像は、縮小または再エンコードしてから送られます。
- Claude Fable 5.2とClaude Opus 5.6には、Anthropic側での30日間のデータ保持が必要です。ゼロデータ保持の組織では使えません。

`create_document_description` のように、どのモデルが書いたかを記録するツールノードでは、workerのモデルを変えるときに `model_provider` と `model_name` の定数も合わせて変更してください。

## チャットと下書き生成

APIの2つの設定でモデルを選びます。形式はどちらも `PROVIDER/model` です。

```bash
DOCUMENT_CHAT_MODEL=ANTHROPIC/claude-opus-5-6
WORKFLOW_DRAFT_MODEL=OPENAI/gpt-4.1-mini
```

生成される下書きは、説明文で別の指定がないかぎり、下書き生成モデルと同じプロバイダーのモデルを使います。

## Anthropicだけで動かす

1. エージェントとAPIに `ANTHROPIC_API_KEY` を設定します。
2. `DOCUMENT_CHAT_MODEL` と `WORKFLOW_DRAFT_MODEL` をClaudeモデルにします。
3. MCPサービスに `DOCUMENT_SEARCH_MODE=lexical` を設定します。既定の `hybrid` はOpenAIのテキスト埋め込みを使いますが、Anthropicには埋め込みモデルがありません。
4. 使うワークフローでClaudeモデルを選び、別のプロバイダーが必要なノード（埋め込み、OCR、セグメンテーションのツールと decision ノード）を外します。

スターターワークフロー **Describe and index images** は `gpt-4.1-mini` とReplicateの埋め込みを使います。Claudeで動かすには、`describe` のモデルを変更し、`save_description` の `model_provider` と `model_name` の定数を合わせ、`embed_document` と `embed_description` を削除します。類似ドキュメントの結果にはこれらの埋め込みが必要なので、空のままになります。

## Claudeが decision ノードにない理由

decision ノードは、プロバイダーが測定した確率を返します。Anthropic APIは確率を返さないため、Claudeモデルは対象外です。[decision ノード](/ja/guides/decision-nodes/#モデルレコードとアダプター)を参照してください。
