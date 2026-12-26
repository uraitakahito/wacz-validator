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
 *     かつそのときに限る —— パッケージがその URL の本文を全部持つときを除いて。`reason` は問わない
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
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 1.34.0 より前の archive には `interruptedUrls` が無い。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.34.0/#completeness-interrupted
 */
import { ok } from "../../result.js";
import { httpHeader, parseRecord } from "../../wacz/records.js";
import { getHeader } from "../../wacz/warc-header.js";
import { iterateWarcMembers } from "../../wacz/warc-iter.js";
import { fieldRecord, parseWarcFieldsBody } from "../../wacz/named-fields.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/interrupted-listed";

/** 送る本文を持つ応答か。HEAD への答えと、1xx・204・205・3xx (304 を含む) は持たない。 */
const sendsBody = (method: string, status: number): boolean =>
  method !== "HEAD" && status >= 200 && status !== 204 && status !== 205 && (status < 300 || status >= 400);

/** コードポイント順 (`<` は UTF-16 の順だが、URL は ASCII なので同じ結果になる)。 */
const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 本文を持つ response 1 つの、覆いの判定に要る物。 */
interface Held {
  readonly status: number;
  readonly range?: string;
  readonly etag?: string;
}

/** `bytes a-b/N` (N が数) を読む。範囲の無い答えと長さの分からない物は undefined。 */
const parseRange = (value: string): { start: number; end: number; total: number } | undefined => {
  const m = /^\s*bytes\s+(\d+)-(\d+)\/(\d+)\s*$/i.exec(value);
  if (m === null) return undefined;
  const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return start <= end && end < total ? { start, end, total } : undefined;
};

/** その URL の本文を全部持つか (WACZ Profile 1.34.0 の「holds the whole body」)。 */
const holdsWholeBody = (held: readonly Held[]): boolean => {
  if (held.some((r) => r.status === 200)) return true;
  const groups = new Map<string, { total: number; ranges: { start: number; end: number }[] }>();
  for (const r of held) {
    if (r.status !== 206 || r.range === undefined) continue;
    const range = parseRange(r.range);
    if (range === undefined) continue;
    const key = `${String(range.total)} ${r.etag === undefined ? "-" : `+${r.etag}`}`;
    const group = groups.get(key) ?? { total: range.total, ranges: [] };
    group.ranges.push(range);
    groups.set(key, group);
  }
  for (const { total, ranges } of groups.values()) {
    let covered = 0;
    for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
      if (start > covered) break;
      covered = Math.max(covered, end + 1);
    }
    if (covered >= total) return true;
  }
  return false;
};

