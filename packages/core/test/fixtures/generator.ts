/**
 * WACZ fixture generator。
 *
 * メモリ上で最小だが spec 準拠の WACZ を組み立てる (それ自身は I/O
 * を持たない — 呼び出し側が出力先を選ぶ)。mutation hook を露出して
 * いるので、組み立てロジックを書き直さずに、test が corrupted な
 * バリアントを生成できる。
 *
 * "good.wacz" をチェックイン fixture にしないのはなぜか: 入力は
 * シンプル、producer (browserhive) は進化中で、"good" の baseline は
 * ここで encode する spec を追いかけたい。バイナリ blob をチェック
 * インすると assertion が opaque になる ("ファイルが変わったので
 * test が壊れた")。generator なら diff が review 可能。
 *
 * 既定のレイアウトは、この generator が決めた最小の形:
 *
 *   archive/data.warc.gz       STORE
 *   pages/pages.jsonl          DEFLATE
 *   indexes/index.cdxj         DEFLATE
 *   fuzzy.json                 DEFLATE
 *   datapackage.json           DEFLATE
 *
 * いまの BrowserHive の packager (`src/storage/wacz/packager.ts`) が書く形とは違う。
 * BrowserHive は `archive/data-000.browserhive.warc.gz` を書き、`fuzzy.json` を持たない。
 * `archive/` の名前は `warcName` で BrowserHive の形に寄せられる。
 */
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Writable } from "node:stream";
import { gzipSync } from "node:zlib";
// archiver 8 は ESM-only で、format ごとのクラスを export する
// (v7 の factory `archiver("zip", ...)` はもう存在しない)。
// @types/archiver は依然 v7 の surface を tracking しているので
// type shim を src/types/archiver.d.ts に置いている。
import { ZipArchive } from "archiver";

// ---------------------------------------------------------------------------
// 設定 knob — corrupted バリアントが上書きしたいと思う各 field を露出
// する。デフォルトは完全に valid な最小 WACZ を生成する。
// ---------------------------------------------------------------------------

