---
title: プロファイル
description: --profile が変えるものと、決して変えないもの。
---

`--profile <name>` は、producer 固有 / 様式的な指摘をどれだけ厳しく扱うかを
選びます。既定は `spec` です。

profile がすることは 2 つです。**severity を組み替える**ことと、**どの rule を走らせるかを
決める**ことです。rule は、走らない profile を名指せます。BrowserHive の慣習の rule
（`browserhive/*` と、BrowserHive が足す metadata の記録を読む `warc/recording-complete`）は `browserhive` でだけ走り、Data Package の 2 つの rule
（`MUST` の `datapackage/frictionless-structure` と、`SHOULD` の `datapackage/frictionless-schema`）は
`lenient` では走りません。ほかの rule はどの profile でも走るので、それ以外の `MUST` 違反は
どの profile でも報告されます(`lenient` では `info` として出るだけです)。

## 3 つの profile

### `spec`(既定)

仕様が求めること + wabac.js loader 互換。見る仕様は
[WACZ 1.1.1](https://uraitakahito.github.io/specs/wacz/1.1.1/)、`datapackage.json` が従う
[Data Package](https://uraitakahito.github.io/datapackage/ja/)、WARC の中の記録についての
[WARC 1.1](https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/)、
署名についての [wacz-auth 0.1.0](https://uraitakahito.github.io/specs/wacz-auth/0.1.0/) です。
この profile で exit 0 になる archive は、
[ReplayWeb.page](https://replayweb.page/) で正しく replay できることが
期待されます(wabac.js 自体のバグを除く)。

「この archive は正しいか?」を問うときはこれを使います。

### `browserhive`

`spec` の上に BrowserHive の
より厳しい producer 慣習を重ねます。たとえば
`indexes/index.cdxj` は plain で置く、という慣習があるため、`.idx` とペアでも
`.cdxj.gz` は許しません。

BrowserHive 生成の archive だと分かっていて、その house rule も守らせたいときに
使います。BrowserHive を名乗らない WACZ（`datapackage.json` に `browserhive:capture` が無い）に当てると、
名乗りで当て分ける `browserhive/*` の rule は走らず、JSON の `skipped` に `not-declared` で残ります
（passed には数えません）。WARC の名乗りや file の有無で当て分ける rule と、`spec` の rule の severity を
組み替える物は、名乗らない WACZ にも当たります。

#### producer のバージョンを添える

BrowserHive WACZ は BrowserHive のバージョンによって変わります。`@` で添えると、その
バージョンで正しいと分かっている rule だけが走ります。

```sh
wacz-validator-validate --profile browserhive@2.1.0 archive.wacz
```

バージョンを添えなければ、バージョンに条件を持つ rule も**すべて走ります**
（従来どおり）。

添えたバージョンが合わずに走らせなかった rule は、JSON の `skipped` に残ります ——
**黙って消しません**。読者が「問題なし」と「見ていない」を区別できないと、報告が嘘に
近づくからです。

```json
"skipped": [
  {
    "rule": "warc/recording-complete",
    "reason": "profile-version",
    "range": ">=1.11.0"
  }
]
```

:::caution[バージョンは archive と照合されません]
`--profile browserhive@1.0.0` と打っても、その archive が本当に 1.0.0 製かは
検査しません。`datapackage.json` の `software` には producer 名とバージョンが
書かれていますが、wacz-validator はまだ読んでいません。**バージョンは操作者の申告です。**
:::

#### archive が名乗るバージョン

`browserhive/*` の rule には、BrowserHive WACZ Profile の後のバージョンで入った決まりを見るものがあります。
その決まりを当てるかどうかは archive 自身が決めます —— `browserhive:capture.conformsTo` が名乗る
WACZ Profile のバージョンで決まり、`--profile` では決まりません（`@<x.y.z>` を添えても添えなくても同じです）。
それより前のバージョンを名乗る archive と、バージョンを名乗らない archive には、その rule は何も当てません。
rule は走り、当てるものが無く、passed に数えられます。

こうした rule は `skipped` に**載りません**。報告は、rule がその archive に何も当てなかったことを言いません ——
`skipped` が記録するのは、`--profile` に添えたバージョンが落とした rule だけです。rule がどのバージョンから当たるかは、
rule のソース（`packages/core/src/validate/rules/` の下）に書いてあります。後のバージョンが決まりを足したのでなく
変えたところでは、archive が名乗るバージョンの決まりで照らす rule もあります。

### `lenient`

producer 固有 / 様式的な指摘をすべて `info` に降格させ、replay を壊す
hard error だけを残します。Data Package の 2 つの rule は、この profile では走りません。

legacy な archive をトリアージするとき、つまり「正しいか?」ではなく
「救えるか?」を問うときに使います。

## どの rule が実際に変わるのか

[Rules](/wacz-validator/ja/rules/) の表の severity の欄には、各 rule の既定値の下に、どの profile が何に組み替えるかが正確に出ています。
既定値の下に何も無い rule は、3 つの profile すべてで同じ挙動です。

この行は各 rule の `applicability` 宣言から生成しているので、**要約ではなく一次情報**です。

## WARC 1.1 の rule の等級

WARC 1.1 が記録に求めることを見る `warc/*` の rule は、どの profile でも走ります。
profile が変えるのは指摘の等級だけで、等級は指摘の種類で決まります。

| 指摘 | `spec` | `browserhive` | `lenient` |
| --- | --- | --- | --- |
| 記録の形が崩れている（バージョンの行が無い・CRLF でなく LF・block と合わない `Content-Length`・記録を閉じる CRLF CRLF が無い） | `error` | `error` | `error` |
| バージョンの行が `WARC/1.1` でない | `warning` | `error` | `info` |
| WARC 1.1 が要る欄が無い・禁じる欄が在る・値の形が違う（*shall*・*shall not*） | `warning` | `error` | `info` |
| 勧めに従っていない（*should* と、注釈つきの本文の community recommendation） | `info` | `warning` | `info` |
| 規格が決めていないもの（知らない record type・知らない切り詰めの理由・知らない `revisit` の profile） | `info` | `info` | `info` |
| `WARC-Block-Digest`・`WARC-Payload-Digest` がバイト列と合わない（`warc/block-digest`・`warc/payload-digest`） | `warning` | `warning` | `warning` |

次の 3 つは、この表に従いません。

| 指摘 | `spec` | `browserhive` | `lenient` | 訳 |
| --- | --- | --- | --- | --- |
| HTTP の要求・応答に `WARC-IP-Address` が無い（`warc/mandatory-fields.ip-address-missing`・*should*） | `info` | `info` | `info` | 確かめた書き手はどれも要求に書かず（BrowserHive・Webrecorder・Scoop）、replay も読まない欄なので、`warning` にすると BrowserHive のどの WACZ にも付きます |
| `WARC-Target-URI`・`WARC-Refers-To-Target-URI`・`WARC-Profile` の字が RFC 3986 の外（`warc/field-values.uri-not-rfc3986`・*shall*） | `warning` | `info` | `info` | ブラウザは URL を WHATWG URL の決まりで書き、`\|`・`{`・`}`・`^`・`[` などをそのまま残します。BrowserHive はブラウザの URL を `WARC-Target-URI` にそのまま書き、`%XX` に直しません。replay は、ブラウザが求める URL で記録を引くので、直すと違う取り込みが出ることがあるためです（[BrowserHive WARC Profile 1.10.0 の Characters of the target URI](https://uraitakahito.github.io/browserhive-warc-spec/1.10.0/ja/#target-uri-characters)） |
| digest の label が互換の綴り・digest の値が勧められない Base16・Base32 の書き方（`warc/field-values.digest-compat-label`・`digest-encoding`・注釈の勧め） | `info` | `info` | `info` | BrowserHive の digest の書き方は `browserhive/digest-form` が言います（WARC Profile 1.9.0 から `error`）。ここで `warning` にすると同じことを 2 度言い、その決まりより前に書いた本にも付きます |

形の崩れがどこでも `error` なのは、読む側が記録の境目を見失い、索引と replay も一緒に失うからです。
*shall* に反する欄があっても wabac.js の replay はほとんど壊れないので、`spec` は `warning` にします。
BrowserHive は BrowserHive WARC を WARC 1.1 のファイルだと名乗るので、`browserhive` は同じ指摘を `error` にします。

## exit code

profile が exit code に影響するのは severity 経由だけです。何を failure と
数えるかは変わりませんが、`info` に降格した rule は failure に寄与しなくなります。
report から exit code への変換は `@wacz-validator/protocol` の `exitCodeFor` にあり、
CLI と TUI が共有しているので両者がずれることはありません。
