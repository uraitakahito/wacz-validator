/**
 * WARC 1.1 の rule（`warc/record-structure` ほか）が共有する、WACZ の中の WARC の走査。
 *
 * 7 本の rule は同じ記録を見る。engine は rule を並べて走らせ（`Promise.all`）、
 * `WaczReader.readEntry` は呼ぶたびに entry を展開し直す（HTTP なら取り直す）ので、rule ごとに
 * 読むと同じ本を 7 回展開することになる。ここで reader ごとに 1 度だけ読み、記録の見出しと
 * 構造の診断だけを覚える。block の中身は持たない（どの rule も長さしか使わない）。`WARC-Block-Digest` は
 * 読んだ時に block と照らし、結果だけを持つ（`warc/block-digest` が読む）。`WARC-Payload-Digest` も payload と照らし、
 * 結果と、合わない時の payload の頭 256 バイトの hex だけを持つ（`warc/payload-digest` が読む）。response・request は、HTTP の見出しの
 * 要約（状態・方法・長さの欄）だけを持つ（`warc/truncated` が読む）。warcinfo だけは、
 * 本文を欄に読んだ結果（文字列）を持つ（報告の `warcinfo` の欄のため。`describe/warcinfo.ts`）。
 * 本文の Buffer は展開した本全体を指すので、持つと本を丸ごと抱えることになる。
 *
 * 圧縮した本は gzip の member を順に解き（`warc/members-independent` と同じ iterator を寛容に
 * 使う。解けない member から先は、その rule が言う）、member の中を記録に区切る。圧縮して
 * いない本は、本全体を記録に区切る。どちらを使うかは名前でなく中身の頭で決める（名前と
 * 中身の食い違いは `warc/extension-gzip-match` が言う）。
 */
import type { WaczReader } from "../wacz/reader.js";
import type { WarcHeader } from "../wacz/warc-header.js";
import { iterateWarcMembers } from "../wacz/warc-iter.js";
import { formatHexLines } from "../render/hex.js";
import { ISSUES_PER_MESSAGE } from "./warc-issue-bucket.js";
import { checkLabelledDigest, unverifiedAlgorithm, type DigestVerdict } from "../wacz/digest.js";
import { parseWarcFieldsBody, type NamedFields } from "../wacz/named-fields.js";
import { inspectWarcRecords, type InspectedWarcRecord, type WarcStructureProblem } from "../wacz/warc-records.js";
import { stripAngleBrackets } from "./warc11-values.js";

export interface ScannedRecord {
  /** `archive/` の中の本の名（ZIP の entry 名）。 */
  entry: string;
  /** 本の中で何番目の記録か（1 始まり）。message の「記録 #N」。 */
  index: number;
  /** 圧縮した本では member の先頭、圧縮していない本では記録の先頭のバイト位置。 */
  offset: number;
  /** バージョンの行に書かれた番号（`"1.1"` など）。 */
  version?: string;
  /** 見出しの欄。記録として読めなかった（バージョンの行や空行が無い）ときは空。 */
  headers: readonly WarcHeader[];
  /** block の長さ（見つかった実体）。 */
  blockLength: number;
  problems: readonly WarcStructureProblem[];
  /** 構造の問題が無いか、あっても欄を信じてよいもの（バージョン・折り返し）だけ。欄の rule はこれだけを見る。 */
  sound: boolean;
  /**
   * warcinfo の本文を欄に読んだ結果。構造が健全で、`Content-Type` が `application/warc-fields` で、
   * 本文が {@link WARCINFO_FIELDS_MAX} 以下の warcinfo だけが持つ。
   */
  warcinfoFields?: NamedFields;
  /**
   * `WARC-Block-Digest`（繰り返されていれば最後の値）を block と照らした結果。構造が健全で、欄の在る
   * 記録だけが持つ。block の bytes は持たない。
   */
  blockDigest?: { declared: string; verdict: DigestVerdict };
  /** response・request の block の HTTP の見出しの要約。構造が健全で、見出しの終わり（CRLF CRLF）が在る記録だけ。 */
  http?: HttpSummary;
  /**
   * `WARC-Payload-Digest`（繰り返されていれば最後の値）を payload と照らした結果。構造が健全で、欄が在り、payload を
   * 照らす type（warcinfo・metadata・revisit でない）の記録だけが持つ。payload の bytes は持たない。
   */
  payloadDigest?: { declared: string; check: PayloadDigestCheck };
}