export interface FixtureOptions {
  taskId?: string;
  pageUrl?: string;
  pageTitle?: string;
  capturedAt?: string;
  software?: string;
  waczVersion?: string;
  /**
   * `profile` field of datapackage.json. Set to `null` to OMIT the field
   * entirely (covers rule #1 "missing profile" case); set to a string to
   * override the value (covers "wrong profile" case).
   */
  profile?: string | null;
  /**
   * `$schema` field of datapackage.json — Data Package **v2** の名乗り
   * (v2 は v1 の `profile` を廃止しこれに置き換えた)。`undefined` なら
   * field ごと書かない。
   *
   * `profile` と非対称なのは意図的。`profile` は既定で書かれるので「既定 /
   * 上書き / 省略」の 3 値が要るが、`schema` は既定で書かれないため値を渡す
   * かどうかの 2 値で足りる。
   *
   * 値の妥当性 (v2 が要求する「解決可能な URL であること」など) はここでは
   * 検証しない — 生成側は「何を名乗らせるか」だけを決め、判断は rule 側の
   * 責務。現状 wacz-validator に `$schema` を読む rule は無い。
   */
  schema?: string;
  /**
   * Override the body of `datapackage.json#resources[]`. When `undefined`,
   * the generator computes hashes from the actual content (the "good"
   * baseline). Pass `(default) => default.map(...)` to mutate specific
   * resources — e.g. corrupt a hash to exercise rule #5.
   */
  mutateResources?: (defaults: DatapackageResource[]) => DatapackageResource[];
  /**
   * `pages/pages.jsonl` の page 行 (header の次の行) を差し替える。既定の行
   * `{ id, url, ts, title }` を受け取り、返したものを書く —— `text` を足した形も、
   * `title` を落として `textWithheld` を置いた形も作れるように。header の行と
   * `datapackage.json` の `title` は `pageTitle` のまま。
   */
  mutatePageEntry?: (defaults: Record<string, unknown>) => Record<string, unknown>;
  /**
   * `pages/pages.jsonl` のページの行（header の次から）をこの並びで書く。既定の 1 行の代わり —— 写しの
   * 時点ごとの行（`stage`）のように、行が 2 つ以上ある形を作る。`mutatePageEntry` とは併せられない。
   */
  pageEntries?: Record<string, unknown>[];
  /** Replace the CDXJ filename field on every entry (rule #3). */
  cdxjFilenameOverride?: string;
  /**
   * Replace the entire body of `indexes/index.cdxj` with this raw string,
   * bypassing the well-formed CDXJ builder. Used to exercise
   * `cdxj/index-valid-data` (§5.2.2 "Index files MUST contain CDXJ data"):
   * e.g. `"not cdxj at all\n"` makes the index unparseable. The resource
   * hash is still computed from the actual bytes, so `resource-hashes`
   * stays green and only the parse-validity rule fires.
   */
  cdxjOverride?: string;
  /**
   * When true, gzip the cdxj body and rename to `index.cdxj.gz` (rule #4).
   * The generator switches the ZIP entry name accordingly.
   */
  cdxjGzipped?: boolean;
  /**
   * When true, name the index `indexes/index.cdxj.gz` but store the body as
   * raw (un-gzipped) bytes — i.e. it claims to be gzip but is not. Used to
   * exercise the `gzip-error` branch of `cdxj/index-valid-data` (a `.gz`
   * index that cannot be decompressed). Takes precedence over `cdxjGzipped`.
   */
  cdxjGzipBroken?: boolean;
  /**
   * When true, omit `datapackage.json` entirely. Lets rule #1 / #5 see the
   * "absent" branch.
   */
  omitDatapackage?: boolean;
  /**
   * §5.2 の MUST ファイルを欠落させる(`wacz/required-files` 用)。entry を
   * ZIP から落とすだけでなく、対応する `datapackage.json#resources[]` の宣言も
   * 落とす — 「不在かつ未宣言」を再現し、required-files を単独で踏ませる
   * (resource-hashes の "missing" と二重にならない)。
   */
  omitPages?: boolean;
  omitArchive?: boolean;
  omitIndexes?: boolean;
  /**
   * `WARC-Type: response` のレコード (HTTP の状態行・見出し・本文つき) を warcinfo の
   * 後ろに足す。CDXJ にも offset / length つきの行が並ぶので、索引から 1 メンバを
   * 切り出す読み (`WaczReader.member`) や、レコードの中身を返すエンドポイントの試験に使う。
   * 既定の標本には無い —— 応答レコードを持つ標本が無かったので足した。
   */
  warcResponses?: WarcResponseSpec[];
  /**
   * `WARC-Type: request` のレコード (HTTP の要求行と見出し、本文なし) を応答の後ろに足す。
   * 索引には並べない (BrowserHive の索引も応答だけ)。送った要求の記録を見る rule
   * (`browserhive/deny-enforced`) の試験に使う。
   */
  warcRequests?: WarcRequestSpec[];
  /**
   * `WARC-Type: resource` の記録（block が内容そのもの）を要求の後ろに足す。BrowserHive の DOM の写しの形。
   * 既定では索引にも行が並ぶ（鍵も JSON の `url` も `WARC-Target-URI` のまま、`status` は書かない）。
   * `omitIndex` の記録は並べない。
   */
  warcResources?: WarcResourceSpec[];
  /**
   * `archive/` の主の本の名。既定は `data.warc.gz` (1.13.0 までの BrowserHive と他の producer の形)。
   * BrowserHive 21.0.0〜30 の形 (WACZ Profile 1.14.0〜1.24.0) を作るなら `data-000.warc.gz`、BrowserHive 31.0.0 の形
   * (WACZ Profile 1.25.0) なら `data-000.browserhive.warc.gz`。CDXJ の `filename` と resources にも効く
   * (`cdxjFilenameOverride` が優先)。
   */
  warcName?: string;
  /** 主の本の warcinfo に `WARC-Filename` を書く。省けば書かない (既定の標本は 1.13.0 までの形)。 */
  warcinfoFilename?: string;
  /**
   * 主の本の warcinfo の本文に、`software` の後ろへ足す行 (`conformsTo: …` など)。そのまま書くので、
   * 同じ鍵を 2 度書くこともできる。省けば `software` だけ (既定の標本は 1.15.0 までの形)。
   */
  warcinfoLines?: string[];
  /**
   * `archive/` に足す本。書いた順に ZIP へ入る (読む側は名前順に並べ直す)。応答の行は CDXJ にも
   * `name` (か `cdxjFilename`) で並ぶ。resources にも載る。
   */
  extraWarcs?: ExtraWarcSpec[];
  /**
   * 主の本の全記録のバージョンの行。既定は `WARC/1.1`。`WARC/1.0` や `ARC/1.1` にして
   * `warc/record-structure` のバージョンの見方を試す。
   */
  warcVersion?: string;
  /** 主の本の全記録の見出しと終端の改行を LF だけにする（`warc/record-structure` の反証用）。 */
  warcHeaderLineEnding?: "lf";
  /**
   * 主の本の記録を 1 つ選んで見出しを書き換える。`index` は積んだ順（warcinfo が 0、応答・要求・
   * resource・metadata・revisit・分割の列・生の member と続く）。欄を消す・書いてはいけない欄を足す・値を壊す・
   * Content-Length をずらす・折り返す、を `warc/*` の rule の反証に使う。
   */
  warcRecordPatches?: WarcRecordPatch[];
  /** 主の本に足す `WARC-Type: revisit` の記録。metadata の後ろに並ぶ。索引には載せない。 */
  warcRevisits?: WarcRevisitSpec[];
  /** 主の本に足す分割の列（先頭の記録 ＋ continuation）。revisit の後ろに並ぶ。索引には載せない。 */
  warcSegmented?: WarcSegmentedSpec[];
  /**
   * 主の本の末尾に足す生の member。渡したバイト列をそのまま 1 つの gzip member にする。
   * 記録の形をしていないバイト列（バージョンの行が無い・空行が無い）を作るのに使う。索引には載せない。
   */
  warcRawMembers?: Buffer[];
  /**
   * When true, store the WARC entry as DEFLATE rather than STORE
   * (browserhive's invariant from packager.ts). Triggers rule #6.
   */
  warcDeflate?: boolean;
  /**
   * When set, flip a single byte at this offset of the WARC.gz bytes
   * before placing them in the zip. Used to break the gzip member
   * decoding (rule #7).
   */
  warcCorruptAt?: number;
  /**
   * Append this many `WARC-Type: metadata` records (browserhive's
   * incomplete/failed-request convention, `application/warc-fields` body)
   * to the WARC as extra gzip members. Exercises `warc/recording-complete`.
   */
  warcIncompleteRecords?: number;
  /**
   * `warcIncompleteRecords` のリッチ版。各要素が 1 件の metadata レコードを
   * 表し、案3 で追加された `resourceType` / `blockedReason` field を任意で
   * 載せる。`warc/recording-complete` の byResourceType / byBlockedReason
   * 集計を動かす。`warcIncompleteRecords` と併用すると両方が連結される。
   */
  warcIncompleteSpec?: { resourceType?: string; blockedReason?: string }[];
  /**
   * 中身を指定した `WARC-Type: metadata` レコード。`fields` がそのまま
   * `application/warc-fields` の本文になる。browserhive が本文を省いた理由を書く
   * `truncated: <reason>` や、記録しなかった要求の `action: <action>` を再現して、
   * `warc/recording-complete` の分類を動かす。未完了の metadata の後ろに連結する。
   * `uri` を省くと `WARC-Target-URI` の無いレコードになる（形の rule の反証用）。
   */
  warcMetadata?: WarcMetadataSpec[];
  /**
   * When set, override the CDXJ `offset` field on every entry with this
   * value (string form, matching the producer convention). Used to
   * exercise rule #8.
   */
  cdxjOffsetOverride?: string;
  /**
   * When true, replace the CDXJ `length` field with a sentinel value
   * that won't match the actual WARC member length. Used to exercise
   * the length-mismatch branch of rule #8.
   */
  cdxjLengthMismatch?: boolean;
  /**
   * Override datapackage.mainPageURL. When this differs from `pageUrl`
   * (the URL recorded in pages.jsonl / CDXJ), rule #9 fires.
   */
  mainPageUrlOverride?: string;
  /**
   * true なら、主の本の最初の応答（`warcResponses[0]`）の `WARC-Payload-Digest` を、実体と合わない値に
   * する。`warc/payload-digest` を鳴らす。応答が無ければ throw する（warcinfo には payload の定義が
   * 無く、digest を書く記録ではないので、以前のように warcinfo には書かない）。
   */
  payloadDigestBad?: boolean;
  /**
   * Producer flavour. Controls indexing layout:
   *
   *   - `"browserhive"` (default): emit a single plain
   *     `indexes/index.cdxj`. Matches BrowserHive's producer
   *     conventions and the `browserhive` rule profile's
   *     expectations.
   *   - `"webrecorder"`: emit `indexes/index.cdx.gz` (gzipped CDXJ
   *     content) paired with `indexes/index.idx` carrying the
   *     `!meta { format: "cdxj-gzip-1.0", filename: "index.cdx.gz" }`
   *     header. Matches Webrecorder's example archives and the
   *     pywb / wacz-creator convention.
   *
   * Independent of `cdxjGzipped` — the older option only rewrote the
   * BrowserHive layout's filename. `producer: "webrecorder"` emits
   * the full pair.
   */
  producer?: "browserhive" | "webrecorder";
  /**
   * `browserhive:capture.tls` をそのまま書き込む。undefined なら member ごと
   * 書かない —— tls はプロファイルの任意 member なので、不在も正しい形。
   *
   * 中身を検査しないのはここの責務ではないため。壊れた chainRef も、証明書に
   * ならない base64 も、そのまま通す —— それを問題と呼ぶかは rule が決める。
   */
  /**
   * `accessibility/axtree.jsonl` の中身。
   *
   * オブジェクトを渡せば 1 行の JSONL として書き、文字列を渡せばそのまま書く
   * (JSON として読めない行を作るため)。`undefined` ならエントリごと作らない ——
   * 撮っていない capture も正しい形なので。
   */
  axtree?: Record<string, unknown> | string;
  /**
   * `browserhive:capture.storage` (目録) をそのまま書き込む。undefined なら
   * member ごと書かない —— **目録は profile 1.1.0 の必須**なので、その不在自体が
   * 検査の対象になる。tls と非対称なのはそのため。
   */
  storage?: Record<string, unknown>;
  /**
   * `browserhive:capture.settings` をそのまま書き込む。undefined なら member ごと
   * 書かない —— **settings は profile 1.2.0 の必須**なので、その不在自体が
   * 検査の対象になる。storage と同じく tls とは非対称。
   *
   * 中身は検査しない。member を落とした形も、型を違えた形も、そのまま通す ——
   * それを問題と呼ぶかは rule が決める。
   */
  settings?: Record<string, unknown>;
  /**
   * `browserhive:capture.completeness` にそのまま入れる。省けば書かない。中身は検査しない
   * —— 方針で省いた URL を `truncatedUrls` に載せた形も、そのまま通す。
   */
  completeness?: Record<string, unknown>;
  /** `browserhive:capture.serviceWorkerScripts` をそのまま書く（WACZ Profile 1.39.0）。undefined なら書かない。 */
  serviceWorkerScripts?: unknown;
  /**
   * `browserhive:capture.document` をそのまま書き込む。undefined なら member ごと書かない ——
   * profile 1.10.0 で必須になったが、それより前の archive には無いので、不在も作れる必要がある。
   *
   * 中身は検査しない。方針と食い違う `withheld` も、`url` を欠いた形も、そのまま通す ——
   * それを問題と呼ぶかは rule が決める。
   */
  document?: Record<string, unknown>;
  /**
   * `browserhive:capture.conformsTo` をそのまま書き込む。undefined なら member ごと書かない。
   * archive が名乗る profile のバージョンで決まりが変わる rule (1.11.0 の `deny`) の試験に使う。
   */
  conformsTo?: string;
  /**
   * `browserhive:capture.snapshots` をそのまま書き込む。undefined なら member ごと書かない ——
   * profile 1.17.0 で必須になったが、それより前の archive には無い。
   *
   * 中身は検査しない。配列でない値も、記録を名指さない項目も、そのまま通す —— それを問題と呼ぶかは
   * rule が決める。
   */
  snapshots?: unknown;
  /**
   * `browserhive:capture.screenshots` をそのまま書き込む。undefined なら member ごと書かない ——
   * profile 1.24.0 で必須になったが、それより前の archive には無い。
   *
   * 中身は検査しない。`snapshots` と同じ。スクリーンショットのレコードは `warcResources`（`contentType` を
   * `image/webp` に、`body` を画像のバイト列に）と `warcMetadata` で積む。
   */
  screenshots?: unknown;
  /**
   * `browserhive:capture.dismissal` をそのまま書き込む。undefined なら member ごと
   * 書かない —— **除去は任意**で、不在は「配信されたままのページを保存した」という
   * 意味になるので、tls と同じく不在も正しい形。
   *
   * 中身は検査しない。member を落とした形も、`unreadable` と結果を並べた形も
   * そのまま通す —— それを問題と呼ぶかは rule が決める。
   */
  dismissal?: Record<string, unknown>;
  /**
   * `browserhive:capture.settle` をそのまま書き込む。undefined なら member ごと
   * 書かない —— **settle は profile 1.7.0 の必須**なので、その不在自体が検査の対象になる。
   *
   * 中身は検査しない。時刻を省いた形も、null の隣に quiet を書いた形も、そのまま通す ——
   * それを問題と呼ぶかは rule が決める。
   */
  settle?: Record<string, unknown>;
  /**
   * `behaviors/custom.jsonl` の中身。オブジェクトの配列なら 1 行ずつ JSONL に、
   * 文字列ならそのまま書く (JSON として読めない行を作るため)。undefined なら
   * エントリごと作らない —— **不在は「持ち込みを置かなかった」で、正しい形**。
   */
  behaviorsCustom?: Record<string, unknown>[] | string;
  /**
   * `preload/scripts.jsonl` の中身。`behaviorsCustom` と同じ受け方で、resources にも載る。undefined なら
   * エントリごと作らない —— 不在と空の `settings.preload` は、合わせて「1 本も持ち込まれなかった」。
   */
  preloadScripts?: Record<string, unknown>[] | string;
  /**
   * `logs/capture.jsonl` の中身。オブジェクトの配列なら 1 行ずつ JSONL に、文字列ならそのまま書く
   * (JSON として読めない行や、空のファイルを作るため)。resources にも載る。undefined ならエントリごと
   * 作らない —— WACZ Profile 1.19.0 で必須になったが、それより前の archive には無い。
   */
  logs?: Record<string, unknown>[] | string;
  /**
   * `trace/events.jsonl` の中身。オブジェクトの配列なら 1 行ずつ JSONL に、文字列ならそのまま書く
   * (JSON として読めない行や、空のファイルを作るため)。resources にも載る。undefined ならエントリごと
   * 作らない —— WACZ Profile 1.23.0 で必須になったが、それより前の archive には無い。
   *
   * 要約 (`browserhive:capture.trace`) はここからは作らない。`traceSummary` で渡す —— 行の数と食い違う要約も、
   * 要約だけが在る形も作れるように。
   */
  trace?: Record<string, unknown>[] | string;
  /**
   * `browserhive:capture.trace` をそのまま書き込む。undefined なら member ごと書かない —— WACZ Profile 1.23.0 で
   * 必須になったが、それより前の archive には無い。
   *
   * 中身は検査しない。行の数と合わない `lines` も、オブジェクトでない値も、そのまま通す —— それを問題と
   * 呼ぶかは rule が決める。
   */
  traceSummary?: unknown;
  /**
   * `random/values.jsonl`（乱数の記録）の中身。オブジェクトの配列なら 1 行ずつ JSONL に、文字列ならそのまま書く
   * (JSON として読めない行や、空のファイルを作るため)。resources にも載る。undefined ならエントリごと作らない ——
   * WACZ Profile 1.26.0 で入り、`browserhive:capture.random.recorded` が true の package だけが持つ。
   *
   * 要約 (`browserhive:capture.random`) はここからは作らない。`randomSummary` で渡す。
   */
  randomValues?: Record<string, unknown>[] | string;
  /** `random/recorder.js`（乱数の値を記録したコード）の中身。resources にも載る。undefined ならエントリごと作らない。 */
  randomRecorder?: string;
  /**
   * `browserhive:capture.random` をそのまま書き込む。undefined なら member ごと書かない —— WACZ Profile 1.26.0 で
   * 必須になったが、それより前の archive には無い。中身は検査しない。
   */
  randomSummary?: unknown;
  /**
   * `browserhive:capture.robotsOverride` をそのまま書き込む。undefined なら member ごと書かない —— WACZ Profile
   * 1.29.0 で入った任意の member で、要求が申告を持っていた package だけが持つ。中身は検査しない。
   */
  robotsOverride?: unknown;
  /**
   * `storage/origins.jsonl` の中身。オブジェクトの配列なら 1 行ずつ JSONL に、
   * 文字列ならそのまま書く (JSON として読めない行を作るため)。
   */
  storageValues?: Record<string, unknown>[] | string;
  tls?: {
    hosts: Record<string, Record<string, unknown> | null>;
    chains: Record<string, readonly string[]>;
  };
  /**
   * G1 (warc/extension-gzip-match): GZIP 済みの WARC を `.warc.gz` ではなく
   * `archive/data.warc` という名前で格納し、拡張子と中身の gzip 状態を
   * 不一致にする。
   */
  warcExtensionMismatch?: boolean;
  /**
   * G2 (pages/page-schema): pages.jsonl に壊れた page 行を 1 つ足す。
   * "not-json" = JSON でない行、"missing-prop" = url/ts を欠く行。
   */
  pagesBadLine?: "not-json" | "missing-prop";
  /**
   * G3 (datapackage/digest): `datapackage-digest.json` を制御する。
   * 既定(undefined)は datapackage.json の正しい sha256 を同梱。
   * "absent" = 同梱しない、"bad-hash" = 誤った hash を入れる。
   */
  digest?: "absent" | "bad-hash";
  /**
   * `datapackage-digest.json` に `signedData` を同梱する (wacz-auth/signature)。
   *
   * 中身は素通しする —— 署名は呼ぶ側が作る。ここで鍵を持つと、fixture が
   * 「正しい署名」を 1 通りしか作れなくなり、壊した形を試験できない。
   */
  signedData?: Record<string, unknown>;
  /**
   * `datapackage.json` をこのバイト列のまま入れる (wacz-auth/signature)。
   *
   * 署名の fixture は、決まったバイト列の hash に wacz-signer が署名した物。
   * 生成の度に組む `datapackage.json` は、generator が変わればバイト列も変わり、
   * 正しい署名が黙って「別のアーカイブの署名」になる。digest の `hash` も
   * このバイト列から計る。resources は中身と合わないので、ほかの rule は落ちうる。
   */
  datapackageBytes?: Buffer;
  /**
   * G4 (wacz/reserved-dirs-clean): 予約ディレクトリ `archive/` に
   * 異物ファイル(`archive/notes.txt`)を追加する。
   */
  reservedDirExtraFile?: boolean;
  /**
   * G5 (datapackage/resources-complete): resources に未宣言の孤児ファイル
   * (`extra.bin`)を root に追加する。
   */
  orphanFile?: boolean;
}

