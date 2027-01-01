/**
 * Rule: browserhive/unrecorded-listed (error · browserhive profile 限定)
 *
 * `completeness.unrecordedUrls` (producer がレスポンスのヘッダ部が届いたのを見たのに、交信のほかを何も記録しなかった
 * 要求の URL。多くは service worker・shared worker など、記録しないブラウザの部分へ届いた物) が、WARC の unfinished
 * request のレコード (`reason: not-recorded`) と食い違わないか。BrowserHive WACZ Profile 1.36.0 は次を定める。
 *
 *   - 配列で必ず在り、コードポイント順に整列し、同じ URL は 1 度
 *   - URL が載るのは、パッケージの WARC が、その URL の unfinished request のレコードで、`reason` が `not-recorded` で、
 *     `method` と `status` が送る本文を持つ応答の物 (HEAD への答えでなく、1xx・204・205・3xx・304 でない) を持つとき、
 *     かつそのときに限る —— パッケージがその URL の本文を全部持つときを除いて
 *   - 一覧が空でないのに `complete` が `true` なら、archive は自分の欠けを打ち消している
 *
 * `endUnobservable`・`bodyOmitted` では外さない: WARC Profile 1.13.0 は、方針が本文を残さないと決めていた要求に
 * `not-recorded` を書かせないので、`bodyOmitted` 付きの記録は在ってはならない物で、在れば一覧に載るべき欠けとして数える。
 * `status` の無い `not-recorded` の記録 (1.13.0 は status を要る) は、本文を送る応答かを言えないので載せない。
 *
 * 記録そのものが 1.13.0 の MUST を破っていれば、記録ごとに言う: `status` が無い (`no-status`)・`target` が無いか値の外
 * (`no-target`)・`bodyOmitted` を持つ (`body-omitted`)・`count` が 1 以上の整数でない (`bad-count`)。
 *
 * 一覧どうしが互いを除くのは要求ごとで、URL ごとではない。同じ URL がほかの一覧 (`uninterceptedUrls` など) にも載る
 * ことは、ここでは言わない。
 *
 * 「全部を持つ」の照らしは `browserhive/interrupted-listed` と同じ (`browserhive-unfinished.ts`)。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 1.36.0 より前の archive には `unrecordedUrls` が無く、`not-recorded`
 * の記録も定められていない (WARC Profile 1.12.0 まで)。browserhive のバージョンではなく WACZ Profile のバージョンで分けるので、規則は
 * 1.36.0 を名乗る archive を出す browserhive より先に出せる。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.36.0/#completeness-unrecorded
 */
import { ok } from "../../result.js";
import { listIssues, readUnfinished, sendsBody } from "../browserhive-unfinished.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/unrecorded-listed";

/** WARC Profile 1.13.0 の `target` の値。 */
const TARGETS: ReadonlySet<string> = new Set(["page", "iframe", "worker", "service_worker", "shared_worker"]);

export const browserhiveUnrecordedListedRule: ValidationRule = {
  name: "browserhive/unrecorded-listed",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §unrecordedUrls",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.36.0/#completeness-unrecorded",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.36.0/ja/#completeness-unrecorded",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 36)) return ok([]);
    const completeness = capture["completeness"];
    if (!isRecord(completeness)) return ok([]);
    if (!Array.isArray(completeness["unrecordedUrls"])) {
      return ok(listIssues({ rule: RULE, severity: "error", raw: completeness["unrecordedUrls"], complete: completeness["complete"], expected: new Set(), firstEntry: undefined }));
    }

    const { unfinished, holdsWhole, firstEntry } = await readUnfinished(wacz);
    const expected = new Set<string>();
    const recordIssues: Issue[] = [];
    for (const { url, fields, entry } of unfinished) {
      if (fields["reason"] !== "not-recorded") continue;
      const bad = (key: string): void => {
        recordIssues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.${key}`, params: { url }, location: { entry } });
      };
      if (fields["status"] === undefined) bad("no-status");
      if (!TARGETS.has(fields["target"] ?? "")) bad("no-target");
      if (fields["bodyOmitted"] !== undefined) bad("body-omitted");
      const count = fields["count"];
      if (count !== undefined && !/^[1-9][0-9]*$/.test(count)) bad("bad-count");
      // method の無い記録は `browserhive/interrupted-listed` が言う。ここでは載るべきかだけを決める。
      const method = fields["method"] ?? "";
      const status = fields["status"];
      if (status === undefined || !sendsBody(method, Number(status))) continue;
      if (holdsWhole(url)) continue;
      expected.add(url);
    }
    return ok(
      listIssues({ rule: RULE, severity: "error", raw: completeness["unrecordedUrls"], complete: completeness["complete"], expected, firstEntry, recordIssues }),
    );
  },
};