/** `WARC-Payload-Digest` を照らした結果。 */
export type PayloadDigestCheck =
  | { kind: "same" }
  /**
   * `computed` は宣言と同じ書き方。`hexPreview` は payload の頭 256 バイト（TUI の hex の表示）。同じ本の 4 件目より後の
   * 不一致は持たない（`WarcIssueBucket` が 4 件に丸めて捨てる）。
   */
  | { kind: "different"; computed: string; payloadBytes: number; hexPreview?: string[] }
  /** 計算できない algorithm（`algorithm` は書かれた label）。 */
  | { kind: "unverified"; algorithm: string }
  /** HTTP の見出しの終わり（CRLF CRLF）が無く、entity-body を切り出せない。 */
  | { kind: "no-http-body" }
  /** 分割した記録。digest は論理記録の payload のもので、1 つの segment とは合わない（§5.9・§7）。 */
  | { kind: "segment" };

/** HTTP のメッセージの見出しの要約。同じ名の欄が 2 つあれば後ろの値（`getHeader` と同じ）。 */
export interface HttpSummary {
  /** 応答の状態（`HTTP/1.1 200 OK` の 200）。読めなければ無い。 */
  status?: number;
  /** 要求の方法（`GET / HTTP/1.1` の GET）。読めなければ無い。 */
  method?: string;
  /** `Content-Length` の値。無い・数でなければ無い。 */
  contentLength?: number;
  transferEncoding: boolean;
  contentEncoding: boolean;
  /** 見出しの後の本文の長さ（バイト）。 */
  bodyLength: number;
}

export interface ScannedFile {
  entry: string;
  records: readonly ScannedRecord[];
}

const isGzip = (buf: Buffer): boolean => buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;

/** warcinfo の本文を欄に読むのは、この大きさまで。走査の結果は、記録の分だけメモリに残る。 */
export const WARCINFO_FIELDS_MAX = 64 * 1024;

const lastHeader = (record: InspectedWarcRecord, name: string): string | undefined =>
  record.record?.headers.filter((h) => h.name.toLowerCase() === name).at(-1)?.value;

/** `Content-Type` が `application/warc-fields` か（引数と大文字小文字は見ない）。 */
const isWarcFields = (contentType: string | undefined): boolean =>
  contentType?.split(";")[0]?.trim().toLowerCase() === "application/warc-fields";

const warcinfoFieldsOf = (one: InspectedWarcRecord): NamedFields | undefined => {
  if (!one.sound || one.record === null) return undefined;
  if (lastHeader(one, "warc-type")?.toLowerCase() !== "warcinfo") return undefined;
  if (!isWarcFields(lastHeader(one, "content-type"))) return undefined;
  if (one.record.body.length > WARCINFO_FIELDS_MAX) return undefined;
  return parseWarcFieldsBody(one.record.body);
};

const blockDigestOf = (one: InspectedWarcRecord): ScannedRecord["blockDigest"] => {
  if (!one.sound || one.record === null) return undefined;
  const declared = lastHeader(one, "warc-block-digest");
  if (declared === undefined) return undefined;
  return { declared, verdict: checkLabelledDigest(declared, one.record.body) };
};

/** 見出しを読むのは、block の頭からこの大きさまで。 */
const HTTP_HEAD_MAX = 64 * 1024;
const HEAD_END = Buffer.from("\r\n\r\n");