interface DatapackageResource {
  name: string;
  path: string;
  hash: string;
  bytes: number;
}

/** `warcResponses` の 1 件。body は HTTP の entity body そのもの。 */
export interface WarcResponseSpec {
  uri: string;
  mime: string;
  body: Buffer | string;
  /** `WARC-Record-ID`。省けば `responseRecordId(idx)`。別の本と衝突させないときに渡す。 */
  recordId?: string;
  /** HTTP の状態コード。既定 200。 */
  status?: number;
  /** `WARC-Truncated` の値。省けば見出しを書かない。 */
  truncated?: string;
  /** `WARC-Date`。省けば `2026-05-13T00:00:00Z`。 */
  date?: string;
  /** HTTP の見出しに足す行（`content-length` の後ろ。`Content-Range`・`ETag` など）。名前の綴りはそのまま書く。 */
  httpHeaders?: readonly (readonly [string, string])[];
}

/**
 * 生成器が既定で振る `WARC-Record-ID`。主の本（`file` が 0）は `<urn:uuid:00000000-0000-0000-0000-<n>>` で、`extraWarcs` の
 * i 番目の本は 4 つ目の組を i + 1（16 進）にする。本ごとに同じ番号から振るので、組を分けないと本を跨いで ID が重なる
 * （WARC 1.1 §5.2 は ID を大域で一意とする。`warc/record-relations.duplicate-id`）。
 */
export const generatedRecordId = (n: number, file = 0): string =>
  `<urn:uuid:00000000-0000-0000-${file.toString(16).padStart(4, "0")}-${String(n).padStart(12, "0")}>`;

/** `warcResponses` の `idx` 番目の応答の `WARC-Record-ID`。metadata の `refersTo` に渡す。 */
export const responseRecordId = (idx: number, file = 0): string => generatedRecordId(idx + 200, file);

/** `warcRequests` の 1 件。本文は持たない。 */
export interface WarcRequestSpec {
  uri: string;
  /** HTTP のメソッド。既定 GET。 */
  method?: string;
  /** `WARC-Record-ID`。省けば idx から作る。 */
  recordId?: string;
  /** `WARC-Concurrent-To` に書く応答の `WARC-Record-ID`。省けば書かない。 */
  concurrentTo?: string;
  /** HTTP の見出しに足す行（`host` の後ろ）。名前の綴りはそのまま書く。 */
  httpHeaders?: readonly (readonly [string, string])[];
  /** `WARC-Date`。省けば `2026-05-13T00:00:00Z`。 */
  date?: string;
}

/** `warcResources` の 1 件。block は内容そのもの（HTTP の包みを持たない）。 */
export interface WarcResourceSpec {
  /** `WARC-Target-URI`。 */
  uri: string;
  body: Buffer | string;
  /** `Content-Type`。既定は `text/html; charset=utf-8`（BrowserHive の写しの型）。 */
  contentType?: string;
  /** `WARC-Record-ID`。省けば `resourceRecordId(idx)`。別の本と衝突させないときに渡す。 */
  recordId?: string;
  /** `WARC-Date`。省けば `2026-05-13T00:00:00Z`。 */
  date?: string;
  /** true なら索引に行を書かない（既定は書く）。 */
  omitIndex?: boolean;
}

/** `warcResources` の `idx` 番目の resource の `WARC-Record-ID`。metadata の `refersTo` に渡す。 */
export const resourceRecordId = (idx: number, file = 0): string => generatedRecordId(idx + 700, file);

/** 中身を指定した `WARC-Type: metadata` の記録 1 件（`warcMetadata`・`ExtraWarcSpec.metadata`）。 */
export interface WarcMetadataSpec {
  /** `WARC-Target-URI`。省けば書かない。 */
  uri?: string;
  /** `WARC-Refers-To`。省けば書かない。 */
  refersTo?: string;
  /** `WARC-Date`。省けば `2026-05-13T00:00:00Z`。 */
  date?: string;
  /** 本文の `key: value` の行。並べた順に書く。 */
  fields: Record<string, string>;
}

/** `extraWarcs` の 1 本。 */
export interface ExtraWarcSpec {
  /** `archive/` からの相対の名。例 `data-001.warc.gz`。 */
  name: string;
  /** warcinfo の `WARC-Filename`。省けば書かない。 */
  warcinfoFilename?: string;
  /** warcinfo の本文に `software` の後ろへ足す行。省けば `software` だけ。 */
  warcinfoLines?: string[];
  /** true なら warcinfo を書かず、応答から始める (先頭の記録を見る rule 用)。 */
  omitWarcinfo?: boolean;
  /** CDXJ の `filename` に書く名。省けば `name`。同梱しない本を指す行を作るのに使う。 */
  cdxjFilename?: string;
  /** DEFLATE で入れる (既定は STORE)。 */
  deflate?: boolean;
  /** 記録を gzip せずに並べる (既定は記録ごとに 1 つの gzip member)。名前は `name` のまま。 */
  uncompressed?: boolean;
  /** warcinfo の gzip の中の 1 バイトを反転する。 */
  corruptAt?: number;
  responses?: WarcResponseSpec[];
  requests?: WarcRequestSpec[];
  resources?: WarcResourceSpec[];
  metadata?: WarcMetadataSpec[];
  /**
   * 分割の列（`warcSegmented` と同じ）。WARC 1.1 §7 は列の先頭の記録を新しい本の頭（warcinfo の後）に置けと言うので、
   * 応答などと同じ本に入れたくない時に使う。
   */
  segmented?: WarcSegmentedSpec[];
  /** 本の末尾に足す生の member（`warcRawMembers` と同じ）。 */
  rawMembers?: Buffer[];
}

/**
 * 記録 1 つの見出しの書き換え。組み立てた記録のバイト列に後から当てるので、どの builder が作った
 * 記録にも同じ形で効く。
 */
