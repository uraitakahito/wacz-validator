/**
 * Rule: browserhive/evicted-listed (error · browserhive profile 限定)
 *
 * `completeness.evictedUrls` (producer が、進行中の要求の数の上限を超えたので、終わる前に追うのを止めた要求の URL) が、
 * WARC の unfinished request のレコード (`reason: evicted`) と食い違わないか。BrowserHive WACZ Profile 1.35.0 は次を定める。
 *
 *   - 配列で必ず在り、コードポイント順に整列し、同じ URL は 1 度
 *   - URL が載るのは、パッケージの WARC が、その URL の unfinished request のレコードで、`reason` が `evicted` で、
 *     `method` が HEAD でなく、`status` を持つなら `method` と `status` が送る本文を持つ応答の物 (1xx・204・205・3xx・304 でない)
 *     で、`endUnobservable` も `bodyOmitted` も持たない物を持つとき、かつそのときに限る —— パッケージがその URL の本文を
 *     全部持つときを除いて。`interruptedUrls` と違い `status` は求めない (追うのを止めた後に、ページが受けたかを言えない)
 *   - 一覧が空でないのに `complete` が `true` なら、archive は自分の欠けを打ち消している
 *
 * 「全部を持つ」の照らしは `browserhive/interrupted-listed` と同じ (`browserhive-unfinished.ts`)。BrowserHive の
 * `test/storage/wacz/completeness-evicted.test.ts` と同じ字で書く。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 1.35.0 より前の archive には `evictedUrls` が無く、追うのを止めた要求の
 * 記録も求められていない (WARC Profile 1.11.0 まで)。browserhive のバージョンではなく WACZ Profile のバージョンで分けるので、規則は
 * 1.35.0 を名乗る archive を出す browserhive より先に出せる。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-evicted
 */
import { ok } from "../../result.js";
import { listIssues, readUnfinished, sendsBody } from "../browserhive-unfinished.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { ValidationRule } from "../domain.js";

const RULE = "browserhive/evicted-listed";

export const browserhiveEvictedListedRule: ValidationRule = {
  name: "browserhive/evicted-listed",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §evictedUrls",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-evicted",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/ja/#completeness-evicted",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 35)) return ok([]);
    const completeness = capture["completeness"];
    if (!isRecord(completeness)) return ok([]);
    if (!Array.isArray(completeness["evictedUrls"])) {
      return ok(listIssues({ rule: RULE, severity: "error", raw: completeness["evictedUrls"], complete: completeness["complete"], expected: new Set(), firstEntry: undefined }));
    }

    const { unfinished, holdsWhole, firstEntry } = await readUnfinished(wacz);
    const expected = new Set<string>();
    for (const { url, fields } of unfinished) {
      if (fields["reason"] !== "evicted") continue;
      // method の無い記録は `browserhive/interrupted-listed` が言う。ここでは載るべきかだけを決める。
      const method = fields["method"] ?? "";
      if (method === "HEAD" || fields["endUnobservable"] !== undefined || fields["bodyOmitted"] !== undefined) continue;
      const status = fields["status"];
      if (status !== undefined && !sendsBody(method, Number(status))) continue;
      if (holdsWhole(url)) continue;
      expected.add(url);
    }
    return ok(listIssues({ rule: RULE, severity: "error", raw: completeness["evictedUrls"], complete: completeness["complete"], expected, firstEntry }));
  },
};
