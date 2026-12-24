/**
 * Rule: warc/truncated (warning · browserhive では error · lenient では info)
 *
 * 切り詰めたと分かる response に `WARC-Truncated` が在るか。§6.3.2 は「response が切り詰められたと分かって
 * いるなら、WARC-Truncated で言う」（shall）と言う。記録から分かるのは、HTTP の見出しの `Content-Length` が、
 * 記録に残った本文より長い時（unmarked）。見るのは、Target-URI が http・https の response のうち、次のどれでもない物:
 *
 *   - 状態が 1xx・204・304（本文を送らない応答。`Content-Length` は本文の長さを言わない）
 *   - `Transfer-Encoding` か `Content-Encoding` の在る応答。本文が符号化されたまま残っているかを記録から決められない
 *     （書き手が復号した本文を残し、元の長さの欄を残すと、本文が短く見えることがある）
 *   - 分割した記録（`WARC-Segment-Number` を持つ）。先頭の segment の block は論理記録の一部で、`WARC-Truncated` を
 *     書いてよいのは最後の segment だけ（§7）
 *   - HEAD の要求への応答（本文を送らない）。要求の記録は `WARC-Concurrent-To` を両向きに引いて探す（§5.7 は片方に
 *     だけ在っても両向きと読む）。**要求の記録が見つからない応答も見ない**（方法が分からないので HEAD を除けない）
 *
 * 本文が長い方（`Content-Length` より長い）は切り詰めではないので見ない。BrowserHive の profile では、
 * `browserhive/http-message-length` が長さの食い違いをどちら向きも言う。
 *
 * Severity: shall なので spec で `warning`（再生は残った本文で動く）、browserhive で `error`、lenient で `info`。
 *
 * Spec: https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#http-and-https-schemes
 */
import { ok } from "../../result.js";
import type { ValidationRule } from "../domain.js";
import { WarcIssueBucket } from "../warc-issue-bucket.js";
import { concurrentIds, fieldValue, recordId, recordsById, recordType, scanWarcFiles, type ScannedRecord } from "../warc11-scan.js";
import { stripAngleBrackets } from "../warc11-values.js";

const RULE = "warc/truncated";

/** 本文を送らない状態（RFC 9110 §6.4.1）。 */
const noBody = (status: number): boolean => (status >= 100 && status < 200) || status === 204 || status === 304;

export const warcTruncatedRule: ValidationRule = {
  name: "warc/truncated",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "WARC 1.1 §response 'http' and 'https' schemes",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#http-and-https-schemes",
      },
    },
    {
      label: "WARC 1.1 §WARC-Truncated",
      url: {
        en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#warc-truncated",
      },
    },
  ],
  applicability: {
    severityByProfile: {
      browserhive: { "warc/truncated.unmarked": "error" },
      lenient: { "warc/truncated.unmarked": "info" },
    },
  },
  run: async (wacz) => {
    const bucket = new WarcIssueBucket();
    const files = await scanWarcFiles(wacz);
    const byId = recordsById(files);
    // Concurrent-To を両向きに引く表（ID → 結ばれた記録）。
    const linked = new Map<string, ScannedRecord[]>();
    const link = (id: string, record: ScannedRecord): void => {
      const list = linked.get(id);
      if (list === undefined) linked.set(id, [record]);
      else list.push(record);
    };
    for (const file of files) {
      for (const record of file.records) {
        if (!record.sound) continue;
        const own = recordId(record);
        for (const other of concurrentIds(record)) {
          if (own !== undefined) for (const target of byId.get(other) ?? []) link(own, target);
          link(other, record);
        }
      }
    }

    for (const file of files) {
      for (const record of file.records) {
        const http = record.http;
        if (!record.sound || http === undefined || recordType(record) !== "response") continue;
        if (!/^https?:/i.test(stripAngleBrackets(fieldValue(record, "WARC-Target-URI") ?? ""))) continue;
        if (fieldValue(record, "WARC-Truncated") !== undefined || fieldValue(record, "WARC-Segment-Number") !== undefined) continue;
        if (http.status === undefined || noBody(http.status) || http.transferEncoding || http.contentEncoding) continue;
        if (http.contentLength === undefined || http.contentLength <= http.bodyLength) continue;
        const own = recordId(record);
        const request = (own === undefined ? [] : (linked.get(own) ?? [])).find(
          (other) => recordType(other) === "request" && other.http?.method !== undefined,
        );
        if (request === undefined || request.http?.method === "HEAD") continue;
        bucket.push({
          rule: RULE,
          severity: "warning",
          messageKey: `${RULE}.unmarked`,
          params: { record: String(record.index), declared: String(http.contentLength), actual: String(http.bodyLength) },
          location: { entry: record.entry, offset: record.offset },
        });
      }
    }
    return ok(bucket.drain());
  },
};
