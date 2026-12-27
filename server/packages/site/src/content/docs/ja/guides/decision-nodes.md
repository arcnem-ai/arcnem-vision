---
title: decision ノード
description: 1つの state 値について型付きの質問を投げ、確率付きの回答を受け取り、condition ノードで分岐させます。
---

`decision` ノードは、1つの state 値（アップロード画像、OCR テキスト、前段のステップが書いた JSON など）について、decision モデルに1つ以上の型付きの質問を投げます。返ってくるのは自由文ではなく数値です。はい/いいえの質問なら確率、選択式なら選ばれた値と各値の確率、段階評価なら順序付きレベル上のスコアが返ります。後ろに `condition` ノードを置けば、LLM をもう一度呼ばずにその数値で分岐できます。

「この画像は文字が読めるほどシャープか」「これはどの種類の書類か」のような、安く構造化された判定が欲しいときに decision ノードを使います。文章の生成、ツール呼び出し、複数ステップの推論が必要なら `worker` を使ってください。

## ノードの設定

decision ノードには次のものを設定します。

- **モデル**: decision モデル。[モデルレコードとアダプター](#モデルレコードとアダプター)を参照してください。
- **`inputKey`**: 判定対象の state キー
- **`outputKey`**: 回答の書き込み先
- **ツールは設定できません。**

`config` の項目は次のとおりです。

| 項目 | 必須 | 意味 |
|---|---|---|
| `input_mode` | はい | `inputKey` の値の読み方。`image_url`、`text`、`json` のいずれか。`image_url` では実行時に画像をダウンロードし、必要に応じて縮小してから data URL としてプロバイダーに送ります。`json` では値が正しい JSON である必要があります。 |
| `input_prompt` | いいえ | すべての質問に共通して、入力の前に送る補足の指示 |
| `questions` | はい | 1〜400個の質問 |

各質問には `name`、`type`、`instructions` があります。名前はノード内で一意で、`^[a-zA-Z][a-zA-Z0-9_]{0,63}$` に合っている必要があります。`instructions` は必須です。

```json
{
  "input_mode": "image_url",
  "questions": [
    {
      "name": "sharp",
      "type": "predicate",
      "instructions": "The image is in focus and its text or main subject is sharp enough to read."
    },
    {
      "name": "doc_type",
      "type": "choice",
      "instructions": "What kind of document is shown?",
      "choices": [
        { "value": "receipt" },
        { "value": "other", "description": "Anything that is not a receipt." }
      ]
    },
    {
      "name": "legibility",
      "type": "score",
      "instructions": "How readable is the main text?",
      "levels": [
        { "value": "unreadable" },
        { "value": "partly readable" },
        { "value": "clear" }
      ]
    }
  ]
}
```

ダッシュボードではキャンバスの上の **Decision** をクリックし、一覧からモデルを選び（decision モデルだけが表示されます）、入出力キーと入力モードを設定してから、質問エディターで質問を追加します。

## 質問の種類

| 種類 | 追加の項目 | 回答 |
|---|---|---|
| `predicate` | なし | `probability`: 指示文の内容が正しい確率（0〜1） |
| `choice` | `choices`: 重複のない値を2〜255個。各値に任意で `description` | `choice`: 選ばれた値、`confidence`、各値の `probabilities` |
| `score` | `levels`: 重複のないレベルを低い順に2〜10個。各レベルに任意で `description` | `score`: 最初のレベルを0とした、レベル上の小数の位置。`confidence` と、各レベル名の `probabilities` |

predicate には choices も levels も付けられません。choice には levels、score には choices を付けられません。

## 出力

ノードは、質問名をキーにしたオブジェクトを `outputKey` に書き込みます。上の設定で `outputKey` を `quality` にした場合は次のようになります。

```json
{
  "sharp": { "type": "predicate", "probability": 0.93 },
  "doc_type": {
    "type": "choice",
    "choice": "receipt",
    "confidence": 0.88,
    "probabilities": { "receipt": 0.88, "other": 0.12 }
  },
  "legibility": {
    "type": "score",
    "score": 1.7,
    "confidence": 0.8,
    "probabilities": { "unreadable": 0.05, "partly readable": 0.2, "clear": 0.75 }
  }
}
```

モデルが理由を返した場合は、回答に最大2文の `reason` も入ります。現在、以下の3つのプロバイダーは理由の返却を文書化していないため、これに依存しないでください。

プロバイダーが質問への回答を拒否した場合や、回答が質問に合わない場合（確率がない、選択肢にない値が選ばれた、0〜1の範囲外の数値がある など）は、ノードが失敗し、実行も失敗します。一部だけが書き込まれることはありません。

## 回答で分岐する

decision ノードの後ろに `condition` ノードを置きます。`source_key` に decision の `outputKey` を指定し、`source_path` で数値までたどり、`gt`、`gte`、`lt`、`lte` で比較します。

```json
{
  "source_key": "quality",
  "source_path": "sharp.probability",
  "operator": "gte",
  "value": "0.8",
  "case_sensitive": false,
  "true_target": "extract_ocr",
  "false_target": "END"
}
```

`source_path` はドット区切りのパスです。`source_key` の値が JSON 文字列なら先にパースされます。パスが解決できない場合や値が数値でない場合、condition ノードは黙って false 側に進むのではなく失敗します。choice の結果で分岐したいときは、`source_path: "doc_type.choice"` と `equals` を使います。

シードの **Image Quality Gate** ワークフローと、その公開テンプレートはこの形そのものです。`quality_gate`（decision）が画像がシャープかどうかを尋ね、`route_quality`（condition）は `sharp.probability` が `0.8` 以上なら `extract_ocr` へ進み、そうでなければ実行を終了します。シードには、ゲートを通過する実行と、ゲートで止まる実行が1件ずつ入っています。

## 来歴と確認できる場所

ノードは回答とあわせて、`__decision:<node_key>` に来歴を書き込みます。

```json
{
  "provider": "OPENAI",
  "model": "gpt-6-luna",
  "model_version": "gpt-6-luna",
  "adapter": "openai_decisions",
  "input_mode": "image_url",
  "questions": [ ... ],
  "usage": { "input_tokens": 1234, "cached_input_tokens": 0, "cache_write_tokens": 0 },
  "latency_ms": 412
}
```

プロバイダー、ノードで選んだモデル、プロバイダーが回答したと報告したバージョン（`model_version`。報告がなければ省略）、アダプター、実際に投げた質問、トークン使用量、レイテンシが記録されます。入力そのものは含まれません。

回答と来歴はどちらも、`agent_graph_run_steps` のステップの `state_delta` と、実行の `final_state` に保存されます。そのため次の場所で確認できます。

- ダッシュボードの **Runs** では、decision ステップごとに回答と確率の表、プロバイダーとモデルのバージョン、トークン使用量、レイテンシが表示されます
- サービス API のクライアントは、`GET /api/service/workflow-executions/:id` が返す実行の `finalState` で確認できます

## 実行に確認が必要になる条件

`GET /api/dashboard/results` は、人の対応が必要なもの、つまり失敗した実行と確認が必要な実行を一覧にします。「確認が必要」という状態は保存されず、実行の記録から決まります。完了した実行は、次のいずれかに当てはまると確認が必要になります。

1. **ゲートで止まった。** condition ノードが実行を `END` に進めたため、その後のステップが動いていません。
2. **判断が不確かである。** 回答の確からしさが 80% 未満です。この値は Image Quality Gate のしきい値です。確からしさは、`predicate` では `probability` と「1 − `probability`」の大きいほう、`choice` では `confidence`(ない場合は選ばれた値の確率)、`score` では `confidence` です。その回答を condition ノードが読む場合は、ワークフロー自身のしきい値があるため、1 だけが適用されます。
3. **ワークフローが確認を求めている。** worker の構造化出力の `finding_type` または `result_type` が `manual_review_required` か `needs_better_image` です。

することがもうないなどの理由で意図的に実行を終える condition も、ゲートとして扱われます。これを避けるには、その分岐を `END` ではなく最後のステップにつなぎます。

対応が必要になるのは、同じワークフローが同じドキュメントで動いた最新の実行だけで、開始から **14日間** に限ります。**Looks right** または **Wrong** を押すと、組織の全員についてそれより早く終わり、誰がいつ押したかが実行に残ります。確信度の高い回答が誤っていることもあるため、完了した実行にも両方のボタンがあります。それより古い実行は **Runs** に残ります。同じワークフローで理由も同じ失敗は、件数付きの1行にまとまります。毎回失敗するワークフローは、実行の古さに関係なく、一覧の上のお知らせにも出ます。[プロバイダーに拒否されたとき](/ja/guides/model-providers/#プロバイダーに拒否されたとき) を参照してください。

この条件は現在のワークフローを参照します。condition や出力キーを変更すると、以前の実行にも変更が反映されます。

## モデルレコードとアダプター

decision ノードには、`config.decision_adapter` にモデルのプロバイダーに対応した既知のアダプター名を持つモデルが必要です。既定値もフォールバックもなく、アダプターがない、または未知の場合は検証で失敗します。一方、worker と supervisor にはチャットモデルが必要なので、decision モデルはそちらのモデル一覧には表示されません。

カタログには decision モデルが3つ入っています。プロバイダーは、ノードごとにモデルで選びます。

| プロバイダー | 名前 | 種類 | `config` |
|---|---|---|---|
| `OPENAI` | `gpt-6-luna` | `decision` | `{ "decision_adapter": "openai_decisions" }` |
| `GOOGLE` | `gemini-decision-2` | `decision` | `{ "decision_adapter": "google_decisions" }` |
| `TYPESAFE` | `jev-1.16.0` | `decision` | `{ "decision_adapter": "typesafe_systemone" }` |

`openai_decisions` アダプターは OpenAI の `POST /v1/decisions` を呼び、エージェントサービスの環境変数 `OPENAI_API_KEY` を使います。`google_decisions` アダプターは Google の `POST /v1beta/decisions` を呼び、`GEMINI_API_KEY` を使います。[Gemini Decision](#gemini-decision) を参照してください。`typesafe_systemone` アダプターは TypeSafe の `POST /v1/systemone` を呼び、同じ場所の `TYPESAFE_API_KEY` を使います。[TypeSafe AI の Jev](#typesafe-ai-の-jev) を参照してください。

どのアダプターも同じ規則に従います。1回のリクエストの上限は60秒です。サービスに接続できない場合と、5xx、529、レート制限（429）の場合は最大3回まで試します。割り当ての使い切りと拒否されたキー（401）は再試行しません。プロバイダーが待ち時間を指定した場合は、その後に再試行します。エラーに出るのはステータスか足りない設定名だけで、入力は出ません。プロバイダーが `max_tokens_exceeded` のようなエラーコードを返した場合は、エージェントのログの `provider request` の行に `code` として残ります。

Claude モデルは decision ノードでは使えません。decision の回答にはプロバイダーが測定した確率が付きますが、Anthropic API はそれを返しません。Messages API には対数確率がなく、decision 用のエンドポイントもありません。Claude が自分の確信度として書く数値は生成されたテキストなので、Arcnem Vision はそれを確率として扱いません。確率なしの選択でよい場合は、`output_schema` を設定した Claude の worker と condition ノードを使ってください。

`gemini-helium` などのほかの Gemini モデルも使えません。Google が確率を測定するのは Decisions API だけで、そこで動くのは Gemini Decision のモデルだけです。ほかのモデルを動かす API は確率を返しません。

OpenRouterから追加したモデルも decision ノードでは使えません。OpenRouterには独自の decision 用エンドポイントがありますが、Arcnem Vision にはまだそのアダプターがありません。

グラフのコードが使うのは、`models/agents/clients/decider.go` の `Decider` インターフェースだけです。

```go
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (*DecisionResult, error)
}
```

`clients.NewDecider` がモデルレコードからアダプターを選び、`clients.ValidateDecisionResult` がどのアダプターの結果も質問と照らし合わせて検証してから state に渡します。

### アダプターを追加する

1. `models/agents/clients` で、そのプロバイダー用に `Decider` を実装します。各回答を `DecisionAnswer` に変換し、拒否には `Refused` を設定し、`DecisionUsage` を埋めます。エラーメッセージに入力内容を含めないでください。
2. `decider.go` にアダプター名の定数を追加し、対応するプロバイダーと一緒に `decisionAdapterProviders` に登録し（`DecisionAdapter` はここを参照します）、`NewDeciderAt` の switch に case を追加します。`model_client.go` の `apiKeySettings` にそのプロバイダーがまだなければ、プロバイダーとキーを入れる環境変数名を追加します。
3. `server/packages/shared/src/dashboard/workflow-model-compatibility.ts` の `DECISION_ADAPTERS` に同じ名前とプロバイダーを追加し、ダッシュボードと API が decision ノード用にそのモデルを選べるようにします。
4. `config.decision_adapter` に新しい名前を設定したモデルレコードを追加します（例: `server/packages/db/src/catalog.ts` の `CATALOG_MODELS`）。
5. アダプターのリクエストとレスポンスの変換について、対象を絞ったテストを追加します。

## Gemini Decision

`gemini-decision-2` は Google の decision 専用モデルです。文章を書かないため、選べるのは decision ノードだけです。Google はこの確率を較正済みとしていますが、[キャリブレーション](#キャリブレーション)にあるとおり、しきい値は自分で測定して決めてください。

- **選択肢の順序は影響しません。** Google は、モデルが読む前に `choice` の値を名前順に並べ替えます。
- **choice の値は128文字までです。** 改行などの制御文字と、全角スペースのような半角以外のスペースは使えません。合わない値があるとノードは失敗し、エラーに質問の名前が出ます。短い値と説明を使ってください。
- **`predicate` にあるのは確率だけで、確信度はありません。** ほかのプロバイダーと同じです。Google は確信度も返しますが、使いません。
- **ブロックされた入力ではノードが失敗します。** Google のフィルターがリクエストを止めると、エラーのステータスは `refused` になります。
- **画像**は JPEG、PNG、WebP、HEIC、HEIF に対応しています。GIF は最初のフレームを JPEG にして送ります。

Google は回答したバージョンもキャッシュされたトークンも返さないため、`model_version` は省かれ、キャッシュの数は 0 のままです。Decisions API は `v1beta` なので、Google が変更する可能性があります。

## TypeSafe AI の Jev

[Jev](https://docs.typesafe.ai) は decision 専用のモデルです。文章を書かないため、選べるのは decision ノードだけで、worker、supervisor、ドキュメントチャット、下書き生成では使えません。別名の `jev-latest` は指すバージョンが変わることがあるので、カタログでは長期サポートのある `jev-1.16.0` に固定しています。

`predicate` は Jev の yes/no の質問 `noul` になります。Jev はこれに確率だけを返し、confidence は返さないため、Arcnem Vision も表示しません。`choice` と `score` の confidence と確率は、Jev が返した値のままです。Jev はキャッシュされたトークンを報告しないので、その数は 0 のままです。

### 画像の判定は実験的

TypeSafe は画像入力をまだ本番向けとしておらず、形式、上限、精度はリリースごとに変わる可能性があります。Jev での `image_url` は試用にとどめ、先に自分の画像で測定してください。

エージェントは画像のコピーを Jev の上限に合わせます。保存された元の画像は変わりません。

- 1568 ピクセルを超える辺がある画像は縮小され、JPEG として送られます。GIF は最初のフレームの JPEG として送られます。JPEG では透明な部分は白になり、EXIF の回転情報がある写真は正しい向きに直されます。
- 280 ピクセル未満の辺がある画像では、画像のサイズを示すエラーでノードが失敗します。ピクセルを足すと小さすぎて判定できないことが隠れるため、拡大はしません。縮小すると短い辺が 280 ピクセルを下回る細長い画像も同じです。
- WebP や HEIC など、ほかの形式はエラーになります。アップロードの前に PNG か JPEG に変換してください。

### 既知の弱点

- **正確に数えられません。** ツールで数えるか、項目ごとに1つずつ質問してください。
- **choice では最初の選択肢に寄る傾向があります。** 選択肢は設定した順に送られます。順序を変えても回答が変わらないか確認してください。
- **画像や入力の中の文章で回答が動くことがあります。** それを狙った文章が文書に書かれている場合もあります。

取り消せないことを、Jev の回答だけで承認しないでください。間に人か決定的なチェックを入れてください。TypeSafe の [Model jaggedness](https://docs.typesafe.ai/model-jaggedness) に、より詳しい一覧があります。

## コスト

OpenAI の `gpt-6-luna` による decision の料金は、キャッシュされていない入力トークン100万あたり $0.10 で、出力には課金されません。来歴の `input_tokens` には `cached_input_tokens` と `cache_write_tokens` がすでに含まれています。1つのノードの質問はすべて1回のリクエストと1つの入力を共有するので、同じノードに質問を足すほうが、同じ画像をもう一度送る2つ目のノードを追加するより通常は安く済みます。処理量を見積もる前に、実際の実行でトークン数を確認してください。

Google の `gemini-decision-2` の料金は、有料枠で入力トークン100万あたり $0.10 で、出力には課金されません。質問ごとに、その文面の分のトークンが加わります。

TypeSafe の `jev-1.16.0` の料金は、2027年1月1日から入力トークン100万あたり $0.042（それまでは半額）で、出力には課金されません。画像も入力トークンとして数えられます。

## キャリブレーション

確率は較正済みのオッズではなく、比較のためのスコアとして扱ってください。較正されているとは限らず、同じ内容でも質問の種類によって値が食い違うことがあります。ある検証では、70%の確率で表が出るコインについて、choice の質問は98%、predicate はおよそ70%を返しました。`0.8` のようなしきい値は、自分の入力のサンプルで測定して決め、モデルや質問の文言を変えたら見直してください。
