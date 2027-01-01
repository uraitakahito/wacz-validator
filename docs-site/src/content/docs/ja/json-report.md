---
title: JSON レポート
description: wacz-validator-validate が出力する JSON の形式と、その安定性の約束。
---

`wacz-validator-validate` は JSON オブジェクトを 1 つ標準出力に書きます。**これが唯一の
出力形式**で、切り替えるフラグはありません（同じ report を対話的に読むなら、別
バイナリの `wacz-validator` — `@wacz-validator/tui` — を使います）。CI スクリプトや wacz-validator の
下流にとってのインターフェースなので、形式は偶然ではなく意図的に決めてあります。

```sh
wacz-validator-validate samples/wikipedia.wacz | jq '.summary'
```

## トップレベル

```ts file="packages/core/src/validate/domain.ts#report"
```

**「この archive は使えるか」は `summary.failed === 0`** です。派生値を別フィールド
として持たせていた時期がありますが、`summary` とずれる余地を作るだけなので
やめました。

```sh
wacz-validator-validate a.wacz | jq '.summary.failed == 0'
```

`issues` は rule の登録順で、構造的な check が先に来るため、最も可能性の高い
producer バグが上の方に上がります。

### `source` — どこの archive か

3 つの形があります。

| `kind` | 欄 | 例 |
| --- | --- | --- |
| `file` | `path` | `/var/archives/a.wacz`（**絶対パス**） |
| `s3` | `uri` | `s3://bucket/key.wacz` |
| `http` | `url` | `https://example.com/a.wacz` |

**`http` の `url` からは query を落としてあります。** 署名付き URL
（`?X-Amz-Signature=…`）で検証したとき、その署名が報告に残ると、報告を見られる
相手が期限内は archive を読めてしまいます。署名は資格情報であって、
「どこの何か」ではありません。`s3` の `uri` に接続設定（`forcePathStyle`）を
載せないのと同じ判断です。

## Summary

```ts file="packages/core/src/validate/domain.ts#report-summary"
```

`durationMs` は validation の実行時間で、プロセス起動時間は含みません。