const httpSummaryOf = (one: InspectedWarcRecord): HttpSummary | undefined => {
  if (!one.sound || one.record === null) return undefined;
  const type = lastHeader(one, "warc-type")?.toLowerCase();
  if (type !== "response" && type !== "request") return undefined;
  const body = one.record.body;
  const end = body.subarray(0, HTTP_HEAD_MAX).indexOf(HEAD_END);
  if (end === -1) return undefined;
  const [first = "", ...lines] = body.subarray(0, end).toString("latin1").split("\r\n");
  const fields = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const status = /^HTTP\/\d(?:\.\d)? (\d{3})(?: |$)/.exec(first)?.[1];
  const method = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+) \S+ HTTP\/\d(?:\.\d)?$/.exec(first)?.[1];
  const length = fields.get("content-length");
  return {
    ...(status !== undefined && { status: Number(status) }),
    ...(method !== undefined && { method }),
    ...(length !== undefined && /^\d+$/.test(length) && { contentLength: Number(length) }),
    transferEncoding: fields.has("transfer-encoding"),
    contentEncoding: fields.has("content-encoding"),
    bodyLength: body.length - end - HEAD_END.length,
  };
};

/** payload を照らさない type。revisit は他の記録の payload、warcinfo と metadata は payload を持たない（§5.9）。 */
const PAYLOAD_NOT_CHECKED = new Set(["revisit", "warcinfo", "metadata"]);
/** block をそのまま payload とする type（§6.4・§6.8）。ほかは HTTP の entity-body。 */
const PAYLOAD_IS_BLOCK = new Set(["resource", "conversion"]);

const payloadDigestOf = (one: InspectedWarcRecord, withPreview: boolean): ScannedRecord["payloadDigest"] => {
  if (!one.sound || one.record === null) return undefined;
  const declared = lastHeader(one, "warc-payload-digest");
  if (declared === undefined) return undefined;
  const type = lastHeader(one, "warc-type")?.toLowerCase() ?? "";
  if (PAYLOAD_NOT_CHECKED.has(type)) return undefined;
  if (type === "continuation" || lastHeader(one, "warc-segment-number") !== undefined) return { declared, check: { kind: "segment" } };
  const algorithm = unverifiedAlgorithm(declared);
  if (algorithm !== undefined) return { declared, check: { kind: "unverified", algorithm } };
  const body = one.record.body;
  let payload: Buffer;
  if (PAYLOAD_IS_BLOCK.has(type)) payload = body;
  else {
    const end = body.indexOf(HEAD_END);
    if (end === -1) return { declared, check: { kind: "no-http-body" } };
    payload = body.subarray(end + HEAD_END.length);
  }
  const verdict = checkLabelledDigest(declared, payload);
  if (verdict.kind !== "different") return { declared, check: { kind: "same" } };
  return {
    declared,
    check: {
      kind: "different",
      computed: verdict.computed,
      payloadBytes: payload.byteLength,
      ...(withPreview && { hexPreview: formatHexLines(payload) }),
    },
  };
};

/** 1 冊の本を記録に区切って検める。試験から直接呼ぶために export する。 */
export const scanWarcFile = (entry: string, buf: Buffer): ScannedRecord[] => {
  // 本の中の payload の不一致の数。hex を持つのは、規則が出す 4 件の分だけ。
  let mismatches = 0;
  const records: ScannedRecord[] = [];
  const add = (raw: Buffer, base: number | undefined): void => {
    for (const one of inspectWarcRecords(raw)) {
      const warcinfoFields = warcinfoFieldsOf(one);
      const blockDigest = blockDigestOf(one);
      const http = httpSummaryOf(one);
      const payloadDigest = payloadDigestOf(one, mismatches < ISSUES_PER_MESSAGE);
      if (payloadDigest?.check.kind === "different") mismatches += 1;
      records.push({
        entry,
        index: records.length + 1,
        offset: base ?? one.start,
        ...(one.version !== undefined && { version: one.version }),
        headers: one.record?.headers ?? [],
        blockLength: one.record?.body.length ?? 0,
        problems: one.problems,
        sound: one.sound,
        ...(warcinfoFields !== undefined && { warcinfoFields }),
        ...(blockDigest !== undefined && { blockDigest }),
        ...(http !== undefined && { http }),
        ...(payloadDigest !== undefined && { payloadDigest }),
      });
    }
  };
  if (isGzip(buf)) {
    for (const member of iterateWarcMembers(buf, { loose: true })) add(member.raw, member.offset);
  } else {
    add(buf, undefined);
  }
  return records;
};