export const browserhiveInterruptedListedRule: ValidationRule = {
  name: "browserhive/interrupted-listed",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §interruptedUrls",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.34.0/#completeness-interrupted",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.34.0/ja/#completeness-interrupted",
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

    const issues: Issue[] = [];
    const issue = (messageKey: string, params: Record<string, string>, entry: string): void => {
      issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.${messageKey}`, params, location: { entry } });
    };

    const raw = completeness["interruptedUrls"];
    if (!Array.isArray(raw)) {
      issue("missing", {}, "datapackage.json");
      return ok(issues);
    }
    const listed = raw.filter((url): url is string => typeof url === "string");
    if (listed.length > 0 && completeness["complete"] === true) issue("complete-true", {}, "datapackage.json");
    const disorder = listed.findIndex((url, i) => i > 0 && inOrder(listed[i - 1] ?? "", url) >= 0);
    const misplaced = listed[disorder];
    if (misplaced !== undefined) issue("unsorted", { url: misplaced }, "datapackage.json");

    const entries = wacz.warcEntries();
    const [firstEntry] = entries;
    if (firstEntry === undefined) return ok(issues);

    /** request の `WARC-Record-ID` → メソッド。対の response からは `WARC-Concurrent-To` で引く。 */
    const methodById = new Map<string, string>();
    /** request が `WARC-Concurrent-To` で指す response の ID → メソッド (どちらの向きに書いた対でも引けるように)。 */
    const methodByResponse = new Map<string, string>();
    /** body not kept のレコードが指す response の ID。 */
    const notKept = new Set<string>();
    const responses: { id: string; url: string; status: number; concurrentTo?: string; truncated: boolean; range?: string; etag?: string }[] = [];
    const unfinished: { url: string; fields: Record<string, string>; entry: string }[] = [];
    for (const entry of entries) {
      const buf = await wacz.readEntry(entry);
      if (buf === undefined) continue;
      for (const member of iterateWarcMembers(buf, { loose: true })) {
        const record = parseRecord(member.raw);
        if (record === undefined) continue;
        const header = (name: string): string | undefined =>
          getHeader({ headers: record.warc, body: record.body }, name);
        const type = (header("WARC-Type") ?? "").toLowerCase();
        if (type === "request" && record.http !== undefined) {
          const method = record.http.status.split(" ")[0] ?? "";
          const id = header("WARC-Record-ID");
          if (id !== undefined) methodById.set(id, method);
          const pair = header("WARC-Concurrent-To");
          if (pair !== undefined) methodByResponse.set(pair, method);
          continue;
        }
        if (type === "response" && record.http !== undefined) {
          const status = Number(/^HTTP\/\S+\s+(\d{3})/.exec(record.http.status)?.[1] ?? 0);
          const concurrentTo = header("WARC-Concurrent-To");
          const range = httpHeader(record.http, "Content-Range");
          const etag = httpHeader(record.http, "ETag");
          responses.push({
            id: header("WARC-Record-ID") ?? "",
            url: header("WARC-Target-URI") ?? "",
            status,
            truncated: header("WARC-Truncated") !== undefined,
            ...(concurrentTo !== undefined && { concurrentTo }),
            ...(range !== undefined && { range }),
            ...(etag !== undefined && { etag }),
          });
          continue;
        }
        if (type !== "metadata") continue;
        const fields = fieldRecord(parseWarcFieldsBody(record.body).fields);
        if (fields["truncated"] !== undefined) {
          const target = header("WARC-Refers-To");
          if (target !== undefined) notKept.add(target);
        }
        if (fields["incomplete"] !== undefined) unfinished.push({ url: header("WARC-Target-URI") ?? "", fields, entry });
      }
    }

    const heldByUrl = new Map<string, Held[]>();
    for (const r of responses) {
      const method =
        methodByResponse.get(r.id) ?? (r.concurrentTo === undefined ? undefined : methodById.get(r.concurrentTo)) ?? "GET";
      if (r.truncated || notKept.has(r.id) || !sendsBody(method, r.status)) continue;
      const list = heldByUrl.get(r.url) ?? [];
      list.push({ status: r.status, ...(r.range !== undefined && { range: r.range }), ...(r.etag !== undefined && { etag: r.etag }) });
      heldByUrl.set(r.url, list);
    }

    const expected = new Set<string>();
    for (const { url, fields, entry } of unfinished) {
      const method = fields["method"];
      if (method === undefined) {
        issue("no-method", { url }, entry);
        continue;
      }
      const status = fields["status"];
      if (status === undefined || fields["endUnobservable"] !== undefined || fields["bodyOmitted"] !== undefined) continue;
      if (!sendsBody(method, Number(status)) || holdsWholeBody(heldByUrl.get(url) ?? [])) continue;
      expected.add(url);
    }

    const listedSet = new Set(listed);
    for (const url of [...expected].sort(inOrder)) {
      if (!listedSet.has(url)) issue("unlisted", { url }, "datapackage.json");
    }
    for (const url of [...listedSet].sort(inOrder)) {
      if (!expected.has(url)) issue("unrecorded", { url }, firstEntry);
    }
    return ok(issues);
  },
};