**数の単位はそろっていません。** `passed` は rule の数（`error` を 1 件も出さなかった rule。
warning だけを出した rule もここに入ります）で、`failed`・`warnings`・`info` は issue の数です。
1 つの rule が error を 3 件出すと `failed` は 3 になります。rule ごとに数えるなら
[`rules`](#rules--rule-ごとに-1-行) を読んでください。

## Issue

各 issue はそれを上げた rule を名乗るので、prose を解析しなくても rule 単位で
絞り込み・差分が取れます。

- `rule` — 安定した `<area>/<short-name>` 識別子。[Rules](/wacz-validator/ja/rules/) の
  表と同じ文字列です。localise せず、version 間で書式を変えません。
- `severity` — profile による組み替え後の値。つまり「その実行が実際にどう判断したか」です。
- `messageKey` + `params` — メッセージは**事前にレンダリングされた prose では
  ありません**。core は i18n キーとランタイム値だけを持ち、renderer が locale
  カタログで解決します。TUI と capture-workbench（browser のクライアント）が同じ report を
  別の言語で提示できるのはこのためです。
- `location` — rule が言える場合の、archive 内の位置。
- `details` — rule 固有の付加情報（hash の差分、hex dump など）。意図的に型を
  持たせておらず、renderer が rule ごとに整形します。
- `docs` — 出典となる仕様の該当箇所へのリンク。指摘から根拠の本文までたどれます。
- `conformance` — **仕様**がどれだけ強く要求しているか（`MUST` / `MUST NOT` /
  `SHOULD` / `SHOULD NOT` / `MAY`）。rule が書くのではなく rule 名から解決するので、
  rule 定義が唯一の情報源のままになります。

### 同じ本で繰り返す指摘はまとめます

WARC 1.1 の記録を見る `warc/*` の rule は、本の全部の記録で同じものを見つけることがあります。`browserhive/redacted-records`・`browserhive/http-message-length`・`browserhive/digest-form` も同じです。
そのときは同じ本・同じ message の issue を 4 件まで出し、4 件目の `params.more` に、出さなかった残りの件数を入れます。
その issue の `message` の末尾には「（同じ本にほか N 件）」が付きます。
`browserhive/trace-shape` は `trace/events.jsonl` の、`browserhive/random-shape` は `random/values.jsonl` の全部の行で同じものを見つけることがあり、同じまとめ方をします。
こちらの `message` の末尾は「（同じファイルにほか N 件）」です。
`summary` が数えるのは report に出した issue で、見つけた回数ではありません。

### `severity` と `conformance` は別の問いに答えます

`severity` は違反に対して wacz-validator がどうするか、`conformance` は仕様が何を
要求しているかです。**片方で絞っても、もう片方の代わりにはなりません。**

corpus（タグ `v0.3.0`）の全標本を、wacz-validator v0.46.2 の `spec` profile で検証して数えた issue の数:

| conformance | error | warning | info |
| --- | ---: | ---: | ---: |
| `MUST` | 23 | **15** | 0 |
| `SHOULD` | **1** | 8 | 1 |
| `MAY` / `MUST NOT` | 0 | 6 | 0 |

太字の 2 つが、片方から他方を予想できないことを示しています。
`datapackage/resources-complete` は `MUST` ですが `warning` —— ZIP に未宣言の
ファイルがあっても replay は止まりません。`datapackage/digest` は逆向きで、
仕様は `SHOULD` に留めていますが、hash が合わないのはアーカイブが変更された
可能性があるため wacz-validator は `error` にします。

なお **`summary.failed` は `severity` だけを数えます** —— 適合レベルは見ません。
**`MUST` に違反していても `failed` が 0 になりえます**。仕様準拠の観点が要るなら、
issue から自分で読み取ってください。

```sh
# wacz-validator が「壊れている」と判断したもの
wacz-validator-validate archive.wacz | jq '[.issues[] | select(.severity == "error")]'

# 仕様が要求しているもの
wacz-validator-validate archive.wacz | jq '[.issues[] | select(.conformance == "MUST" or .conformance == "MUST NOT")]'

# 両者が食い違っている箇所 —— たいていここがいちばん情報量があります
wacz-validator-validate archive.wacz | jq '[.issues[]
  | select((.conformance == "MUST" and .severity != "error")
        or (.conformance != "MUST" and .severity == "error"))]'
```

これを行う CLI フラグはまだありません。report は 2 軸とも持っており、絞り込みは
呼び出し側に委ねています。

## 安定性の約束

`validatorVersion` は、consumer が schema の drift を推測ではなく検出できるように
するために存在します。値は、その build がどのリリースから来たかで、build したときに
git のタグから読みます。

| `validatorVersion` | その build は |
| --- | --- |
| `0.31.0` | タグの commit そのもので、未コミットの変更も無い —— リリースそのもの |
| `0.31.0+3.gabcdef1` | `v0.31.0` より 3 commit 先（`abcdef1`） |
| `0.31.0+dirty`、`0.31.0+3.gabcdef1.dirty` | 上と同じで、未コミットの変更がある |
| `unknown` | タグが見えない所で build した（浅い clone） |

リリースなのは素の `X.Y.Z` だけです。それ以外は SemVer の build metadata（`+…`）で
書きます。prerelease（`-…`）で書くと、そのリリース**より前**と読めてしまうためです。

0.31.0 より前の build の report は、何から build したかに関係なく `0.0.0` と書いています。
当時この値は `package.json#version` を映していて、この repo の package.json は動かなかった
（バージョンはタグにしか無かった）ためです。

同一 major version の中では:

- 既存フィールドの意味と型は変わりません。
- `rule` 識別子は安定です — key にすべきはここです。
- optional なフィールドが増えることはあります。consumer は知らないフィールドを
  拒否せず無視してください。

`stats` が best-effort かつ optional なのは設計です。統計を取れないほど壊れた
WARC があったとしても、**それを報告する report 自体を止めてはいけない**からです。

## `profile` — どの条件で判定したか

`profile` は名前とバージョンを持つオブジェクトです。バージョンを添えなければ
`version` の key は出ません（「バージョンを問わない」の意）。

```json
"profile": { "name": "browserhive", "version": "2.1.0" }
"profile": { "name": "spec" }
```

文字列ではなくオブジェクトにしているのは、**`name` だけで絞り込めるようにする**
ためです。`"browserhive@2.1.0"` のような 1 本の文字列だと、バージョンを添えた
瞬間に consumer 側の一致判定が外れます。

```sh
jq -r '.profile.name'                    # pin の有無に関わらず "browserhive"
jq -r '.profile.version // "unpinned"'   # バージョンだけが要るとき
```

`version` は **`--profile` で名乗られた値**で、archive と照合したものではありません
（[プロファイル](/wacz-validator/ja/profiles/)を参照）。

## `skipped` — 見なかったものを書く

`--profile` に producer のバージョンを添えると（`browserhive@1.10.0`）、その
バージョンでは正しく判定できない rule が走りません。**走らせなかった事実は `skipped` に書きます。**

```json
"skipped": [
  {
    "rule": "warc/recording-complete",
    "reason": "profile-version",
    "range": ">=1.11.0"
  }
]
```

走らせなかった訳（`reason`）は 3 つです。

| `reason` | 訳 |
|---|---|
| `profile-version` | `--profile` に添えた producer のバージョンが、rule の範囲の外（`range` も付く） |
| `not-declared` | rule は BrowserHive を名乗る WACZ（`datapackage.json` に `browserhive:capture` が在る）にだけ当てるが、この WACZ は名乗らない |
| `multi-wacz-package` | この WACZ は包んだ束（下の [`members`](#members--包んだ束の中の-wacz)）で、rule は葉の WACZ の物 |

`stats` と同じく**該当が無ければ key ごと出ません**。だからバージョンを添えず、BrowserHive を名乗る WACZ
（か `spec`・`lenient`）を見る実行の JSON に `skipped` の key はありません。

省略ではなく明示にしているのは、`issues` が空であることの意味が 2 通りあるから
です —— 「見て、問題が無かった」と「そもそも見ていない」。consumer が前者だと
思い込むと、報告が嘘に近づきます。

## `members` — 包んだ束の中の WACZ

`datapackage.json` の `profile` が `multi-wacz-package` の WACZ（元の WACZ を無圧縮の entry として包んだ束。
wabac.js と Browsertrix の Collection の download の形）では、外には束の規則（`multi-wacz/*`: 中の entry が在って
無圧縮か・外の `hash` と `bytes` が中と合うか・中が WACZ で入れ子が 1 段か）だけを当て、葉の規則は `skipped` に
`multi-wacz-package` で残します。中の WACZ は 1 本ずつ同じ規則と profile で見て、`members` に載せます。

```json
"members": [
  { "name": "a.wacz", "path": "a.wacz", "report": { "source": { "kind": "file", "path": "/…/bundle.wacz#!/a.wacz" }, "summary": { "…": "…" }, "…": "…" } }
]
```

- `report` は葉の WACZ と同じ形です。`source` は外の source に `#!/<path>` を足した物で、中の issue の
  `location.entry` は中の WACZ の中の path です。
- 外の `summary` の数は、中の数を足した物です（CLI の終了コードは中の誤りも拾います）。外の `issues`・`rules`
  には中の物は入らないので、束では `issues` が空でも `summary.failed` が 0 でないことがあります。中の指摘は
  `members[].report.issues` にあります。
- 開けたが見る途中で読めなかった 1 本（中の local header が壊れている など）は、`report` の代わりに `error`（訳の 1 行）を
  持ち、`summary.failed` に 1 と数えます。ほかの中は続けて見ます。
- 開けなかった・圧縮していた entry は `members` に載らず、外の `multi-wacz/*` が言います。
- 葉の WACZ の JSON には `members` の key は出ません。束の規則は、葉の WACZ では `excluded` です。

## `rules` — rule ごとに 1 行

`issues` が言うのは、何が悪かったかだけです。`rules` は、何を見たかを言います。実行に渡した
rule の全部を、登録の順に 1 本 1 行で載せます。走らせなかった rule も載ります。

```ts file="packages/core/src/validate/domain.ts#report-rules"
```

- `outcome` は、その rule が出した issue のうち一番重いもので決まります。severity は profile が
  組み替えた後の値です。`lenient` が warning を `info` に下げる rule は、`lenient` では `noted`、
  `spec` では `warned` です。
- `excluded` は、profile の定義で外れる rule（`applicability.excludeProfiles`。`spec` での
  BrowserHive の rule）と、この WACZ の形には無い rule（葉の WACZ での `multi-wacz/*`）です。`skipped` は
  [`skipped`](#skipped--見なかったものを書く) と同じ rule で、`reason`（`profile-version` なら `range` も）を
  持ちます。どちらも数は全部 0 です。
- 数を足すと `summary.failed`・`summary.warnings`・`summary.info` に合います（包んだ束では、`members` の分も足した値です）。
- wacz-validator が出す JSON では、`description`（頼まれた言語での rule の説明）が付き、`docs` は
  issue と同じく 1 本の URL に畳まれます。表示する側は、自分の辞書を持たずに一覧を出せます。

```json
"rules": [
  {
    "rule": "cdxj/warc-offsets",
    "outcome": "failed",
    "counts": { "error": 3, "warning": 0, "info": 0 },
    "conformance": "MUST",
    "descriptionKey": "cdxj/warc-offsets.desc",
    "description": "…",
    "docs": [{ "label": "WACZ 1.1.1 §…", "url": "https://…" }]
  },
  {
    "rule": "browserhive/tls-chain",
    "outcome": "excluded",
    "counts": { "error": 0, "warning": 0, "info": 0 },
    "…": "…"
  }
]
```

```sh
# 見て、落ちた rule（1 行に 1 本）
wacz-validator-validate a.wacz | jq -r '.rules[] | select(.outcome == "failed") | .rule'
# この実行が見なかった rule
wacz-validator-validate a.wacz | jq -r '.rules[] | select(.outcome == "excluded" or .outcome == "skipped") | .rule'
```

## `warcinfo` — WARC の本が自分について書いていること

WARC の本は、ふつう `warcinfo` の記録で始まります。誰が、どのソフトで、どの仕様に従って書いた本かを
書く記録です。報告は、見つけた `warcinfo` の記録を全部載せ、本文を `application/warc-fields` の行として
読んだ欄を添えます。

```ts file="packages/core/src/validate/domain.ts#report-warcinfo"
```

- 欄は、書かれた綴りと順のまま並べ、同じ名前の繰り返しも残します。次の行へ折り返した値はつなぎます。
- `vocabulary` は、その名前がどの語彙のものかを言います。`dcterms` は DCMI Metadata Terms の語
  （WARC 1.1 は `warcinfo` と `metadata` の本文に、そのどれを使ってもよいとしています）、`warc` は
  WARC 1.1 が `warcinfo` のために名前を決めた 7 つの欄、`null` はどちらでもない名前です。WARC 1.1 の
  決まりどおり、名前の大文字小文字は区別しません。`ref` は語の URI か、WARC 1.1 の節です。
- 検証器が出す JSON では、語彙のある欄に `label`（頼まれた言語での語彙の名前）も付きます。表示する側は、
  自分の言葉を持たずにそのまま出せます。
- 構造が壊れた記録は載せません。その壊れは `warc/record-structure` が言います。本文が
  `application/warc-fields` でない記録と、64 KiB を超える記録は、`fields` なしで載ります。

```json
"warcinfo": [
  {
    "entry": "archive/data-000.browserhive.warc.gz",
    "index": 1,
    "offset": 0,
    "filename": "data-000.browserhive.warc.gz",
    "contentType": "application/warc-fields",
    "fields": [
      { "name": "software", "value": "browserhive/31.0.0", "vocabulary": "warc", "ref": "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warcinfo", "label": "WARC 1.1 の warcinfo の欄" },
      { "name": "format", "value": "WARC File Format 1.1", "vocabulary": "dcterms", "ref": "http://purl.org/dc/terms/format", "label": "Dublin Core の語" },
      { "name": "conformsTo", "value": "https://uraitakahito.github.io/browserhive-warc-spec/1.4.0/", "vocabulary": "dcterms", "ref": "http://purl.org/dc/terms/conformsTo", "label": "Dublin Core の語" },
      { "name": "robots-policy", "value": "ignore", "vocabulary": null }
    ]
  }
]
```

`stats` と同じく、`warcinfo` の記録が 1 件も無ければ key ごと出ません。

## exit code


exit code は `@wacz-validator/protocol` の `exitCodeFor` が report から導出します。
CLI と TUI が共有しているので両者がずれることはありません。よくある用途なら
自分のスクリプトで `summary.failed` を見ても等価です。failure の種類を区別したい
ときに共有ヘルパを使ってください。