const scans = new WeakMap<WaczReader, Promise<ScannedFile[]>>();

const scanAll = async (wacz: WaczReader): Promise<ScannedFile[]> => {
  const files: ScannedFile[] = [];
  for (const entry of wacz.warcEntries()) {
    const buf = await wacz.readEntry(entry);
    if (buf === undefined) continue;
    files.push({ entry, records: scanWarcFile(entry, buf) });
  }
  return files;
};

/** WACZ の中の WARC を全部走査する。同じ reader には同じ結果を返す（1 度しか読まない）。 */
export const scanWarcFiles = (wacz: WaczReader): Promise<ScannedFile[]> => {
  let scan = scans.get(wacz);
  if (scan === undefined) {
    scan = scanAll(wacz);
    scans.set(wacz, scan);
  }
  return scan;
};

/** 欄の値を、書かれた順に全部（名の大小は無視）。 */
export const fieldValues = (record: ScannedRecord, name: string): string[] => {
  const lowered = name.toLowerCase();
  return record.headers.filter((h) => h.name.toLowerCase() === lowered).map((h) => h.value);
};

/** 欄の値。繰り返されていれば最後の値（`getHeader` と同じ。繰り返しは `warc/fields-by-type` が言う）。 */
export const fieldValue = (record: ScannedRecord, name: string): string | undefined => fieldValues(record, name).at(-1);

/** `WARC-Type` を小文字で。無ければ `undefined`。 */
export const recordType = (record: ScannedRecord): string | undefined => fieldValue(record, "WARC-Type")?.toLowerCase();

/** message に載せる値。長い値は切る（URI や壊れた行がそのまま報告を埋めないように）。 */
export const shown = (value: string): string => (value.length > 80 ? `${value.slice(0, 77)}...` : value);

/**
 * 構造の健全な記録を `WARC-Record-ID`（`<>` を外した物）で引く表。同じ ID の記録がいくつもあれば、読んだ順に
 * みな並べる（重なりは `warc/record-relations` が言う）。
 */
export const recordsById = (files: readonly ScannedFile[]): Map<string, ScannedRecord[]> => {
  const byId = new Map<string, ScannedRecord[]>();
  for (const file of files) {
    for (const record of file.records) {
      if (!record.sound) continue;
      const id = fieldValue(record, "WARC-Record-ID");
      if (id === undefined) continue;
      const key = stripAngleBrackets(id);
      // 今の配列に足す（写し直すと、同じ ID の記録が多い本で 2 乗に重くなる。重なりは duplicate-id が見つけたい物）。
      const list = byId.get(key);
      if (list === undefined) byId.set(key, [record]);
      else list.push(record);
    }
  }
  return byId;
};

/** 記録の `WARC-Concurrent-To` の指す ID（`<>` を外した物）。 */
export const concurrentIds = (record: ScannedRecord): string[] => fieldValues(record, "WARC-Concurrent-To").map(stripAngleBrackets);

/** 記録の ID（`<>` を外した物）。無ければ `undefined`。 */
export const recordId = (record: ScannedRecord): string | undefined => {
  const id = fieldValue(record, "WARC-Record-ID");
  return id === undefined ? undefined : stripAngleBrackets(id);
};
