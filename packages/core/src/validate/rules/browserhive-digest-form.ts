/**
 * Rule: browserhive/digest-form (error · browserhive profile 限定)
 *
 * `WARC-Block-Digest`・`WARC-Payload-Digest` の値が、`sha256:` に SHA-256 の digest を小文字の 16 進数字 64 字で
 * 書いた物か。BrowserHive WARC Profile 1.9.0 の Digests が、どの記録のどちらの欄にも定める。読み手が、値の書き方を
 * 推さずに、自分で計算した digest と比べられるようにするため（埋めない base32 は、読み手によって全部落とされる）。
 *
 * 見るのは形だけ。値が payload と合うかは `warc/payload-digest` が言う（16 進も base32 も読む）。だから
 * payload の無い記録（warcinfo・metadata）・revisit・分割した記録の欄も、ここでは見る。
 *
 * **同じ欄が 2 つある記録は、どちらの値も見る。** ほかの規則は `getHeader` のとおり後ろの値で見るが、節は
 * 「every … field」と欄ごとに決めるので、前の値だけが外れていても言う。値の後ろの空白は落としてから見る
 * （`parseWarcRecord` は前の空白だけを落とす）。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 見るのは、先頭の warcinfo が BrowserHive WARC Profile の 1.9.0 以上を
 * 名乗る本だけ。1.8.0 までは書き方を決めておらず、BrowserHive はそのバージョンの本に埋めない base32 で書いた。名乗りが無いか
 * 読めない本も見ない（`browserhive/warcinfo-declares-profile` が言う）。
 *
 * Spec: https://uraitakahito.github.io/browserhive-warc-spec/1.9.0/#digests
 */
import { ok } from "../../result.js";
import { getHeader, parseWarcRecord } from "../../wacz/warc-header.js";
import { iterateWarcMembers } from "../../wacz/warc-iter.js";
import { DIGEST_PATTERN, warcinfoDeclaresAtLeast } from "../browserhive-storage.js";
import type { ValidationRule } from "../domain.js";
import { WarcIssueBucket } from "../warc-issue-bucket.js";
import { shown } from "../warc11-scan.js";

const RULE = "browserhive/digest-form";

/** 形を見る欄。小文字で比べる。 */
const DIGEST_FIELDS = new Set(["warc-block-digest", "warc-payload-digest"]);

export const browserhiveDigestFormRule: ValidationRule = {
  name: "browserhive/digest-form",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WARC Profile §Digests",
      url: {
        en: "https://uraitakahito.github.io/browserhive-warc-spec/1.9.0/#digests",
        ja: "https://uraitakahito.github.io/browserhive-warc-spec/1.9.0/ja/#digests",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
  },
  run: async (wacz) => {
    const bucket = new WarcIssueBucket();
    for (const entry of wacz.warcEntries()) {
      const buf = await wacz.readEntry(entry);
      if (buf === undefined) continue;
      let first = true;
      for (const member of iterateWarcMembers(buf, { loose: true })) {
        const record = parseWarcRecord(member.raw);
        if (first && (record === null || !warcinfoDeclaresAtLeast(record, 1, 9))) break;
        first = false;
        if (record === null) continue;
        for (const { name, value } of record.headers) {
          if (!DIGEST_FIELDS.has(name.toLowerCase())) continue;
          const trimmed = value.trim();
          if (DIGEST_PATTERN.test(trimmed)) continue;
          bucket.push({
            rule: RULE,
            severity: "error",
            messageKey: `${RULE}.form`,
            params: {
              field: name,
              value: shown(trimmed),
              type: (getHeader(record, "WARC-Type") ?? "").toLowerCase() || "?",
              url: shown(getHeader(record, "WARC-Target-URI") ?? "-"),
            },
            location: { entry, offset: member.offset },
          });
        }
      }
    }
    return ok(bucket.drain());
  },
};
