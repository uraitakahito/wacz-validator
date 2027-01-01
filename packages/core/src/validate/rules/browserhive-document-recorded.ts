/**
 * Rule: browserhive/document-recorded (warning · browserhive profile 限定 · WACZ Profile 1.17.0 から)
 *
 * 主フレームの写しとスクリーンショットが写した文書について、それを届けた `response` の記録が archive に在るか。
 * BrowserHive WARC Profile 1.1.0（写し）と 1.3.0（スクリーンショット）は、組の metadata に `document-uri`（写した
 * 時点の文書の URL）と `document-record`（その文書を届けた `response` の `WARC-Record-ID`。capture がその記録を
 * 持たなければ書かない）を書かせる。`document-record` が無いのは、文書の記録を失った取り込み —— 記録器が要求を
 * 追うのを止めた（進行中の要求の上限で追い出した）・応答が途中で終わった、など —— で、再生ではその文書を開けない。
 *
 * **違反ではない。** 仕様は `document-record` を必須にせず、記録が無い時は書かないと定めるので、記録の無い archive も
 * 仕様には合う。この rule は落とすためでなく、archive を証拠として読む人に「ページの文書そのものが archive に無い」
 * ことを見せるために在る。規範は無いので conformance は MAY で、severity は warning（`browserhive/settle-deadline`
 * と同じ置き方）。
 *
 * 見るのは、`browserhive:capture.snapshots` と `screenshots` の撮った項目（`record` を持つ物）の `record` が名指す
 * resource を `WARC-Refers-To` で指す metadata。その `document-uri` から fragment を除いた URL が `http:` か `https:`
 * （大小を問わない）で、`document-record` が無ければ、その URL を拾う。拾った URL ごとに 1 件（`missing`）で、
 * 同じ文書を写した写しと絵・時点は 1 件にまとめ、metadata の欄の形（`snapshot: after-load`）で並べる。場所は最初に
 * 読んだ metadata（写しが先、絵が後）。欄は、同じ metadata を見る rule と同じ読み方で読む（写しは綴りそのまま、
 * 絵は大小を問わない）。
 *
 * **`document-uri` の URL の記録は探さない。** ページの中で URL だけが替わった文書（pushState）は、`document-uri`
 * の URL の要求も応答も持たず、`document-record` が元の URL の応答を名指す（仕様の例そのもの）。`document-record` の
 * 有無なら、producer が書く時の条件（その文書の応答を記録したか）と同じ物を見る。
 *
 * 当てない物:
 *
 *   - 子フレームの写し（`frames`）。仕様（WARC Profile 1.5.0）は、子の `document-record` を、文書を届けた記録が 1 つと
 *     決まる時だけ書かせる。無いことが「記録を失った」とも「決められなかった」とも読めるので、区別できない
 *   - `http:`・`https:` でない文書（`about:blank`・`data:`・`blob:`・`chrome-error:` など）。通信せずにできる文書で、
 *     `response` の記録はもともと在りえない。繋がらない先へ移ったエラー頁は `browserhive/document-withheld` の
 *     `not-in-archive` と `warc/recording-complete` が言う
 *
 * **`browserhive/document-withheld` の `not-in-archive` との分け:** あちらは `document.url`（ページを読んだ文書の身元）
 * 1 つが archive の中を指すかを見て、写しの `document-uri` も身元の在り処に数える。こちらは時点ごとの文書の
 * 記録を見る —— 写しの `document-uri` が身元を言っていても、その文書の記録が無いことを言う。
 *
 * **読めない物には照らさない。** `snapshots`・`screenshots` が配列でない・項目の resource や metadata が無い・
 * metadata に `document-uri` が無い、は飛ばす（それぞれ `browserhive/snapshots`・`browserhive/screenshots` が言う）。
 * `document-record` が在るのに名指す記録が無いことも、ここでは言わない（同じ 2 つの rule が error で言う）。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 写しは WACZ Profile 1.17.0 で入ったので、それより前を名乗る
 * archive と、名乗りが無いか読めない archive には当てない（`browserhive/snapshots` と同じ区切り）。
 *
 * Spec: https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/#snapshots と
 *   https://uraitakahito.github.io/browserhive-warc-spec/1.3.0/#screenshots（どちらも metadata の表の
 *   `document-record`。同じ節は、`browserhive/snapshots`・`browserhive/screenshots` と同じバージョンで指す）
 */