export interface WarcRecordPatch {
  /** 積んだ順の位置（0 始まり）。 */
  index: number;
  /** 見出しを置き換える（同じ名があれば置き換え、無ければ末尾に足す）。`null` はその見出しを消す。 */
  set?: Record<string, string | null>;
  /** 同じ名の見出しがあっても、もう 1 行足す（繰り返しの反証用）。 */
  add?: Record<string, string>;
  /** `Content-Length` の値だけをこの数に書き換える（実体はそのまま）。 */
  contentLength?: number;
  /** この名の見出しの値を途中で折り返し、2 行目を空白で始める（§4 の LWS）。 */
  fold?: string;
  /** バージョンの行をこの文字列に置き換える。 */
  version?: string;
  /** 見出しと終端の改行を LF だけにする。 */
  lineEnding?: "lf";
  /** 記録の終端の CRLF CRLF を落とす。 */
  dropTerminator?: boolean;
  /** block の末尾にこのバイト列を足す（Content-Length は変えない）。 */
  appendToBlock?: string;
}

/** `warcRevisits` の 1 件。 */
export interface WarcRevisitSpec {
  uri: string;
  /** `WARC-Profile`。省けば identical-payload-digest の URI。`null` なら書かない。 */
  profile?: string | null;
  /** `WARC-Payload-Digest`。省けば書かない。 */
  payloadDigest?: string;
  refersTo?: string;
  refersToTargetUri?: string;
  refersToDate?: string;
  /** block（HTTP の状態行と見出しの文）。省けば block 無し（`Content-Length: 0`）。 */
  block?: string;
  /** `WARC-Truncated`。省けば書かない。 */
  truncated?: string;
  recordId?: string;
}

/** `warcSegmented` の 1 列。 */
export interface WarcSegmentedSpec {
  uri: string;
  /** 各 segment の block。`parts[0]` が先頭の記録、以降が continuation。 */
  parts: string[];
  /** 先頭の記録の type。既定 `resource`。 */
  originType?: "resource" | "response";
  /** `WARC-Record-ID` の連番の基点。省けば列ごとに 600 から。 */
  idBase?: number;
}

/** 分割の列の n 番目（0 始まり）の記録の `WARC-Record-ID`。 */
export const segmentRecordId = (idBase: number, n: number, file = 0): string => generatedRecordId(idBase + n, file);

/** 組み立てた WARC の各メンバ (gzip 1 つ = レコード 1 つ) の位置。 */
export interface WarcRecordInfo {
  /** `segment` は分割の列の記録（先頭も continuation も）、`raw` は `warcRawMembers` の member。どちらも索引に載せない。 */
  type: "warcinfo" | "response" | "request" | "resource" | "metadata" | "revisit" | "segment" | "raw";
  offset: number;
  length: number;
  uri?: string;
  mime?: string;
  status?: number;
  /** 索引に行を書かない resource（`WarcResourceSpec.omitIndex`）。 */
  omitIndex?: true;
}

// ---------------------------------------------------------------------------
// WARC コンテンツ — 単一の最小 `warcinfo` レコード。CDXJ が参照する
// には十分で、必要なら test 内で手計算できる程度には小さい。形状は
// browserhive の `buildWarcInfoRecord` の出力に揃えている。
// ---------------------------------------------------------------------------

/**
 * 単一の `warcinfo` レコードを組み立てる。block の digest は `WARC-Block-Digest` に書く。
 * warcinfo には payload の定義が無い（WARC 1.1 §6 が payload を定義するのは response・resource・
 * revisit・conversion だけ）ので、§5.9 に従い `WARC-Payload-Digest` は書かない。BrowserHive の
 * warcinfo と同じ形。
 */
const buildWarcInfoBytes = (software: string, filename?: string, lines: readonly string[] = [], file = 0): Buffer => {
  const body = [`software: ${software}`, ...lines].map((line) => `${line}\r\n`).join("");
  const bodyBuf = Buffer.from(body, "utf-8");
  const headers = [
    "WARC/1.1",
    "WARC-Type: warcinfo",
    `WARC-Record-ID: ${generatedRecordId(1, file)}`,
    "WARC-Date: 2026-05-13T00:00:00Z",
    ...(filename === undefined ? [] : [`WARC-Filename: ${filename}`]),
    `WARC-Block-Digest: ${sha256Hex(bodyBuf)}`,
    `Content-Length: ${String(bodyBuf.byteLength)}`,
    "Content-Type: application/warc-fields",
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), bodyBuf, Buffer.from("\r\n\r\n", "utf-8")]);
};

/**
 * browserhive が失敗/未完了の取得を記録するときの `WARC-Type: metadata`
 * レコード(`application/warc-fields` body)を 1 件組み立てる。
 * `warc/recording-complete` rule のテスト用。`opts` で案3 の
 * `resourceType` / `blockedReason` field を任意で載せる(byResourceType /
 * byBlockedReason 集計を動かす)。
 */
const buildIncompleteMetadataBytes = (
  idx: number,
  opts: { resourceType?: string; blockedReason?: string } = {},
  file = 0,
): Buffer => {
  const lines = ["incomplete: true", "reason: loadingFailed"];
  if (opts.resourceType !== undefined) lines.push(`resourceType: ${opts.resourceType}`);
  if (opts.blockedReason !== undefined) lines.push(`blockedReason: ${opts.blockedReason}`);
  const body = Buffer.from(`${lines.join("\r\n")}\r\n`, "utf-8");
  const headers = [
    "WARC/1.1",
    "WARC-Type: metadata",
    `WARC-Record-ID: ${generatedRecordId(idx + 100, file)}`,
    "WARC-Date: 2026-05-13T00:00:00Z",
    `WARC-Target-URI: https://tracker.test/req/${String(idx)}`,
    "Content-Type: application/warc-fields",
    `Content-Length: ${String(body.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), body, Buffer.from("\r\n\r\n", "utf-8")]);
};

/** 本文を `fields` の `key: value` の行で組んだ `WARC-Type: metadata` レコードを 1 件組み立てる。 */
const buildFieldsMetadataBytes = (idx: number, spec: WarcMetadataSpec, file = 0): Buffer => {
  const lines = Object.entries(spec.fields).map(([k, v]) => `${k}: ${v}`);
  const body = Buffer.from(`${lines.join("\r\n")}\r\n`, "utf-8");
  const headers = [
    "WARC/1.1",
    "WARC-Type: metadata",
    `WARC-Record-ID: ${generatedRecordId(idx, file)}`,
    `WARC-Date: ${spec.date ?? "2026-05-13T00:00:00Z"}`,
    ...(spec.uri === undefined ? [] : [`WARC-Target-URI: ${spec.uri}`]),
    ...(spec.refersTo === undefined ? [] : [`WARC-Refers-To: ${spec.refersTo}`]),
    "Content-Type: application/warc-fields",
    `Content-Length: ${String(body.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), body, Buffer.from("\r\n\r\n", "utf-8")]);
};

/** `payloadDigestBad` が最初の応答に書く、実体と合わない digest。 */
const BAD_PAYLOAD_DIGEST = `sha256:${"0".repeat(64)}`;

/**
 * `WARC-Type: response` レコードを 1 件組み立てる。形は BrowserHive の書く応答と
 * 同じ: WARC の見出し → 空行 → HTTP の状態行と見出し → 空行 → entity body → `\r\n\r\n`。
 * `WARC-Payload-Digest` は entity body の sha256 (rule `warc/payload-digest` が pass する)。
 */
const buildResponseBytes = (idx: number, spec: WarcResponseSpec, badDigest = false, file = 0): Buffer => {
  const body = typeof spec.body === "string" ? Buffer.from(spec.body, "utf-8") : spec.body;
  const status = spec.status ?? 200;
  const http = Buffer.concat([
    Buffer.from(
      [
        `HTTP/1.1 ${String(status)} ${status === 200 ? "OK" : "Status"}`,
        `content-type: ${spec.mime}`,
        `content-length: ${String(body.byteLength)}`,
        ...(spec.httpHeaders ?? []).map(([name, value]) => `${name}: ${value}`),
        "",
        "",
      ].join("\r\n"),
      "utf-8",
    ),
    body,
  ]);
  const headers = [
    "WARC/1.1",
    "WARC-Type: response",
    `WARC-Record-ID: ${spec.recordId ?? responseRecordId(idx, file)}`,
    `WARC-Date: ${spec.date ?? "2026-05-13T00:00:00Z"}`,
    `WARC-Target-URI: ${spec.uri}`,
    `WARC-Payload-Digest: ${badDigest ? BAD_PAYLOAD_DIGEST : sha256Hex(body)}`,
    `WARC-IP-Address: ${GENERATOR_IP_ADDRESS}`,
    ...(spec.truncated === undefined ? [] : [`WARC-Truncated: ${spec.truncated}`]),
    "Content-Type: application/http;msgtype=response",
    `Content-Length: ${String(http.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), http, Buffer.from("\r\n\r\n", "utf-8")]);
};

/**
 * `WARC-Type: request` レコードを 1 件組み立てる。WARC の見出し → 空行 → HTTP の要求行と
 * 見出し → 空行。本文は持たない。
 */
const buildRequestBytes = (idx: number, spec: WarcRequestSpec, file = 0): Buffer => {
  const url = new URL(spec.uri);
  const http = Buffer.from(
    [
      `${spec.method ?? "GET"} ${url.pathname}${url.search} HTTP/1.1`,
      `host: ${url.host}`,
      ...(spec.httpHeaders ?? []).map(([name, value]) => `${name}: ${value}`),
      "",
      "",
    ].join("\r\n"),
    "utf-8",
  );
  const headers = [
    "WARC/1.1",
    "WARC-Type: request",
    `WARC-Record-ID: ${spec.recordId ?? generatedRecordId(idx + 800, file)}`,
    `WARC-Date: ${spec.date ?? "2026-05-13T00:00:00Z"}`,
    `WARC-Target-URI: ${spec.uri}`,
    ...(spec.concurrentTo === undefined ? [] : [`WARC-Concurrent-To: ${spec.concurrentTo}`]),
    `WARC-IP-Address: ${GENERATOR_IP_ADDRESS}`,
    "Content-Type: application/http;msgtype=request",
    `Content-Length: ${String(http.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), http, Buffer.from("\r\n\r\n", "utf-8")]);
};

