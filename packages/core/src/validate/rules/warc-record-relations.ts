/**
 * Rule: warc/record-relations (warning · browserhive では error · lenient では info)
 *
 * 記録どうしの関わりが、WARC 1.1 の決まりと食い違っていないか。WACZ の中の全部の本を跨いで、
 * `WARC-Record-ID` で記録を引いて見る:
 *
 *   - 同じ `WARC-Record-ID` の記録が 2 つ以上在る（duplicate-id）。§5.2 は ID を「使う間、大域で一意」と定める。
 *     shall の語は無い（欄の定義の記述）が、shall と同じ等級に置く: 重なった ID は、Concurrent-To・Refers-To・
 *     Segment-Origin-ID がどの記録を指すかを決められなくし、記録の ID として役に立たない
 *   - `WARC-Concurrent-To` で結ばれた 2 つの記録の `WARC-Date` が違う（concurrent-date）。§5.4 は「1 つの取り込みで
 *     書く記録は同じ WARC-Date を使う」（shall）、§5.7 は Concurrent-To を同じ取り込みの記録を結ぶ欄と定める。
 *     日時は時刻として比べる（精度の粗い方の粒度で。`…:00Z` と `…:00.000Z` は同じ）。片方が WACZ に無い・読めない
 *     日時なら比べない
 *   - revisit の `WARC-Refers-To-Target-URI`・`WARC-Refers-To-Date` が、`WARC-Refers-To` の指す記録の
 *     `WARC-Target-URI`・`WARC-Date` と違う（refers-to-differs。§6.7.2・§6.7.3 の should）。指す記録が WACZ に
 *     無ければ比べない
 *
 * ID の形・欄の値の形は `warc/field-values`、欄の在る無しは `warc/mandatory-fields`・`warc/fields-by-type`・
 * `warc/revisit` が言う。構造の崩れた記録は見ない。
 *
 * Severity: duplicate-id・concurrent-date は spec で `warning`、browserhive で `error`、lenient で `info`。
 * refers-to-differs は should なので `info`（browserhive で `warning`）。
 *
 * Spec: https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-record-id-mandatory
 */
import { ok } from "../../result.js";
import type { ValidationRule } from "../domain.js";
import { WarcIssueBucket } from "../warc-issue-bucket.js";
import { concurrentIds, fieldValue, recordId, recordsById, recordType, scanWarcFiles, shown, type ScannedRecord } from "../warc11-scan.js";
import { sameWarcInstant, stripAngleBrackets } from "../warc11-values.js";

const RULE = "warc/record-relations";

type Kind = "duplicate-id" | "concurrent-date" | "refers-to-differs";

const where = (record: ScannedRecord): string => `${record.entry} #${String(record.index)}`;

const report = (bucket: WarcIssueBucket, record: ScannedRecord, kind: Kind, params: Record<string, string>): void => {
  bucket.push({
    rule: RULE,
    severity: kind === "refers-to-differs" ? "info" : "warning",
    messageKey: `${RULE}.${kind}`,
    params: { record: String(record.index), ...params },
    location: { entry: record.entry, offset: record.offset },
  });
};

export const warcRecordRelationsRule: ValidationRule = {
  name: "warc/record-relations",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "WARC 1.1 §WARC-Record-ID",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-record-id-mandatory",
      },
    },
    {
      label: "WARC 1.1 §WARC-Date",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-date-mandatory",
      },
    },
    {
      label: "WARC 1.1 §Profile: Identical Payload Digest",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#profile-identical-payload-digest",
      },
    },
  ],
  applicability: {
    severityByProfile: {
      browserhive: {
        "warc/record-relations.duplicate-id": "error",
        "warc/record-relations.concurrent-date": "error",
        "warc/record-relations.refers-to-differs": "warning",
      },
      lenient: {
        "warc/record-relations.duplicate-id": "info",
        "warc/record-relations.concurrent-date": "info",
      },
    },
  },
  run: async (wacz) => {
    const bucket = new WarcIssueBucket();
    const files = await scanWarcFiles(wacz);
    const byId = recordsById(files);

    for (const [id, records] of byId) {
      const [first, ...rest] = records;
      if (first === undefined) continue;
      for (const record of rest) report(bucket, record, "duplicate-id", { id: shown(id), first: where(first) });
    }

    // 同じ組を 2 度言わない（両方の記録が互いを Concurrent-To で指すことがある）。
    const seen = new Set<string>();
    for (const file of files) {
      for (const record of file.records) {
        if (!record.sound) continue;
        const own = recordId(record);
        const date = fieldValue(record, "WARC-Date");
        for (const other of concurrentIds(record)) {
          const target = byId.get(other)?.[0];
          if (target === undefined || target === record || own === undefined) continue;
          const pair = [own, other].sort().join("\u0000");
          if (seen.has(pair)) continue;
          seen.add(pair);
          const otherDate = fieldValue(target, "WARC-Date");
          if (date === undefined || otherDate === undefined) continue;
          if (sameWarcInstant(date, otherDate) === false) {
            report(bucket, record, "concurrent-date", { date: shown(date), other: where(target), otherDate: shown(otherDate) });
          }
        }

        if (recordType(record) !== "revisit") continue;
        const refersTo = fieldValue(record, "WARC-Refers-To");
        const original = refersTo === undefined ? undefined : byId.get(stripAngleBrackets(refersTo))?.[0];
        if (original === undefined) continue;
        const targetUri = fieldValue(record, "WARC-Refers-To-Target-URI");
        const originalUri = fieldValue(original, "WARC-Target-URI");
        if (targetUri !== undefined && originalUri !== undefined && stripAngleBrackets(targetUri) !== stripAngleBrackets(originalUri)) {
          report(bucket, record, "refers-to-differs", {
            field: "WARC-Refers-To-Target-URI",
            value: shown(targetUri),
            other: where(original),
            expected: shown(originalUri),
          });
        }
        const refersDate = fieldValue(record, "WARC-Refers-To-Date");
        const originalDate = fieldValue(original, "WARC-Date");
        if (refersDate !== undefined && originalDate !== undefined && sameWarcInstant(refersDate, originalDate) === false) {
          report(bucket, record, "refers-to-differs", {
            field: "WARC-Refers-To-Date",
            value: shown(refersDate),
            other: where(original),
            expected: shown(originalDate),
          });
        }
      }
    }
    return ok(bucket.drain());
  },
};
