/**
 * Rule: warc/block-digest (warning · 計算できない algorithm は info)
 *
 * `WARC-Block-Digest` の値が、記録の block 全体の digest と同じか。WARC 1.1 の §5.8 は、この欄を
 * 「block 全体に掛けた digest の algorithm の名と、計算した値」と定める。どの type の記録でも在って
 * よく、分割した記録の segment も、その記録の block の digest を持つ（§7 は segment ごとの
 * Block-Digest を認める）。だから payload と違い、どの記録も自分の block と照らせる。
 *
 * 照らし方は `warc/payload-digest` と同じ（`wacz/digest.ts` の `checkLabelledDigest`）: Node の crypto で
 * 計算できる algorithm をみな照らし、値は Base16 と Base32 のどちらでも読む。計算できない algorithm
 * （XXH3・BLAKE3 など）は、照らしていないことを info で告げる。`algorithm:value` の形でない値は見ない（形の崩れは
 * `warc/field-values` が言う）。
 *
 * 照らすのは走査（`warc11-scan.ts`）で、記録を読んだ時に 1 度だけ。block の bytes は持たず、結果だけを
 * 持つ。構造の崩れた記録（`warc/record-structure` が言う）は block の範囲を信じられないので照らさない。
 * 圧縮していない本と、1 つの gzip の member に記録がいくつも在る本も照らす（走査が Content-Length で
 * 記録を区切るため）。
 *
 * BrowserHive の profile では、`browserhive/redacted-records`・`browserhive/screenshots`・
 * `browserhive/snapshots` も、その rule が見る記録の Block-Digest を照らす。同じ記録の不一致を 2 本が
 * 言うことがある（向こうは「その記録の約束」として、こちらは WARC 1.1 として）。
 *
 * Severity: `warning`（どの profile でも）。`warc/payload-digest` に揃える —— replay は digest を照らし直さないので、
 * 不一致は再生を壊さない。ただ、書いた後に記録のバイトが変わった印で、ほとんど壊れている。
 *
 * Spec: https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-block-digest
 */
import { ok } from "../../result.js";
import type { ValidationRule } from "../domain.js";
import { WarcIssueBucket } from "../warc-issue-bucket.js";
import { recordType, scanWarcFiles, shown } from "../warc11-scan.js";

const RULE = "warc/block-digest";

export const warcBlockDigestRule: ValidationRule = {
  name: "warc/block-digest",
  descriptionKey: `${RULE}.desc`,
  conformance: "SHOULD",
  docs: [
    {
      label: "WARC 1.1 §WARC-Block-Digest",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-block-digest",
      },
    },
  ],
  run: async (wacz) => {
    const bucket = new WarcIssueBucket();
    for (const file of await scanWarcFiles(wacz)) {
      for (const record of file.records) {
        const digest = record.blockDigest;
        // `algorithm:value` の形でない値は `warc/field-values` が言う。
        if (digest === undefined || digest.declared.indexOf(":") <= 0) continue;
        const location = { entry: record.entry, offset: record.offset };
        const type = recordType(record) ?? "unknown";
        if (digest.verdict.kind === "unverified") {
          bucket.push({
            rule: RULE,
            severity: "info",
            messageKey: `${RULE}.unverified-algorithm`,
            params: { record: String(record.index), algo: shown(digest.verdict.algorithm) },
            location,
          });
        } else if (digest.verdict.kind === "different") {
          bucket.push({
            rule: RULE,
            severity: "warning",
            messageKey: `${RULE}.mismatch`,
            params: { record: String(record.index), type },
            location,
            details: { recordType: type, expected: digest.declared, actual: digest.verdict.computed, blockBytes: record.blockLength },
          });
        }
      }
    }
    return ok(bucket.drain());
  },
};
