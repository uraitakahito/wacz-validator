/**
 * Rule: warc/payload-digest
 *
 * `WARC-Payload-Digest` header は record の payload bytes に対する
 * digest と一致する必要がある。"Payload" は WARC 1.1 の §6 が
 * record type ごとに定める:
 *
 *   - response / request:  HTTP entity body (内側の `\r\n\r\n` 区切り
 *                          の後の bytes)
 *   - resource / conversion: record block をそのまま
 *   - revisit:             ここでは意図的にチェックしない — revisit
 *                          record は他 record の digest を再記述する
 *                          だけで自身に payload を持たないため、
 *                          local な sha が当てはまらない
 *   - warcinfo / metadata: payload の定義が無い。§5.9 はこの記録に
 *                          `WARC-Payload-Digest` を書くこと自体を禁じる
 *                          ので、照らさない (書いてあることは
 *                          `warc/fields-by-type` が言う)
 *   - 分割した記録:        `WARC-Segment-Number` を持つ先頭と continuation
 *                          の digest は、論理記録全体の payload のもの
 *                          (§5.9・§7)。1 つの segment の block とは合わない
 *                          ので照らさず、照らしていないことを info
 *                          (`segment-not-verified`) で告げる
 *
 * 照らす algorithm は sha256 だけでなく、Node の crypto で計算できる物
 * (md5・sha1・sha224・sha384・sha512・sha512/224・sha512/256・sha3・blake2。
 * 注釈 recommendation #80 の表) をみな照らす。label は小文字にし、互換の
 * label (`sha-1:` など) は読み替える (#80 の読む側の勧め)。Webrecorder は
 * sha1 で書く。sha256 だけを照らしていたころ (v0.57.0 まで) は、sha1 の
 * 記録ごとに「照らしていない」の info を出し、www-talk の見本で 14,996 件に
 * なった。計算できない algorithm (XXH3・BLAKE3 など) だけを info で告げ、
 * 同じ本の同じ message は `WarcIssueBucket` で 4 件に丸める。
 *
 * 照らすのは走査 (`warc11-scan.ts`) で、記録を読んだ時に 1 度だけ。走査は
 * gzip の member でなく Content-Length で記録を区切るので、圧縮していない本と、
 * 1 つの member に入った 2 つ目からの記録も照らす (v0.58.0 までは gzip の
 * member ごとに頭の 1 記録だけを読み、圧縮していない本は読まなかった。member に
 * 記録が 2 つ在ると、1 つ目の本文に 2 つ目まで含めて照らし、誤って「不一致」と
 * 言った)。payload の bytes は持たず、結果と、合わない時の頭 256 バイトの hex
 * だけを持つ。構造の崩れた記録 (`warc/record-structure` が error で言う) は
 * payload の範囲を信じられないので照らさない。gzip を解けなくなった所から先は
 * `warc/members-independent` が言う。
 *
 * digest の値は Base32 (RFC 4648、uppercase、padding なし) と Base16
 * (16 進) のどちらでも読む。WARC 1.1 は書き方を決めておらず、注釈
 * (recommendation #80) は Base32 を大文字・Base16 を小文字で書き、読む側は
 * 大小と padding を揃えて読むことを勧める。Webrecorder は Base32、Scoop は
 * Base16 で書く (Base32 とだけ比べていたころは、Scoop の正しい digest を全部
 * 「不一致」と言っていた)。BrowserHive は v33.0.0 (WARC Profile 1.8.0) まで
 * padding なしの Base32、v34.0.0 (WARC Profile 1.9.0) から小文字の Base16 で
 * 書く。どちらのバージョンの WACZ も読めるよう、両方を読む。照らし方は
 * `wacz/digest.ts` の `checkLabelledDigest` (`warc/block-digest` と共有)。
 *
 * Severity: `warning`。replay ツールは lookup 時に digest を再検証
 * しないのが普通なので、不一致はユーザ可視な挙動を壊さない — ただし
 * producer が response を記録した後で WARC bytes が変更された
 * シグナルにはなり、ほぼ常に corruption。
 */