/**
 * `WARC-Type: resource` レコードを 1 件組み立てる。形は BrowserHive の DOM の写しと同じ: block は内容そのもの
 * で、payload も block なので 2 つの digest は同じ値（`warc/payload-digest` が pass する）。`WARC-Concurrent-To` は
 * 書かない。
 */
const buildResourceBytes = (idx: number, spec: WarcResourceSpec, file = 0): Buffer => {
  const body = typeof spec.body === "string" ? Buffer.from(spec.body, "utf-8") : spec.body;
  const digest = sha256Hex(body);
  const headers = [
    "WARC/1.1",
    "WARC-Type: resource",
    `WARC-Record-ID: ${spec.recordId ?? resourceRecordId(idx, file)}`,
    `WARC-Target-URI: ${spec.uri}`,
    `WARC-Date: ${spec.date ?? "2026-05-13T00:00:00Z"}`,
    `Content-Type: ${spec.contentType ?? "text/html; charset=utf-8"}`,
    `WARC-Block-Digest: ${digest}`,
    `WARC-Payload-Digest: ${digest}`,
    `Content-Length: ${String(body.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), body, Buffer.from("\r\n\r\n", "utf-8")]);
};

/** identical-payload-digest の revisit profile（WARC 1.1 §6.7.2）。 */
const REVISIT_IDENTICAL_PAYLOAD_DIGEST = "http://netpreserve.org/warc/1.1/revisit/identical-payload-digest";

/** `WARC-Type: revisit` の記録を 1 件組み立てる。block を渡さなければ block 無し（`Content-Length: 0`）。 */
const buildRevisitBytes = (idx: number, spec: WarcRevisitSpec, file = 0): Buffer => {
  const block = Buffer.from(spec.block ?? "", "utf-8");
  const profile = spec.profile === undefined ? REVISIT_IDENTICAL_PAYLOAD_DIGEST : spec.profile;
  const headers = [
    "WARC/1.1",
    "WARC-Type: revisit",
    `WARC-Record-ID: ${spec.recordId ?? generatedRecordId(idx + 900, file)}`,
    "WARC-Date: 2026-05-13T00:00:00Z",
    `WARC-Target-URI: ${spec.uri}`,
    ...(profile === null ? [] : [`WARC-Profile: ${profile}`]),
    ...(spec.payloadDigest === undefined ? [] : [`WARC-Payload-Digest: ${spec.payloadDigest}`]),
    ...(spec.refersTo === undefined ? [] : [`WARC-Refers-To: ${spec.refersTo}`]),
    ...(spec.refersToTargetUri === undefined ? [] : [`WARC-Refers-To-Target-URI: ${spec.refersToTargetUri}`]),
    ...(spec.refersToDate === undefined ? [] : [`WARC-Refers-To-Date: ${spec.refersToDate}`]),
    ...(spec.truncated === undefined ? [] : [`WARC-Truncated: ${spec.truncated}`]),
    ...(block.byteLength > 0 ? ["Content-Type: application/http;msgtype=response"] : []),
    `Content-Length: ${String(block.byteLength)}`,
    "",
    "",
  ].join("\r\n");
  return Buffer.concat([Buffer.from(headers, "utf-8"), block, Buffer.from("\r\n\r\n", "utf-8")]);
};

/**
 * 分割の列（WARC 1.1 §7）を組み立てる。`parts[0]` が先頭の記録（元の type・`WARC-Segment-Number: 1`）、
 * 以降が continuation（`WARC-Segment-Origin-ID`・連番・最後に `WARC-Segment-Total-Length`）。
 */
const buildSegmentedBytes = (spec: WarcSegmentedSpec, seriesIdx: number, file = 0): Buffer[] => {
  const base = spec.idBase ?? 600 + seriesIdx * 20;
  const originId = segmentRecordId(base, 0, file);
  const originType = spec.originType ?? "resource";
  const blocks = spec.parts.map((part) => Buffer.from(part, "utf-8"));
  const total = blocks.reduce((sum, block) => sum + block.byteLength, 0);
  return blocks.map((block, n) => {
    const last = n === blocks.length - 1;
    const headers =
      n === 0
        ? [
            "WARC/1.1",
            `WARC-Type: ${originType}`,
            `WARC-Record-ID: ${originId}`,
            "WARC-Date: 2026-05-13T00:00:00Z",
            `WARC-Target-URI: ${spec.uri}`,
            `Content-Type: ${originType === "response" ? "application/http;msgtype=response" : "text/plain"}`,
            "WARC-Segment-Number: 1",
            `Content-Length: ${String(block.byteLength)}`,
          ]
        : [
            "WARC/1.1",
            "WARC-Type: continuation",
            `WARC-Record-ID: ${segmentRecordId(base, n, file)}`,
            "WARC-Date: 2026-05-13T00:00:00Z",
            `WARC-Target-URI: ${spec.uri}`,
            `WARC-Segment-Origin-ID: ${originId}`,
            `WARC-Segment-Number: ${String(n + 1)}`,
            ...(last ? [`WARC-Segment-Total-Length: ${String(total)}`] : []),
            `Content-Length: ${String(block.byteLength)}`,
          ];
    return Buffer.concat([Buffer.from([...headers, "", ""].join("\r\n"), "utf-8"), block, Buffer.from("\r\n\r\n", "utf-8")]);
  });
};

/**
 * 組み立てた記録（`\r\n\r\n` で閉じた見出し・block・終端）の見出しを書き換える。どの builder が
 * 作った記録にも同じ形で当てるため、バイト列を見出しの行に戻してから組み直す。
 */
const patchRecord = (raw: Buffer, patch: Omit<WarcRecordPatch, "index">): Buffer => {
  const sep = raw.indexOf("\r\n\r\n");
  const [versionLine = "WARC/1.1", ...lines] = raw.subarray(0, sep).toString("utf-8").split("\r\n");
  let block = raw.subarray(sep + 4, raw.length - 4);
  let fields = lines.map((line): [string, string] => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon), line.slice(colon + 1).trim()];
  });
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  for (const [name, value] of Object.entries(patch.set ?? {})) {
    if (value === null) {
      fields = fields.filter(([n]) => !same(n, name));
      continue;
    }
    const at = fields.findIndex(([n]) => same(n, name));
    if (at === -1) fields.push([name, value]);
    else fields[at] = [name, value];
  }
  for (const [name, value] of Object.entries(patch.add ?? {})) fields.push([name, value]);
  if (patch.contentLength !== undefined) {
    const length = String(patch.contentLength);
    fields = fields.map(([n, v]) => (same(n, "Content-Length") ? [n, length] : [n, v]));
  }
  if (patch.appendToBlock !== undefined) block = Buffer.concat([block, Buffer.from(patch.appendToBlock, "utf-8")]);
  const eol = patch.lineEnding === "lf" ? "\n" : "\r\n";
  const headerLines = fields.map(([n, v]) => {
    if (patch.fold === undefined || !same(n, patch.fold)) return `${n}: ${v}`;
    // `;` の後か最後の空白で折る。どちらも無ければ真ん中で（値の意味は変わる）。
    const semi = v.lastIndexOf(";");
    const space = v.lastIndexOf(" ");
    const cut = semi > 0 ? semi + 1 : space > 0 ? space : Math.floor(v.length / 2);
    return `${n}: ${v.slice(0, cut).trimEnd()}${eol} ${v.slice(cut).trimStart()}`;
  });
  const head = [patch.version ?? versionLine, ...headerLines].join(eol) + eol + eol;
  return Buffer.concat([Buffer.from(head, "utf-8"), block, Buffer.from(patch.dropTerminator === true ? "" : eol + eol, "utf-8")]);
};

const buildWarcGz = (
  software: string,
  opts: {
    payloadDigestBad: boolean;
    corruptAt?: number;
    incompleteRecords?: number;
    incompleteSpec?: { resourceType?: string; blockedReason?: string }[];
    metadata?: WarcMetadataSpec[];
    responses?: WarcResponseSpec[];
    requests?: WarcRequestSpec[];
    resources?: WarcResourceSpec[];
    warcinfoFilename?: string;
    warcinfoLines?: string[];
    omitWarcinfo?: boolean;
    version?: string;
    lineEnding?: "lf";
    patches?: WarcRecordPatch[];
    revisits?: WarcRevisitSpec[];
    segmented?: WarcSegmentedSpec[];
    rawMembers?: Buffer[];
    uncompressed?: boolean;
    /** 既定の `WARC-Record-ID` の組（`generatedRecordId`）。主の本は 0、`extraWarcs` の i 番目は i + 1。 */
    fileIndex?: number;
  },
): { bytes: Buffer; recordLength: number; offset: number; records: WarcRecordInfo[] } => {
  const file = opts.fileIndex ?? 0;
  // 記録を積んだ順に並べる。`warcRecordPatches` の `index` はこの並びの位置。
  const raws: { raw: Buffer; info: Omit<WarcRecordInfo, "offset" | "length">; verbatim?: true }[] = [];
  if (opts.omitWarcinfo !== true) {
    raws.push({
      raw: buildWarcInfoBytes(software, opts.warcinfoFilename, opts.warcinfoLines, file),
      info: { type: "warcinfo" },
    });
  }
  // 応答レコードは warcinfo の直後。索引にも offset / length つきで並ぶ。
  if (opts.payloadDigestBad && (opts.responses ?? []).length === 0) {
    throw new Error("payloadDigestBad は最初の応答の digest を壊す — warcResponses に応答を 1 つ以上渡す");
  }
  (opts.responses ?? []).forEach((spec, i) => {
    raws.push({
      raw: buildResponseBytes(i, spec, opts.payloadDigestBad && i === 0, file),
      info: { type: "response", uri: spec.uri, mime: spec.mime, status: spec.status ?? 200 },
    });
  });
  // 要求レコードは応答の後ろ。索引には並べない。
  (opts.requests ?? []).forEach((spec, i) => {
    raws.push({ raw: buildRequestBytes(i, spec, file), info: { type: "request", uri: spec.uri } });
  });
  // resource の記録は要求の後ろ。既定では索引に並ぶ。
  (opts.resources ?? []).forEach((spec, i) => {
    const mime = (spec.contentType ?? "text/html; charset=utf-8").split(";")[0]?.trim() ?? "";
    raws.push({
      raw: buildResourceBytes(i, spec, file),
      info: { type: "resource", uri: spec.uri, mime, ...(spec.omitIndex === true && { omitIndex: true as const }) },
    });
  });
  // テスト用: 未完了 metadata を別 gzip member として連結。
  const plainCount = opts.incompleteRecords ?? 0;
  for (let i = 0; i < plainCount; i++) {
    raws.push({ raw: buildIncompleteMetadataBytes(i, undefined, file), info: { type: "metadata" } });
  }
  // リッチ版(resourceType / blockedReason 付き)は plain の後ろに連結。
  // idx は衝突しないよう plainCount からの連番にする。
  (opts.incompleteSpec ?? []).forEach((spec, i) => {
    raws.push({ raw: buildIncompleteMetadataBytes(plainCount + i, spec, file), info: { type: "metadata" } });
  });
  // 中身を指定した metadata は、さらにその後ろ。idx は衝突しないよう 500 から。
  (opts.metadata ?? []).forEach((spec, i) => {
    raws.push({ raw: buildFieldsMetadataBytes(500 + i, spec, file), info: { type: "metadata" } });
  });
  // WARC 1.1 の rule の試験用: revisit・分割の列・生の member。どれも索引には並べない。
  (opts.revisits ?? []).forEach((spec, i) => {
    raws.push({ raw: buildRevisitBytes(i, spec, file), info: { type: "revisit", uri: spec.uri } });
  });
  (opts.segmented ?? []).forEach((spec, i) => {
    for (const raw of buildSegmentedBytes(spec, i, file)) raws.push({ raw, info: { type: "segment", uri: spec.uri } });
  });
  for (const raw of opts.rawMembers ?? []) raws.push({ raw, info: { type: "raw" }, verbatim: true });

  // 見出しの書き換え。全記録に効くバージョン・改行と、記録ごとの書き換え。何も無ければバイト列は変えない。
  const global = {
    ...(opts.version !== undefined && { version: opts.version }),
    ...(opts.lineEnding !== undefined && { lineEnding: opts.lineEnding }),
  };
  const patched = raws.map(({ raw, verbatim }, index) => {
    if (verbatim === true) return raw;
    const own = (opts.patches ?? []).filter((p) => p.index === index);
    if (own.length === 0 && Object.keys(global).length === 0) return raw;
    return [global, ...own].reduce<Buffer>((bytes, patch) => patchRecord(bytes, patch), raw);
  });

  // メンバを順に積み、それぞれの位置を記録する。warcinfo は常に offset 0 なので、
  // CDXJ・warc-offsets の既存の期待は変わらない。
  const members: Buffer[] = [];
  const records: WarcRecordInfo[] = [];
  let at = 0;
  patched.forEach((raw, index) => {
    const member = opts.uncompressed === true ? raw : gzipSync(raw);
    const info = raws[index]?.info ?? { type: "raw" };
    // bit を 1 つ反転して warcinfo の gzip member が decode できないようにする。
    // gzip *の後* に corrupt させているのは、corruption が iterator に
    // 可視であってほしいため (producer が書こうとした uncompressed な
    // raw bytes に corruption を入れるのではない)。
    if (info.type === "warcinfo" && opts.corruptAt !== undefined && opts.corruptAt < member.byteLength) {
      // 範囲付き index 書き込み (corruptAt < member.byteLength)。
      // security/detect-object-injection rule はこの preset では無効。
      // ここでの index アクセスは意図的な fixture mutation。
      member[opts.corruptAt] = (member[opts.corruptAt] ?? 0) ^ 0xff;
    }
    members.push(member);
    records.push({ ...info, offset: at, length: member.byteLength });
    at += member.byteLength;
  });
  // CDXJ の warcinfo の行が使う長さ。warcinfo を書かない本（足す本だけ）では使われない。
  const warcinfoLength = records.find((r) => r.type === "warcinfo")?.length ?? 0;
  return { bytes: Buffer.concat(members), recordLength: warcinfoLength, offset: 0, records };
};

/** 応答レコード 1 件ぶんの CDXJ 行。offset / length は組み立てたメンバの実位置。 */
const buildResponseCdxjLine = (filename: string, record: WarcRecordInfo): string => {
  const json = JSON.stringify({
    url: record.uri,
    mime: record.mime,
    status: String(record.status ?? 200),
    digest: "sha256:0000",
    length: String(record.length),
    offset: String(record.offset),
    filename,
  });
  return `${record.uri ?? ""} 20260513000000 ${json}\n`;
};

/**
 * resource の記録 1 件ぶんの CDXJ 行。BrowserHive の写しの行と同じく、鍵も JSON の `url` も `WARC-Target-URI` の
 * まま（urn に SURT の形は無い）で、`status` は書かない（応答ではない）。
 */
const buildResourceCdxjLine = (filename: string, record: WarcRecordInfo): string => {
  const json = JSON.stringify({
    url: record.uri,
    mime: record.mime,
    digest: "sha256:0000",
    length: String(record.length),
    offset: String(record.offset),
    filename,
  });
  return `${record.uri ?? ""} 20260513000000 ${json}\n`;
};

/** 本の索引の行。応答の行の後ろに、索引に載せる resource の行。 */
const indexLinesOf = (filename: string, records: readonly WarcRecordInfo[]): string =>
  records
    .filter((record) => record.type === "response")
    .map((record) => buildResponseCdxjLine(filename, record))
    .join("") +
  records
    .filter((record) => record.type === "resource" && record.omitIndex !== true)
    .map((record) => buildResourceCdxjLine(filename, record))
    .join("");

/**
 * 応答と要求の `WARC-IP-Address`。文書の例に取ってある範囲（RFC 5737 の TEST-NET-1）の 1 つ。WARC 1.1 §6.3.2・§6.5.2 は
 * http(s) の応答と要求に書くことを勧める（`warc/mandatory-fields.ip-address-missing`）。
 */
const GENERATOR_IP_ADDRESS = "192.0.2.1";


const buildCdxjLine = (
  filename: string,
  length: number,
  offset: number,
  cdxjUrl: string,
  opts: { offsetOverride?: string; lengthMismatch?: boolean },
): string => {
  // warcinfo レコード 1 件の 1 行。ここで動かす rule にとって SURT /
  // timestamp は問題にならない — well-formed なら何でも動く。
  const json = JSON.stringify({
    url: cdxjUrl,
    mime: "application/warc-fields",
    status: "0",
    digest: "sha256:0000",
    length: opts.lengthMismatch ? String(length + 999) : String(length),
    offset: opts.offsetOverride ?? String(offset),
    filename,
  });
  return `${cdxjUrl} 20260513000000 ${json}\n`;
};

const buildPagesJsonl = (
  taskId: string,
  pageUrl: string,
  pageTitle: string,
  ts: string,
  mutateEntry: (defaults: Record<string, unknown>) => Record<string, unknown> = (e) => e,
  entries?: readonly Record<string, unknown>[],
): string => {
  const header = JSON.stringify({ format: "json-pages-1.0", id: taskId, title: pageTitle });
  const lines = entries ?? [mutateEntry({ id: taskId, url: pageUrl, ts, title: pageTitle })];
  return `${header}\n${lines.map((line) => `${JSON.stringify(line)}\n`).join("")}`;
};

const buildFuzzyJson = (): string => `${JSON.stringify({ rules: [] }, null, 2)}\n`;

/**
 * sha256:<hex>（小文字の 16 進）。datapackage の hash と、WARC の digest（`WARC-Block-Digest`・`WARC-Payload-Digest`）の
 * 両方に使う。BrowserHive は v34.0.0（WARC Profile 1.9.0）から WARC の digest もこの形で書き、注釈 #48・#80 も sha256 を
 * Base16 で書くことを勧める（Base32 は padding の要る長さになる。`warc/field-values.digest-encoding`）。v0.57.0 までの
 * 生成器は WARC の digest を Base32 で書いていた。
 */
const sha256Hex = (bytes: Buffer): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

// ---------------------------------------------------------------------------
// メインエントリポイント。
// ---------------------------------------------------------------------------

export interface BuiltFixture {
  bytes: Buffer;
  /** 主の本の各メンバの位置（積んだ順: warcinfo・応答・要求・resource・metadata …）。 */
  warcRecords: WarcRecordInfo[];
}

/** WACZ を完全にメモリ上で組み立てる。ZIP の bytes を返す。 */
export const buildWacz = async (options: FixtureOptions = {}): Promise<BuiltFixture> => {
  const taskId = options.taskId ?? "00000000-0000-0000-0000-000000000001";
  const pageUrl = options.pageUrl ?? "https://site.test/";
  const pageTitle = options.pageTitle ?? "Example";
  const capturedAt = options.capturedAt ?? "2026-05-13T00:00:00.000Z";
  const software = options.software ?? "wacz-validator-fixture/0.0.0";
  const waczVersion = options.waczVersion ?? "1.1.1";
  // ZIP entry の mtime を固定する。archiver は date 未指定だと現在時刻を
  // 刻むため、決定的な byte 出力 (corpus を Git LFS に置く際の churn 回避)
  // には capturedAt 由来の固定値を全 entry に渡す必要がある。
  const entryDate = new Date(capturedAt);

  const warc = buildWarcGz(software, {
    payloadDigestBad: options.payloadDigestBad ?? false,
    ...(options.warcinfoFilename !== undefined && { warcinfoFilename: options.warcinfoFilename }),
    ...(options.warcinfoLines !== undefined && { warcinfoLines: options.warcinfoLines }),
    ...(options.warcCorruptAt !== undefined && { corruptAt: options.warcCorruptAt }),
    ...(options.warcIncompleteRecords !== undefined && {
      incompleteRecords: options.warcIncompleteRecords,
    }),
    ...(options.warcIncompleteSpec !== undefined && {
      incompleteSpec: options.warcIncompleteSpec,
    }),
    ...(options.warcMetadata !== undefined && { metadata: options.warcMetadata }),
    ...(options.warcResponses !== undefined && { responses: options.warcResponses }),
    ...(options.warcRequests !== undefined && { requests: options.warcRequests }),
    ...(options.warcResources !== undefined && { resources: options.warcResources }),
    ...(options.warcVersion !== undefined && { version: options.warcVersion }),
    ...(options.warcHeaderLineEnding !== undefined && { lineEnding: options.warcHeaderLineEnding }),
    ...(options.warcRecordPatches !== undefined && { patches: options.warcRecordPatches }),
    ...(options.warcRevisits !== undefined && { revisits: options.warcRevisits }),
    ...(options.warcSegmented !== undefined && { segmented: options.warcSegmented }),
    ...(options.warcRawMembers !== undefined && { rawMembers: options.warcRawMembers }),
  });

  const warcName = options.warcName ?? "data.warc.gz";
  const cdxjFilename = options.cdxjFilenameOverride ?? warcName;
  // 足す本。それぞれ主の本と同じ道で組む。
  const extraWarcs = (options.extraWarcs ?? []).map((spec, i) => ({
    name: spec.name,
    cdxjFilename: spec.cdxjFilename ?? spec.name,
    deflate: spec.deflate ?? false,
    warc: buildWarcGz(software, {
      fileIndex: i + 1,
      payloadDigestBad: false,
      ...(spec.warcinfoFilename !== undefined && { warcinfoFilename: spec.warcinfoFilename }),
      ...(spec.warcinfoLines !== undefined && { warcinfoLines: spec.warcinfoLines }),
      ...(spec.omitWarcinfo === true && { omitWarcinfo: true }),
      ...(spec.corruptAt !== undefined && { corruptAt: spec.corruptAt }),
      ...(spec.responses !== undefined && { responses: spec.responses }),
      ...(spec.requests !== undefined && { requests: spec.requests }),
      ...(spec.resources !== undefined && { resources: spec.resources }),
      ...(spec.metadata !== undefined && { metadata: spec.metadata }),
      ...(spec.segmented !== undefined && { segmented: spec.segmented }),
      ...(spec.rawMembers !== undefined && { rawMembers: spec.rawMembers }),
      ...(spec.uncompressed === true && { uncompressed: true }),
    }),
  }));
  // CDXJ "url" field は replay ツールが lookup する URL。何も
  // override しないとき rule #9 が mainPageURL を cover できるよう、
  // pageUrl を使う。
  // cdxjOverride が指定されたら、well-formed な CDXJ 組み立てを丸ごと
  // バイパスして生の文字列を本文にする(非CDXJ を再現 → index-valid-data)。
  // 応答レコードがあれば、その行を warcinfo の行の後ろに並べる。resource の行はさらにその後ろ（本ごと）。
  const cdxjBody =
    options.cdxjOverride ??
    buildCdxjLine(cdxjFilename, warc.recordLength, warc.offset, pageUrl, {
      ...(options.cdxjOffsetOverride !== undefined && {
        offsetOverride: options.cdxjOffsetOverride,
      }),
      ...(options.cdxjLengthMismatch !== undefined && {
        lengthMismatch: options.cdxjLengthMismatch,
      }),
    }) +
      indexLinesOf(cdxjFilename, warc.records) +
      extraWarcs.map((extra) => indexLinesOf(extra.cdxjFilename, extra.warc.records)).join("");
  const cdxjBytesPlain = Buffer.from(cdxjBody, "utf-8");

  // Index レイアウト — producer + legacy な `cdxjGzipped` knob に依存。
  //
  //   * producer "browserhive" (デフォルト) + cdxjGzipped=false →
  //     `indexes/index.cdxj` の単一 entry (plain text)
  //   * producer "browserhive" + cdxjGzipped=true →
  //     `indexes/index.cdxj.gz` の単一 entry (ペア無し)。
  //     `cdxj/index-not-gzipped` (browserhive profile) AND
  //     `cdxj/index-recognised-by-wabac` (認識可能 index 無し) を
  //     動かすため。
  //   * producer "webrecorder" → `indexes/index.cdx.gz` 加えて
  //     gzip ペアを名指す `!meta` header を持つ
  //     `indexes/index.idx`。Webrecorder / pywb の wacz-creator
  //     出力をミラー。
  const producer = options.producer ?? "browserhive";

  interface IndexEntry {
    name: string;
    bytes: Buffer;
  }
  const indexEntries: IndexEntry[] = [];
  if (producer === "webrecorder") {
    const cdxGz = gzipSync(cdxjBytesPlain);
    indexEntries.push({ name: "indexes/index.cdx.gz", bytes: cdxGz });
    const idxText =
      `!meta ${JSON.stringify({ format: "cdxj-gzip-1.0", filename: "index.cdx.gz" })}\n` + cdxjBody;
    indexEntries.push({ name: "indexes/index.idx", bytes: Buffer.from(idxText, "utf-8") });
  } else {
    // cdxjGzipBroken は `.cdxj.gz` と名乗りつつ中身を未圧縮の生バイトにして
    // gunzip 失敗(index-valid-data の gzip-error 分岐)を再現する。
    const gzNamed = (options.cdxjGzipped ?? false) || (options.cdxjGzipBroken ?? false);
    const cdxjEntryName = gzNamed ? "indexes/index.cdxj.gz" : "indexes/index.cdxj";
    const cdxjBytes =
      options.cdxjGzipBroken === true
        ? cdxjBytesPlain
        : options.cdxjGzipped
          ? gzipSync(cdxjBytesPlain)
          : cdxjBytesPlain;
    indexEntries.push({ name: cdxjEntryName, bytes: cdxjBytes });
  }

  if (options.pageEntries !== undefined && options.mutatePageEntry !== undefined) {
    throw new Error("pageEntries と mutatePageEntry は併せられない —— 行を全部渡すなら、渡す行を変える");
  }
  let pagesBody = buildPagesJsonl(taskId, pageUrl, pageTitle, capturedAt, options.mutatePageEntry, options.pageEntries);
  if (options.pagesBadLine === "not-json") {
    pagesBody += "this is not json\n";
  } else if (options.pagesBadLine === "missing-prop") {
    pagesBody += `${JSON.stringify({ id: taskId, title: "no url or ts" })}\n`;
  }
  const pagesBytes = Buffer.from(pagesBody, "utf-8");

  const fuzzyBody = buildFuzzyJson();
  const fuzzyBytes = Buffer.from(fuzzyBody, "utf-8");

  const axtreeBytes =
    options.axtree === undefined
      ? undefined
      : Buffer.from(
          typeof options.axtree === "string"
            ? options.axtree
            : `${JSON.stringify(options.axtree)}\n`,
          "utf-8",
        );

  const behaviorsCustomBytes =
    options.behaviorsCustom === undefined
      ? undefined
      : Buffer.from(
          typeof options.behaviorsCustom === "string"
            ? options.behaviorsCustom
            : options.behaviorsCustom.map((line) => `${JSON.stringify(line)}\n`).join(""),
          "utf-8",
        );

  const preloadScriptsBytes =
    options.preloadScripts === undefined
      ? undefined
      : Buffer.from(
          typeof options.preloadScripts === "string"
            ? options.preloadScripts
            : options.preloadScripts.map((line) => `${JSON.stringify(line)}\n`).join(""),
          "utf-8",
        );

  const logsBytes =
    options.logs === undefined
      ? undefined
      : Buffer.from(
          typeof options.logs === "string"
            ? options.logs
            : options.logs.map((line) => `${JSON.stringify(line)}\n`).join(""),
          "utf-8",
        );

  const traceBytes =
    options.trace === undefined
      ? undefined
      : Buffer.from(
          typeof options.trace === "string"
            ? options.trace
            : options.trace.map((line) => `${JSON.stringify(line)}\n`).join(""),
          "utf-8",
        );

  const randomValuesBytes =
    options.randomValues === undefined
      ? undefined
      : Buffer.from(
          typeof options.randomValues === "string"
            ? options.randomValues
            : options.randomValues.map((line) => `${JSON.stringify(line)}\n`).join(""),
          "utf-8",
        );
  const randomRecorderBytes =
    options.randomRecorder === undefined ? undefined : Buffer.from(options.randomRecorder, "utf-8");

  const storageBytes =
    options.storageValues === undefined
      ? undefined
      : Buffer.from(
          typeof options.storageValues === "string"
            ? options.storageValues
            : options.storageValues.map((o) => JSON.stringify(o)).join("\n") + "\n",
          "utf-8",
        );

  const defaultResources: DatapackageResource[] = [
    {
      name: warcName,
      path: `archive/${warcName}`,
      hash: sha256Hex(warc.bytes),
      bytes: warc.bytes.byteLength,
    },
    ...extraWarcs.map((extra) => ({
      name: extra.name,
      path: `archive/${extra.name}`,
      hash: sha256Hex(extra.warc.bytes),
      bytes: extra.warc.bytes.byteLength,
    })),
    ...indexEntries.map((e) => ({
      name: e.name.split("/").pop() ?? e.name,
      path: e.name,
      hash: sha256Hex(e.bytes),
      bytes: e.bytes.byteLength,
    })),
    {
      name: "pages.jsonl",
      path: "pages/pages.jsonl",
      hash: sha256Hex(pagesBytes),
      bytes: pagesBytes.byteLength,
    },
    {
      name: "fuzzy.json",
      path: "fuzzy.json",
      hash: sha256Hex(fuzzyBytes),
      bytes: fuzzyBytes.byteLength,
    },
    ...(storageBytes === undefined
      ? []
      : [
          {
            name: "origins.jsonl",
            path: "storage/origins.jsonl",
            hash: sha256Hex(storageBytes),
            bytes: storageBytes.byteLength,
          },
        ]),
    ...(axtreeBytes === undefined
      ? []
      : [
          {
            name: "axtree.jsonl",
            path: "accessibility/axtree.jsonl",
            hash: sha256Hex(axtreeBytes),
            bytes: axtreeBytes.byteLength,
          },
        ]),
    ...(behaviorsCustomBytes === undefined
      ? []
      : [
          {
            name: "custom.jsonl",
            path: "behaviors/custom.jsonl",
            hash: sha256Hex(behaviorsCustomBytes),
            bytes: behaviorsCustomBytes.byteLength,
          },
        ]),
    ...(preloadScriptsBytes === undefined
      ? []
      : [
          {
            name: "scripts.jsonl",
            path: "preload/scripts.jsonl",
            hash: sha256Hex(preloadScriptsBytes),
            bytes: preloadScriptsBytes.byteLength,
          },
        ]),
    ...(logsBytes === undefined
      ? []
      : [
          {
            name: "capture.jsonl",
            path: "logs/capture.jsonl",
            hash: sha256Hex(logsBytes),
            bytes: logsBytes.byteLength,
          },
        ]),
    ...(traceBytes === undefined
      ? []
      : [
          {
            name: "events.jsonl",
            path: "trace/events.jsonl",
            hash: sha256Hex(traceBytes),
            bytes: traceBytes.byteLength,
          },
        ]),
    ...(randomValuesBytes === undefined
      ? []
      : [
          {
            name: "values.jsonl",
            path: "random/values.jsonl",
            hash: sha256Hex(randomValuesBytes),
            bytes: randomValuesBytes.byteLength,
          },
        ]),
    ...(randomRecorderBytes === undefined
      ? []
      : [
          {
            name: "recorder.js",
            path: "random/recorder.js",
            hash: sha256Hex(randomRecorderBytes),
            bytes: randomRecorderBytes.byteLength,
          },
        ]),
  ];

  // omit 指定された MUST ファイルは resources 宣言からも落とす(実体と宣言を一致)。
  const declaredDefaults = defaultResources.filter(
    (r) =>
      !(options.omitArchive === true && r.path.startsWith("archive/")) &&
      !(options.omitIndexes === true && r.path.startsWith("indexes/")) &&
      !(options.omitPages === true && r.path === "pages/pages.jsonl"),
  );

  const resources = options.mutateResources
    ? options.mutateResources(declaredDefaults)
    : declaredDefaults;

  const datapackage: Record<string, unknown> = {
    // `$schema` は慣例どおり先頭に置く (JSON Schema 系の descriptor の書式)。
    ...(options.schema !== undefined && { $schema: options.schema }),
    wacz_version: waczVersion,
    name: `wacz-validator-fixture-${taskId}`,
    software,
    created: capturedAt,
    mainPageURL: options.mainPageUrlOverride ?? pageUrl,
    mainPageDate: capturedAt,
    title: pageTitle,
    resources,
  };
  if (options.profile !== null) {
    datapackage["profile"] = options.profile ?? "data-package";
  }
  if (options.tls !== undefined) {
    datapackage["browserhive:capture"] = { tls: options.tls };
  }
  if (options.storage !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["storage"] = options.storage;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.settings !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["settings"] = options.settings;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.completeness !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["completeness"] = options.completeness;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.serviceWorkerScripts !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["serviceWorkerScripts"] = options.serviceWorkerScripts;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.document !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["document"] = options.document;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.conformsTo !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["conformsTo"] = options.conformsTo;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.dismissal !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["dismissal"] = options.dismissal;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.settle !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["settle"] = options.settle;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.snapshots !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["snapshots"] = options.snapshots;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.screenshots !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["screenshots"] = options.screenshots;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.traceSummary !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["trace"] = options.traceSummary;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.randomSummary !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["random"] = options.randomSummary;
    datapackage["browserhive:capture"] = capture;
  }
  if (options.robotsOverride !== undefined) {
    const capture = (datapackage["browserhive:capture"] ?? {}) as Record<string, unknown>;
    capture["robotsOverride"] = options.robotsOverride;
    datapackage["browserhive:capture"] = capture;
  }
  const datapackageBytes =
    options.datapackageBytes ?? Buffer.from(`${JSON.stringify(datapackage, null, 2)}\n`, "utf-8");

  // `archiver` を Buffer-collecting な Writable に pipe してメモリ上
  // で ZIP を組み立てる。tmp ファイルに書いてから読む方式ではなく
  // こうしているのは、test を hermetic に保つため — ケース間で
  // ファイルシステム状態が残らない。
  const chunks: Buffer[] = [];
  const collector = new Writable({
    write(chunk: Buffer, _enc, cb): void {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });

  const zip = new ZipArchive({ zlib: { level: 6 } });
  const finished = new Promise<void>((resolveFinished, rejectFinished) => {
    collector.on("finish", () => {
      resolveFinished();
    });
    collector.on("error", rejectFinished);
    zip.on("error", rejectFinished);
    zip.on("warning", rejectFinished);
  });

  zip.pipe(collector);

  // 内側の warc.gz はデフォルトで STORE (既に gzip 済み — 二重圧縮
  // するとサイズが膨らむだけ)。`warcDeflate` で DEFLATE に切り替えて
  // rule #6 を動かす。
  if (!(options.omitArchive ?? false)) {
    // 既定は archive/data.warc.gz(gzip 内容に正しい拡張子)。
    // warcExtensionMismatch で gzip 内容のまま `.warc` 名にし、G1 を踏ませる。
    zip.append(warc.bytes, {
      name: options.warcExtensionMismatch === true ? "archive/data.warc" : `archive/${warcName}`,
      store: !(options.warcDeflate ?? false),
      date: entryDate,
    });
    for (const extra of extraWarcs) {
      zip.append(extra.warc.bytes, { name: `archive/${extra.name}`, store: !extra.deflate, date: entryDate });
    }
  }
  if (!(options.omitIndexes ?? false)) {
    for (const entry of indexEntries) {
      zip.append(entry.bytes, { name: entry.name, date: entryDate });
    }
  }
  if (!(options.omitPages ?? false)) {
    zip.append(pagesBytes, { name: "pages/pages.jsonl", date: entryDate });
  }
  zip.append(fuzzyBytes, { name: "fuzzy.json", date: entryDate });
  if (storageBytes !== undefined) {
    zip.append(storageBytes, { name: "storage/origins.jsonl", date: entryDate });
  }
  if (behaviorsCustomBytes !== undefined) {
    zip.append(behaviorsCustomBytes, { name: "behaviors/custom.jsonl", date: entryDate });
  }
  if (preloadScriptsBytes !== undefined) {
    zip.append(preloadScriptsBytes, { name: "preload/scripts.jsonl", date: entryDate });
  }
  if (logsBytes !== undefined) {
    zip.append(logsBytes, { name: "logs/capture.jsonl", date: entryDate });
  }
  if (traceBytes !== undefined) {
    zip.append(traceBytes, { name: "trace/events.jsonl", date: entryDate });
  }
  if (randomValuesBytes !== undefined) {
    zip.append(randomValuesBytes, { name: "random/values.jsonl", date: entryDate });
  }
  if (randomRecorderBytes !== undefined) {
    zip.append(randomRecorderBytes, { name: "random/recorder.js", date: entryDate });
  }
  if (axtreeBytes !== undefined) {
    zip.append(axtreeBytes, { name: "accessibility/axtree.jsonl", date: entryDate });
  }
  if (!options.omitDatapackage) {
    zip.append(datapackageBytes, { name: "datapackage.json", date: entryDate });
  }

  // §5.2.5 datapackage-digest.json — 既定で datapackage.json の正しい sha256 を
  // 同梱し、黄金が datapackage/digest を pass するようにする。"absent" で省略、
  // "bad-hash" で誤った hash を入れて rule を踏ませる。
  if (options.digest !== "absent") {
    const dpHash =
      options.digest === "bad-hash" ? `sha256:${"0".repeat(64)}` : sha256Hex(datapackageBytes);
    const digestBytes = Buffer.from(
      `${JSON.stringify(
        {
          path: "datapackage.json",
          hash: dpHash,
          ...(options.signedData !== undefined && { signedData: options.signedData }),
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    zip.append(digestBytes, { name: "datapackage-digest.json", date: entryDate });
  }

  // G4: 予約ディレクトリ archive/ への異物。
  if (options.reservedDirExtraFile === true) {
    zip.append(Buffer.from("stray\n", "utf-8"), { name: "archive/notes.txt", date: entryDate });
  }
  // G5: resources に未宣言の孤児ファイル。
  if (options.orphanFile === true) {
    zip.append(Buffer.from("orphan\n", "utf-8"), { name: "extra.bin", date: entryDate });
  }

  await zip.finalize();
  await finished;

  return { bytes: Buffer.concat(chunks), warcRecords: warc.records };
};

/** 便利関数: WACZ を組み立ててディスクに書き出す。 */
export const buildWaczToFile = async (
  path: string,
  options: FixtureOptions = {},
): Promise<void> => {
  const { bytes } = await buildWacz(options);
  await writeFile(path, bytes);
};
