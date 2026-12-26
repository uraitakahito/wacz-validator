/**
 * unfinished request のレコード（BrowserHive WARC Profile の `incomplete` を持つ metadata）と、completeness の一覧を
 * 照らすための共有部分。
 *
 * 2 つの rule が同じものを読む —— 見出しがページに届いたのに途中で終わった応答（`browserhive/interrupted-listed`）と、
 * producer が追うのを止めた要求（`browserhive/evicted-listed`）。どちらも、WARC の unfinished request のレコードから
 * 載るべき URL を組み、archive がその URL の本文を全部持つときは外し、`completeness` の一覧と両向きで照らす。
 * 読み取りと「全部を持つ」の照らしと一覧の形の検査をここに集め、rule 側は「どの記録が載るべきか」だけを持つ。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-interrupted
 *       https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/#completeness-evicted
 */
import { httpHeader, parseRecord } from "../wacz/records.js";
import type { WaczReader } from "../wacz/reader.js";
import { getHeader } from "../wacz/warc-header.js";
import { iterateWarcMembers } from "../wacz/warc-iter.js";
import { fieldRecord, parseWarcFieldsBody } from "../wacz/named-fields.js";
import type { Issue } from "./domain.js";

/** 送る本文を持つ応答か。HEAD への答えと、1xx・204・205・3xx (304 を含む) は持たない。 */
export const sendsBody = (method: string, status: number): boolean =>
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

/** その URL の本文を全部持つか (WACZ Profile の「holds the whole body」)。 */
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

/** unfinished request のレコード 1 つ。`fields` は本文の欄 (名前のまま)。 */
export interface UnfinishedRecord {
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly entry: string;
}

/** archive の WARC から読んだ、照らしに要る物。 */
export interface UnfinishedArchive {
  /** unfinished request のレコード。読んだ順。 */
  readonly unfinished: readonly UnfinishedRecord[];
  /** その URL の本文を archive が全部持つか。 */
  readonly holdsWhole: (url: string) => boolean;
  /** 最初の WARC の名。一覧にだけ在る URL の食い違いの場所。WARC が無ければ undefined。 */
  readonly firstEntry: string | undefined;
}

/** archive の WARC を 1 度読み、unfinished request のレコードと、URL ごとの本文を持つ response を集める。 */
export const readUnfinished = async (wacz: WaczReader): Promise<UnfinishedArchive> => {
  const entries = wacz.warcEntries();
  /** request の `WARC-Record-ID` → メソッド。対の response からは `WARC-Concurrent-To` で引く。 */
  const methodById = new Map<string, string>();
  /** request が `WARC-Concurrent-To` で指す response の ID → メソッド (どちらの向きに書いた対でも引けるように)。 */
  const methodByResponse = new Map<string, string>();
  /** body not kept のレコードが指す response の ID。 */
  const notKept = new Set<string>();
  const responses: { id: string; url: string; status: number; concurrentTo?: string; truncated: boolean; range?: string; etag?: string }[] = [];
  const unfinished: UnfinishedRecord[] = [];
  for (const entry of entries) {
    const buf = await wacz.readEntry(entry);
    if (buf === undefined) continue;
    for (const member of iterateWarcMembers(buf, { loose: true })) {
      const record = parseRecord(member.raw);
      if (record === undefined) continue;
      const header = (name: string): string | undefined => getHeader({ headers: record.warc, body: record.body }, name);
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
  return { unfinished, holdsWhole: (url) => holdsWholeBody(heldByUrl.get(url) ?? []), firstEntry: entries[0] };
};

/**
 * `completeness` の URL の一覧 1 つを、載るべき URL の集まりと照らす。一覧が配列でなければ `missing` だけを言う。
 * 空でないのに `complete` が `true`・整列していない (同じ URL の 2 度目も)・載るべきなのに無い・載るべきでないのに在る、を言う。
 * `recordIssues` (レコードそのものの食い違い) は、一覧の形の後・一覧と記録の照らしの前に並べる。WARC が無ければ、
 * 一覧の形のほかは言わない。`severity` は呼ぶ rule が書く (docs の rule の表は、rule の file の `severity:` の字を読む)。
 */
export const listIssues = (input: {
  readonly rule: string;
  readonly severity: Issue["severity"];
  readonly raw: unknown;
  readonly complete: unknown;
  readonly expected: ReadonlySet<string>;
  readonly firstEntry: string | undefined;
  readonly recordIssues?: readonly Issue[];
}): Issue[] => {
  const issues: Issue[] = [];
  const issue = (messageKey: string, params: Record<string, string>, entry: string): void => {
    issues.push({ rule: input.rule, severity: input.severity, messageKey: `${input.rule}.${messageKey}`, params, location: { entry } });
  };
  if (!Array.isArray(input.raw)) {
    issue("missing", {}, "datapackage.json");
    return issues;
  }
  const listed = input.raw.filter((url): url is string => typeof url === "string");
  if (listed.length > 0 && input.complete === true) issue("complete-true", {}, "datapackage.json");
  const disorder = listed.findIndex((url, i) => i > 0 && inOrder(listed[i - 1] ?? "", url) >= 0);
  const misplaced = listed[disorder];
  if (misplaced !== undefined) issue("unsorted", { url: misplaced }, "datapackage.json");
  if (input.firstEntry === undefined) return issues;
  issues.push(...(input.recordIssues ?? []));
  const listedSet = new Set(listed);
  for (const url of [...input.expected].sort(inOrder)) {
    if (!listedSet.has(url)) issue("unlisted", { url }, "datapackage.json");
  }
  for (const url of [...listedSet].sort(inOrder)) {
    if (!input.expected.has(url)) issue("unrecorded", { url }, input.firstEntry);
  }
  return issues;
};