import { ok } from "../../result.js";
import { checkLabelledDigest } from "../../wacz/digest.js";
import type { ValidationRule } from "../domain.js";
import { WarcIssueBucket } from "../warc-issue-bucket.js";
import { recordType, scanWarcFiles } from "../warc11-scan.js";

const RULE = "warc/payload-digest";

export const warcPayloadDigestRule: ValidationRule = {
  name: "warc/payload-digest",
  descriptionKey: "warc/payload-digest.desc",
  conformance: "SHOULD",
  docs: [
      {
        label: "WARC 1.1 §WARC-Payload-Digest",
        url: {
          en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-payload-digest",
        },
      },
  ],

  run: async (wacz) => {
    // 1 本も無ければ、不在は resource-hashes が cover する。同じ本の同じ message は 4 件に丸める。
    const issues = new WarcIssueBucket();
    for (const file of await scanWarcFiles(wacz)) {
      for (const record of file.records) {
        const digest = record.payloadDigest;
        if (digest === undefined) continue;
        const type = recordType(record) ?? "";
        // 記録の番号（本の中で何番目か）。v0.58.0 までは gzip の member の番号で、1 member に 1 記録なら同じ。
        const memberIdx = String(record.index);
        const location = { entry: record.entry, offset: record.offset };
        const { check } = digest;
        switch (check.kind) {
          case "same":
            break;
          case "segment":
            issues.push({
              rule: RULE,
              severity: "info",
              messageKey: `${RULE}.segment-not-verified`,
              params: { memberIdx },
              location,
              details: { recordType: type, declared: digest.declared },
            });
            break;
          case "unverified":
            // 計算できない algorithm は spec で許容される。不一致ではなく照らしていないのだと分かるよう、info で告げる。
            issues.push({
              rule: RULE,
              severity: "info",
              messageKey: `${RULE}.unverified-algorithm`,
              params: { memberIdx, algo: check.algorithm },
              location,
              details: { recordType: type, declared: digest.declared },
            });
            break;
          case "no-http-body":
            issues.push({
              rule: RULE,
              severity: "warning",
              messageKey: `${RULE}.no-http-body`,
              params: { memberIdx, recordType: type || "unknown" },
              location,
              details: { recordType: type, declared: digest.declared },
            });
            break;
          case "different":
            issues.push({
              rule: RULE,
              severity: "warning",
              messageKey: `${RULE}.mismatch`,
              params: { memberIdx },
              location,
              details: {
                recordType: type,
                expected: digest.declared,
                actual: check.computed,
                payloadBytes: check.payloadBytes,
                // payload 先頭 256 bytes の hex dump — operator が record の運ぶはずのリソース (HTML? image? 全ゼロ
                // pad?) として妥当に見えるかを目視確認できる。TUI 側の hex viewer がこの field を消費する。
                ...(check.hexPreview !== undefined && { hexPreview: check.hexPreview }),
              },
            });
            break;
        }
      }
    }
    return ok(issues.drain());
  },
};

/**
 * 宣言された sha256 の値（`sha256:` の後ろ）が payload の digest と同じか。Base16（64 桁の 16 進）
 * なら 16 進で、それ以外は Base32 で比べる（大小と末尾の padding は揃える）。不一致のときに見せる
 * 計算値は、宣言と同じ書き方にする。browserhive の規則（redacted-records・screenshots）が使う。
 */
export const compareSha256 = (declaredValue: string, payload: Buffer): { same: boolean; computed: string } => {
  const verdict = checkLabelledDigest(`sha256:${declaredValue}`, payload);
  if (verdict.kind === "different") return { same: false, computed: verdict.computed };
  return { same: true, computed: `sha256:${declaredValue}` };
};