import { ok } from "../../result.js";
import { fieldRecord, fieldValues, parseWarcFieldsBody } from "../../wacz/named-fields.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, IssueLocation, ValidationRule } from "../domain.js";
import { metadataOf, readSnapshotRecords } from "../snapshot-records.js";

const RULE = "browserhive/document-recorded";

/** 欄の名から値を引く手。無ければ `undefined`。 */
type FieldReader = (fields: Parameters<typeof fieldRecord>[0], name: string) => string | undefined;

/**
 * 読む項目の並び: datapackage の member、時点に添える種類（metadata の欄の名）、欄の読み方。写しが先。
 * 欄の読み方は、同じ metadata を見る rule にそろえる —— 写しは `browserhive/snapshots` と同じく綴りそのまま
 * （`fieldRecord`）、絵は `browserhive/screenshots` と同じく大小を問わず最初の値（`fieldValues`）。そろえないと、
 * 欄の綴りの違う metadata に、2 つの rule が逆のことを言う。
 */
const LISTS: readonly (readonly [string, string, FieldReader])[] = [
  ["snapshots", "snapshot", (fields, name) => fieldRecord(fields)[name]],
  ["screenshots", "screenshot", (fields, name) => fieldValues(fields, name)[0]],
];

/** response の記録がありうる文書の URL（大小を問わない）。 */
const NETWORK_URL = /^https?:/i;

export const browserhiveDocumentRecordedRule: ValidationRule = {
  name: "browserhive/document-recorded",
  descriptionKey: `${RULE}.desc`,
  conformance: "MAY",
  docs: [
    {
      label: "BrowserHive WARC Profile §Snapshots",
      url: {
        en: "https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/#snapshots",
        ja: "https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/ja/#snapshots",
      },
    },
    {
      label: "BrowserHive WARC Profile §Screenshots",
      url: {
        en: "https://uraitakahito.github.io/browserhive-warc-spec/1.3.0/#screenshots",
        ja: "https://uraitakahito.github.io/browserhive-warc-spec/1.3.0/ja/#screenshots",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 17)) return ok([]);

    const records = await readSnapshotRecords(wacz);
    /** 拾った文書の URL ごとの、時点の並びと最初の metadata の場所。挿入の順に言う。 */
    const missing = new Map<string, { stages: string[]; location: IssueLocation }>();
    for (const [member, kind, read] of LISTS) {
      const items: unknown = capture[member];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        // 撮らなかった項目（skipped）は record を持たないので、下の resource の引きで外れる。
        if (!isRecord(item)) continue;
        const record = item["record"];
        const resource = typeof record === "string" ? records.resources.get(`<${record}>`) : undefined;
        if (resource === undefined) continue;
        const metadata = metadataOf(records, resource);
        if (metadata === undefined) continue;
        const fields = parseWarcFieldsBody(metadata.record.body).fields;
        const documentUri = read(fields, "document-uri");
        if (documentUri === undefined || read(fields, "document-record") !== undefined) continue;
        const url = documentUri.split("#", 1)[0] ?? documentUri;
        if (!NETWORK_URL.test(url)) continue;
        // metadata の欄と値の形（`snapshot: after-load`）で並べる。種類の名は訳さず、欄の名として見せる。
        const stage = `${kind}: ${typeof item["stage"] === "string" ? item["stage"] : JSON.stringify(item["stage"])}`;
        const found = missing.get(url);
        if (found === undefined) {
          missing.set(url, { stages: [stage], location: { entry: metadata.entry, offset: metadata.offset } });
        } else {
          found.stages.push(stage);
        }
      }
    }

    const issues: Issue[] = [...missing].map(([url, { stages, location }]) => ({
      rule: RULE,
      severity: "warning",
      messageKey: `${RULE}.missing`,
      params: { url, stages: stages.join(", ") },
      location,
    }));
    return ok(issues);
  },
};
