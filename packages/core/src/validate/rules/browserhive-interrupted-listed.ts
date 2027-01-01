/**
 * Rule: browserhive/interrupted-listed (error · browserhive profile 限定)
 *
 * `completeness.interruptedUrls` (応答の見出しがページに届いたのに、本文を受け終える前に要求が終わった URL) が、
 * WARC の unfinished request のレコードと食い違わないか。BrowserHive WACZ Profile 1.34.0 は次を定める。
 *
 *   - 配列で必ず在り、コードポイント順に整列し、同じ URL は 1 度
 *   - URL が載るのは、パッケージの WARC が、その URL の unfinished request のレコード (本文が `incomplete` を持つ
 *     metadata。BrowserHive WARC Profile 1.11.0) で、`status` を持ち、`method` と `status` が送る本文を持つ応答の物
 *     (HEAD への答え・1xx・204・205・3xx・304 でない)で、`endUnobservable` も `bodyOmitted` も持たない物を持つとき、
 *     かつそのときに限る —— パッケージがその URL の本文を全部持つときを除いて。`reason` は問わない。ただし 1.35.0 から、
 *     `reason` が `evicted` の記録は数えない (`browserhive/evicted-listed` が `evictedUrls` で照らす)。`reason` が
 *     `not-recorded` の記録も数えない (`browserhive/unrecorded-listed` が `unrecordedUrls` で照らす。1.36.0 で定めた理由で、
 *     前のバージョンの producer は書かないので、バージョンで切らない)
 *   - パッケージが URL の本文を全部持つのは、本文を持つ `200` の response か、同じ全体の長さ N (`Content-Range: bytes a-b/N`)
 *     と同じ `ETag` (字のまま。弱い印 `W/` も含む。どれも無いも同じ) の `206` の範囲の和が 0 から N−1 を覆うとき。
 *     response が本文を持つとは、送る本文を持つ応答で、body not kept のレコードに指されず `WARC-Truncated` を持たないこと。
 *     `bytes *\/N` と長さの分からない `/*` は覆いに数えない
 *   - 一覧が空でないのに `complete` が `true` なら、archive は自分の欠けを打ち消している
 *   - unfinished request のレコードは `method` を持つ (WARC Profile 1.11.0)
 *
 * BrowserHive の `test/storage/wacz/completeness-interrupted.test.ts` と同じ字で書く。照らしの細部を変えるときは
 * 両方を同じ表で試す (2 つの実装がずれると、正しい archive がここで error になる)。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 1.34.0 より前の archive には `interruptedUrls` が無い。1.34.0 の archive は
 * `reason: evicted` の記録を持たない (WARC Profile 1.11.0 は、追うのを止めた要求に記録を求めない) ので、その外しは 1.35.0 から掛ける。
 * WARC の読み取り・「全部を持つ」の照らし・一覧の形の検査は `browserhive-unfinished.ts` にあり、`browserhive/evicted-listed` と共有する。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-interrupted
 */
import { ok } from "../../result.js";
import { listIssues, readUnfinished, sendsBody } from "../browserhive-unfinished.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/interrupted-listed";

export const browserhiveInterruptedListedRule: ValidationRule = {
  name: "browserhive/interrupted-listed",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §interruptedUrls",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-interrupted",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/ja/#completeness-interrupted",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 34)) return ok([]);
    const completeness = capture["completeness"];
    if (!isRecord(completeness)) return ok([]);
    if (!Array.isArray(completeness["interruptedUrls"])) {
      return ok(listIssues({ rule: RULE, severity: "error", raw: completeness["interruptedUrls"], complete: completeness["complete"], expected: new Set(), firstEntry: undefined }));
    }
    /** 1.35.0 から、追うのを止めた要求の記録は `evictedUrls` の側で照らす。 */
    const evictedApart = profileAtLeast(capture["conformsTo"], 1, 35);

    const { unfinished, holdsWhole, firstEntry } = await readUnfinished(wacz);
    const recordIssues: Issue[] = [];
    const expected = new Set<string>();
    for (const { url, fields, entry } of unfinished) {
      const method = fields["method"];
      if (method === undefined) {
        recordIssues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.no-method`, params: { url }, location: { entry } });
        continue;
      }
      if (evictedApart && fields["reason"] === "evicted") continue;
      // `not-recorded` の記録は `browserhive/unrecorded-listed` が照らす。前のバージョンの producer はこの理由を書かないので、バージョンで切らない。
      if (fields["reason"] === "not-recorded") continue;
      const status = fields["status"];
      if (status === undefined || fields["endUnobservable"] !== undefined || fields["bodyOmitted"] !== undefined) continue;
      if (!sendsBody(method, Number(status)) || holdsWhole(url)) continue;
      expected.add(url);
    }
    return ok(
      listIssues({ rule: RULE, severity: "error", raw: completeness["interruptedUrls"], complete: completeness["complete"], expected, firstEntry, recordIssues }),
    );
  },
};
