---
title: モデルプロバイダー
description: OpenAI、Anthropic、Google、OpenRouter、TypeSafe、Replicateがそれぞれ担当する機能、モデルを選ぶ設定、画像の送り先、1つのキーだけで動かす方法。
---

worker ノード、supervisor ノード、ドキュメントチャット、ワークフローの下書き生成は、OpenAI、Anthropic API経由のClaude、Google API経由のGemini、またはOpenRouterから選んだモデルで動きます。decision ノードは、OpenAI、GoogleのGemini Decision、またはTypeSafe AIのJevで動きます。そのほかのモデル機能は、それぞれ1つのプロバイダーに依存します。

| 機能 | OpenAI | Anthropic | Google | OpenRouter | TypeSafe（Jev） | Replicate |
|---|---|---|---|---|---|---|
| worker と supervisor ノード | 可 | 可 | 可 | 可 | 不可 | 不可 |
| ドキュメントチャットと下書き生成 | 可 | 可 | 可 | 可 | 不可 | 不可 |
| decision ノード | 可 | 不可 | 可（[Gemini Decision](/ja/guides/decision-nodes/#gemini-decision)） | 不可 | 可（[画像は実験的](/ja/guides/decision-nodes/#画像の判定は実験的)） | 不可 |
| ドキュメントの意味検索（テキスト埋め込み） | 可 | 不可 | 不可 | 不可 | 不可 | 不可 |
| 画像と説明文の埋め込み、類似ドキュメント | 不可 | 不可 | 可（[Gemini Embedding 2](#埋め込みモデル)） | 不可 | 不可 | 可 |
| OCRとセグメンテーション | 不可 | 不可 | 不可 | 不可 | 不可 | 可 |

プロバイダー間のフォールバックはありません。必要なキーがない機能は、足りない設定名を示すエラーで停止します。

## キー

使うプロバイダーのキーを、それを呼び出すサービスごとに設定します。

| サービス | 設定 |
|---|---|
| エージェント（`models/agents/.env`） | ワークフローで使うモデルに応じて `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY`、`TYPESAFE_API_KEY`。加えて `OPENROUTER_DATA_POLICY` |
| API（`server/packages/api/.env`） | チャットと下書き生成で使うモデルに応じて `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY`。加えて `OPENROUTER_DATA_POLICY` |
| MCPツール（`models/mcp/.env`） | 意味検索に `OPENAI_API_KEY`、埋め込み・OCR・セグメンテーションに `REPLICATE_API_TOKEN`、Geminiの埋め込みに `GEMINI_API_KEY` |

`GEMINI_API_KEY` は[Google AI Studio](https://aistudio.google.com/apikey)のGemini APIキーです。Google Cloudの認証情報と `GOOGLE_API_KEY` は読みません。

どのサービスもプロバイダーのキーなしで起動します。キーがない、または拒否された場合は、その機能を使うときに報告されます。メッセージに出るのは設定名だけで、キーは出ません。エージェントにワークフローのモデルのキーがない場合、そのワークフローの実行はすぐに失敗し、**Runs** タブのエラーに足りない設定名が出ます。

### プロバイダーに拒否されたとき

失敗した実行には、エラーの全文と並んで理由が文章で表示されます。

| 理由 | 条件 |
|---|---|
| プロバイダーがキーを拒否した | 401、またはキーが原因の 403。対応していない地域による 403 と、OpenRouter の 403 は含まれません |
| アカウントの残高がない、または上限に達した | 402、割り当ての使い切りを示す 429、Anthropicの「You have reached your specified API usage limits」 |
| プロバイダーにそのモデルがない | 404、またはモデルが存在しないという回答 |
| プロバイダーが応答しなかった | 再試行の後も続く 5xx、タイムアウト、接続の切断 |

どの理由にも、プロバイダー名と `OPENAI_API_KEY` のようなキーの設定名が出ます。キーそのものは出ません。

ワークフローの直近3件以上の実行がすべて失敗している間、**Overview** にお知らせが出ます。プロバイダーがキーを拒否した場合は1件目から出ます。お知らせには、ワークフロー、理由、始まった時刻、実行の件数と、その実行へのリンクがあります。次の実行が成功すると警告は消えます。有効なキーを設定してサービスを再起動した後、owner または admin はここで **Run again** を選べます。失敗した実行が新しい順に、指定した件数（一度に最大500件）だけ再び始まります。キーの拒否や残高不足が原因だった場合は、まず1件だけ実行すると、直ったかどうかを確認できます。失敗した実行が残っている間は、新しい実行が成功した後も、owner と admin には **Run again** の付いた控えめな1行が表示されます。何度も失敗した画像も、読み取りは1回だけです。より新しい実行がある画像は対象外です。

ダッシュボードの外でも知りたい場合は、エージェントに `SENTRY_DSN` を設定します。ワークフローと理由の組み合わせごとに、UTCの1日に1件のメッセージを送ります。内容は、ワークフローのID、理由、プロバイダー、設定名、実行の件数です。`SENTRY_DSN` がなければ何も送りません。

## ワークフロー

ワークフローエディターで、worker や supervisor ノードごとにモデルを選びます。カタログには次のClaudeモデルとGeminiモデルがあり、すべて画像入力に対応しています。

| プロバイダー | モデル |
|---|---|
| `ANTHROPIC` | `claude-fable-5-2` |
| `ANTHROPIC` | `claude-opus-5-6` |
| `ANTHROPIC` | `claude-sonnet-5-6` |
| `ANTHROPIC` | `claude-haiku-5-5` |
| `GOOGLE` | `gemini-4-carbon` |
| `GOOGLE` | `gemini-4-neon` |
| `GOOGLE` | `gemini-helium` |
| `GOOGLE` | `gemini-4-hydrogen` |

1つのワークフローで複数のプロバイダーを組み合わせられます。Claudeでは次の点が異なります。

- `reasoning_effort` に使えるのは `low`、`medium`、`high`、`xhigh`、`max` です。`none` と `minimal` は保存時に拒否されます。
- `max_output_tokens` にはモデルの思考も含まれます。既定値は16,000です。
- `provider_strict_output` を使う場合、`maximum` や `maxItems` のようにClaudeの構造化出力が強制できない制限は、説明文として送られます。workerは最終的なJSONを `output_schema` 全体に対して検証します。
- Claudeのサイズ上限を超える画像は、縮小または再エンコードしてから送られます。
- Claude Fable 5.2とClaude Opus 5.6には、Anthropic側での30日間のデータ保持が必要です。ゼロデータ保持の組織では使えません。

Geminiでは次の点が異なります。

- `reasoning_effort` に使える値はモデルごとに違います。`none` と `max` はどのモデルにもありません。

  | モデル | `reasoning_effort` |
  |---|---|
  | `gemini-4-carbon` | `low`、`medium`、`high` |
  | `gemini-4-neon`、`gemini-4-hydrogen` | `low`、`medium`、`high`、`xhigh` |
  | `gemini-helium` | `minimal`、`low`、`medium`、`high`、`xhigh` |

  それ以外の値は、ワークフローの保存時と実行の開始時に拒否されます。値はモデルレコードの `config` の `reasoning_efforts` で決まり、この仕組みはどのプロバイダーでも使えます。
- `max_output_tokens` にはモデルの思考も含まれます。設定しなければ、Google側の上限が使われます。
- エージェントのログの `output_tokens` には、ほかのプロバイダーと同じように思考も含まれます。
- 画像はJPEG、PNG、WebP、HEIC、HEIFに対応しています。GIFは最初のフレームをJPEGにして送り、7.5 MBを超える画像は縮小または再エンコードします。
- 1回の呼び出しに対するGoogleの上限に達した回答（`requires_continuation`）では、ノードがエラーで終わります。続きは取得しません。
- Googleのフィルターが止めた回答は拒否として扱い、再試行しません。

`create_document_description` のように、どのモデルが書いたかを記録するツールノードでは、workerのモデルを変えるときに `model_provider` と `model_name` の定数も合わせて変更してください。

## セグメンテーションモデル

`create_document_segmentation` ツールノードは、定数 `model_provider`、`model_name`、`model_version` でモデルを指定します。カタログには3つあります。

| プロバイダーとモデル | 選ぶ場面 | 入力 | 結果 |
|---|---|---|---|
| `REPLICATE` / `vufinder/sam3` | 探すものを言葉で指定できるとき。新しいワークフローではまずこれを選びます。物体ごとのピクセルを返すのはこのモデルだけです。 | `text_prompt`、`confidence_threshold`（0.5） | 物体ごとのスコア、枠、ピクセル |
| `REPLICATE` / `tmappdev/lang-segment-anything` | 既存のワークフローが使っているとき。 | `text_prompt` | マスクの画像だけ |
| `REPLICATE` / `cjwbw/semantic-segment-anything` | プロンプトなしで、すべての領域にラベルを付けたいとき。 | なし | モデル独自のJSONと画像。3つの中で最も遅く、費用も最も高くなります。 |

### SAM 3

SAM 3はMetaのモデルで、テキストのプロンプトに合う物体をすべて見つけます。ツールノードに次のフィールドを設定します。

| フィールド | 値 |
|---|---|
| `model_provider` | `_const:REPLICATE` |
| `model_name` | `_const:vufinder/sam3` |
| `model_version` | `_const:1bf97763d5dfd3a1584adca913a8ef4b43c684fca97e04e39e4c50a3a5e09650` |
| `input_params.text_prompt` | プロンプトが入った state のキー。固定する場合は `_const:pallet` のように `_const:` を付けます |

プロンプトは短い名詞句1つです。1回の呼び出しで、当てはまる物体をすべて見つけます。種類ごとにツールノードを分けてください。プロンプトがない呼び出しは、何も送らずに失敗します。`lang-segment-anything` を使っていたワークフローは、`result` を読んでいなければ、定数を変えるだけで済みます。

結果には物体ごとに1つの項目が入ります。画像に該当する物体がなければ、空のリストになります。

```json
{ "masks": [{ "label": "pillow", "score": 0.945, "box": [0.672, 0.603, 0.752, 0.674], "rle": { "size": [1024, 1024], "counts": "..." } }] }
```

`box` は左、上、右、下の位置で、画像に対する割合です。`rle` はCOCOの圧縮ランレングス形式のマスクで、`pycocotools` で読めます。`size` はモデルに送った縮小画像の高さと幅で、長辺は最大1024ピクセルです。物体に印を付けた画像は、ほかのモデルと同じようにドキュメントとして保存されます。

使う前に知っておくことは次のとおりです。

| | ReplicateのSAM 3 |
|---|---|
| MCPサービスのキー | `REPLICATE_API_TOKEN` |
| 費用 | 1回あたり約0.0022ドル（秒単位の課金） |
| 時間 | 約3秒。しばらく使われていないと、最初の実行でマシンの起動を5分以上待つことがあります |
| カタログの制限時間 | 420秒 |
| 物体の数 | 150個以上。上限は回答のサイズで決まります |
| `confidence_threshold` | スコアがこれより低い物体を除きます |
| 見つからない場合 | 空のリスト |
| 提供元 | Replicate用にまとめたのは [VuFinder](https://replicate.com/vufinder/sam3) で、MetaにもReplicateにも属していません。カタログはバージョンを1つに固定しているため、新しいバージョンが出てもここでは何も変わりません |

料金と時間は、Replicateのページで2026-12-24に確認したものです。実際にかかった時間と費用の見積もりは、呼び出しごとに `model_inference_calls` に記録されます。

このモデルにはMetaの[SAM License](https://github.com/facebookresearch/sam3/blob/main/LICENSE)が適用されます。商用利用は認められていますが、軍事、武器、核、諜報など、禁止されている用途があります。

## 埋め込みモデル

埋め込みは、画像やテキストを表す数値の列です。類似ドキュメントは、これを比較して探します。`create_document_embedding`、`create_description_embedding`、`find_similar_documents`、`find_similar_descriptions` の各ツールは、ノードで別のモデルを指定しないかぎりCLIPを使います。

| 項目 | ReplicateのCLIP（既定） | Gemini Embedding 2 |
|---|---|---|
| `model_provider` | 省略、または `_const:REPLICATE` | `_const:GOOGLE` |
| `model_name` | 省略、または `_const:openai/clip` | `_const:gemini-embedding-2` |
| `model_version` | 省略 | 省略 |
| MCPサービスのキー | `REPLICATE_API_TOKEN` | `GEMINI_API_KEY` |
| 読み取れる説明文の長さ | 77トークン | 8,192トークン |
| 料金 | Replicateに記載なし | 画像1枚あたり約$0.00012、テキスト100万トークンあたり$0.20 |

Googleの料金と上限は、Googleのページで2026-12-25に確認したものです。

**異なるモデルの埋め込みは比較できません。** 埋め込みはモデルごとに保存され、検索では1つのモデルの埋め込みだけを比較します。

- 1つのドキュメントに両方を保存できます。もう一方のモデルの定数を設定した `create_document_embedding` ノードを追加します。
- `find_similar_documents` には、埋め込みを作ったノードと同じ定数を設定します。ドキュメントにそのモデルの埋め込みがない場合、結果は空になります。
- CLIPの埋め込みしかないドキュメントは、Geminiでの検索に出ません。先にワークフローをもう一度実行してください。
- 長さがモデルの `embedding_dim` と違う埋め込みは、拒否され、保存されません。

説明文は、テキスト同士を比較する用途としてGoogleが示す形式で埋め込みます。ドキュメント検索はこの埋め込みを使わず、OpenAIの埋め込みを使います。

## OpenRouter経由のモデル

OpenRouterのキー1つで、多くの会社のモデルを使えます。カタログには最初は入っていないので、使いたいモデルを追加します。

1. ワークフローエディターで worker か supervisor ノードを選び、**Add a model from OpenRouter** をクリックします。
2. [openrouter.ai/models](https://openrouter.ai/models) にあるモデルIDを入力します（例: `mistralai/mistral-5-flash`）。
3. ノードでそのモデルを選びます。

モデルを追加できるのは、組織の owner か admin だけです。ほかのメンバーにはフォームが表示されませんが、追加済みのモデルは使えます。追加したモデルは、同じ環境のすべての組織で使えます。追加にキーは要りませんが、実行にはエージェントの `OPENROUTER_API_KEY` が必要です。

すべての組織の実行費用は、このキーのアカウントに請求されます。OpenRouterでキーに利用上限を設定してください。`AUTH_ENABLE_ORGANIZATION_CREATION=true` の場合、どのユーザーも組織を作って owner になり、モデルを追加できます。

ダッシュボードは、モデルの各ホストに何ができるかをOpenRouterに問い合わせ、モデルと一緒に保存します。ノードのモデル一覧には、そのノードに必要なことができるモデルだけが出ます。

| ノード | モデルに必要なこと |
|---|---|
| 画像を読む、または画像を読む supervisor のメンバーである | 画像入力 |
| ツールを持つ worker | ツール呼び出し |
| supervisor | 指定したツールを必ず呼び出せるホスト |
| `provider_strict_output` | 構造化出力 |
| `reasoning_effort` | 推論 |

1つのホストがすべてを満たす必要があります。ただし、画像入力はモデル全体で判断します。ワークフローの保存時と実行の開始時にも同じ規則を確認します。OpenRouterのホストが変わったときや `OPENROUTER_DATA_POLICY` を変えたときは、モデルをもう一度追加すると保存内容が更新されます。

実行の詳細では、各呼び出しに答えたモデルとホスト、トークン数、OpenRouterが返した場合は費用（米ドル）を確認できます。記録は実行の state の `__model:<node_key>` にあります。失敗したステップや時間切れのステップにも、失敗までに答えが返った呼び出しの記録が残ります。

エラーは、直すべき点を示します。残高がない、利用上限に達した、キーが拒否された、リクエストとデータポリシーに合うホストがない、などです。ホストが応答しない場合は、ほかのプロバイダーと同じように再試行します。OpenRouterは、ホストが応答しない場合とデータポリシーに従うホストがない場合に同じステータス（503）を返すため、メッセージには両方が出ます。

## 画像の送り先

OpenAI、Anthropic、Googleでは、画像とテキストを見るのは1社です。OpenRouterでは少なくとも2社になります。OpenRouterと、リクエストごとにOpenRouterが選ぶホストです。ホストの規則はそれぞれ異なり、リクエストを保存するホストや、学習に使うホストもあります。

**Googleに非公開の画像を送る場合は、有料のアカウントを使ってください。** 無料枠では、送った内容と回答がGoogleの製品改善に使われます。有料枠では使われませんが、不正利用を調べるためにプロンプトと回答が一定期間保存されます。またGoogleのInteractions APIは既定でリクエストを保存しますが、Arcnem Visionは常に無効にします（`store: false`）。

Googleはプロンプトの先頭部分もキャッシュします。画像が含まれることもあり、`store: false` では無効になりません。Gemini 4のモデルでは、有料枠でも、このキャッシュの一部がGoogleのディスクに最長12時間残ることがあります。Gemini 3以前のモデルでは、メモリーにだけ置かれます。Gemini 4のキャッシュをディスクに残さないのは、ゼロデータ保持の例外をGoogleが承認したプロジェクトだけです。Googleの[ゼロデータ保持のページ](https://ai.google.dev/gemini-api/docs/zdr)を参照してください。

`OPENROUTER_DATA_POLICY` で、OpenRouterが選べるホストを制限します。エージェントとAPIに同じ値を設定してください。

| 値 | 画像とテキストを見る可能性があるホスト |
|---|---|
| `zdr`（既定） | OpenRouterがゼロデータ保持の対象として挙げるホストだけ。最も厳しい設定です。 |
| `deny` | OpenRouterがデータを収集しないとしているホスト。ゼロ保持は条件ではないため、一定期間リクエストを保存することがあります。 |
| `allow` | すべてのホスト。データを保存するホストや学習に使うホストも含みます。 |

合うホストがなければ、リクエストは失敗します。ポリシーの外のホストに送られることはありません。

**`zdr` には例外が1つあり、OpenRouterのアカウント側で閉じる必要があります。** OpenRouterは、アカウントで禁止しないかぎり、ゼロデータ保持でも *Safety Retention* のホストを許可します。このホストは、不正利用を調べるために、どのリクエストも一定期間保存することがあります（学習には使いません）。たとえばGoogleのホストは、検知されたプロンプトを最長90日保存することがあります。リクエスト側では無効にできません。これらのホストを除外するには、OpenRouterの[プライバシー設定](https://openrouter.ai/settings/privacy)で **ZDR only** を選びます。セルフサービスのアカウントでは、選ぶまでSafety Retentionが許可されています。ノードのインスペクターには、該当するホストの名前が出ます。

OpenRouter自身は、ログ記録を有効にしないかぎりプロンプトを保存しないとしています。児童性的虐待コンテンツの検査で検知されたものは例外です。これらはOpenRouterと各ホストの説明であり、Arcnem Visionでは確認できません。画像を見る会社を1社に限る必要がある場合は、その会社のAPIを直接使ってください。

画像はデータとして送られます。ストレージへのリンクは送りません。テキストやツールの結果に署名付きのストレージリンクが含まれる場合、ワークフローはモデルが読む前に `[link removed]` に置き換えます。リンクはワークフローの state に残り、後のステップで使えます。

## チャットと下書き生成

APIの2つの設定でモデルを選びます。形式はどちらも `PROVIDER/model` です。

```bash
DOCUMENT_CHAT_MODEL=ANTHROPIC/claude-opus-5-6
WORKFLOW_DRAFT_MODEL=OPENAI/gpt-4.1-mini
```

Geminiモデルは `GOOGLE/` とモデル名です（例: `GOOGLE/gemini-helium`）。OpenRouterでは、モデルの部分がモデルIDになります（例: `OPENROUTER/mistralai/mistral-5-flash`）。チャットにはツール呼び出しと構造化出力、下書き生成には構造化出力ができるモデルが必要です。この2つの設定で使うモデルは、カタログになくてもかまいません。

プロバイダーがリクエストを制限しているときや応答しないとき、チャットと下書き生成はモデルの呼び出しごとに最大4回試し、最初の試行から20秒を過ぎると新しい試行を始めません。その後、何が起きたかを表示します。

生成される下書きは、説明文で別の指定がないかぎり、下書き生成モデルと同じプロバイダーのモデルを使います。

## 1つのキーだけで動かす

AnthropicまたはGoogleのキー1つだけで動かせます。

1. エージェントとAPIに `ANTHROPIC_API_KEY` または `GEMINI_API_KEY` を設定します。
2. `DOCUMENT_CHAT_MODEL` と `WORKFLOW_DRAFT_MODEL` をClaudeまたはGeminiのモデルにします。
3. MCPサービスに `DOCUMENT_SEARCH_MODE=lexical` を設定します。既定の `hybrid` はOpenAIのテキスト埋め込みを使いますが、ほかのモデルでは代用できません。
4. 使うワークフローでClaudeまたはGeminiのモデルを選び、別のプロバイダーが必要なノードを外します。OCRとセグメンテーションのツール、Anthropicの場合は埋め込みのツールも対象です。Googleの場合は、埋め込みのツールに[Gemini Embedding 2](#埋め込みモデル)を指定し、MCPサービスに `GEMINI_API_KEY` を設定します。decision ノードは、Googleのキーがあれば `gemini-decision-2` で動きます。Anthropicだけの場合は外してください。

スターターワークフロー **Describe and index images** は `gpt-4.1-mini` とReplicateの埋め込みを使います。ClaudeやGeminiで動かすには、`describe` のモデルを変更し、`save_description` の `model_provider` と `model_name` の定数を合わせ、`embed_document` と `embed_description` を削除するか、GoogleのキーがあればGemini Embedding 2を指定します。埋め込みがない場合、類似ドキュメントの結果は空のままです。

## ClaudeとOpenRouterが decision ノードにない理由

decision ノードは、プロバイダーが測定した確率を返します。Anthropic APIは確率を返さないため、Claudeモデルは対象外です。Googleが確率を返すのはGemini Decisionのモデルだけなので、ほかのGeminiモデルも対象外です。OpenRouterには別の decision 用エンドポイントがありますが、Arcnem Visionはまだ使っておらず、チャットモデルはこうした確率を返しません。[decision ノード](/ja/guides/decision-nodes/#モデルレコードとアダプター)を参照してください。
