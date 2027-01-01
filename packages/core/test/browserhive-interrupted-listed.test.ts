// @module-tag engine
/**
 * `browserhive/interrupted-listed` のテスト。
 *
 * 守っている主張は profile 1.34.0 の interruptedUrls（と BrowserHive WARC Profile 1.11.0 の unfinished request のレコード）。
 * 応答の見出しがページに届いたのに本文を受け終える前に終わった要求の URL を、archive がその URL の本文を全部持つ時を除いて
 * 一覧に載せる。「全部を持つ」の照らしは BrowserHive の `test/storage/wacz/completeness-interrupted.test.ts` と同じ表で試す。
 *
 * どの組も、結果を分ける 1 点だけを変えた対で書く。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProfileSelector } from "@wacz-validator/contract";
import { parseReportSource, type Issue, type Report } from "../src/validate/domain.js";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import { fileTransport } from "../src/wacz/transport.js";
import { WaczReader } from "../src/wacz/reader.js";
import { buildWacz, responseRecordId, type FixtureOptions, type WarcMetadataSpec, type WarcResponseSpec } from "./fixtures/generator.js";

const RULE = "browserhive/interrupted-listed";
const PROFILE_1_34 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.34.0/";
const PROFILE_1_33 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.33.0/";
const WARC = "archive/data.warc.gz";

/** 取り消された動画の要求。 */
const V = "https://site.test/media/v.mp4";

const bad = (messageKey: string, params: Record<string, string>, entry = "datapackage.json"): Issue => ({
  rule: RULE,
  severity: "error",
  messageKey: `${RULE}.${messageKey}`,
  params,
  location: { entry },
});

/** unfinished request のレコード 1 つ。`fields` で欄を足す・崩す。 */
const unfinished = (fields: Record<string, string>, uri = V): WarcMetadataSpec => ({
  uri,
  fields: { incomplete: "true", reason: "loadingFailed", ...fields },
});

/** 206 の応答 1 つ（本文を持つ）。 */
const part = (range: string, etag?: string): WarcResponseSpec => ({
  uri: V,
  mime: "video/mp4",
  body: "x",
  status: 206,
  httpHeaders: [["Content-Range", range], ...(etag === undefined ? [] : [["ETag", etag] as const])],
});

/** 1.34.0 を名乗る archive。 */
const archive = (
  listed: unknown,
  over: { metadata?: WarcMetadataSpec[]; responses?: WarcResponseSpec[]; complete?: boolean; conformsTo?: string } & Partial<FixtureOptions> = {},
): FixtureOptions => {
  const { metadata, responses, complete, conformsTo, ...rest } = over;
  return {
    conformsTo: conformsTo ?? PROFILE_1_34,
    warcMetadata: metadata ?? [],
    ...(responses !== undefined && { warcResponses: responses }),
    completeness: {
      bodylessUrls: [],
      truncatedUrls: [],
      uninterceptedUrls: [],
      ...(listed !== undefined && { interruptedUrls: listed }),
      crashedTargets: [],
      complete: complete ?? (Array.isArray(listed) ? listed.length === 0 : true),
    },
    ...rest,
  };
};

const reportFor = async (tmpDir: string, options: FixtureOptions, selector: ProfileSelector): Promise<Report> => {
  const { bytes } = await buildWacz(options);
  const path = join(tmpDir, "fixture.wacz");
  await writeFile(path, bytes);
  const source = parseReportSource(path);
  if (!source.ok || source.value.kind !== "file") throw new Error("unreachable");
  const reader = await WaczReader.open(fileTransport(source.value.path));
  try {
    const result = await runValidation(reader, { validatorVersion: "0.0.0", rules: DEFAULT_RULES, profile: selector });
    if (!result.ok) throw new Error("runValidation returned err — unreachable");
    return result.value;
  } finally {
    await reader.close();
  }
};

describe("browserhive/interrupted-listed", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-interrupted-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = async (options: FixtureOptions, selector: ProfileSelector = { name: "browserhive" }): Promise<Issue[]> =>
    (await reportFor(tmpDir, options, selector)).issues.filter((i) => i.rule === RULE);

  const cut = [unfinished({ method: "GET", status: "206" })];

  it("status を持つ記録の URL が載っていれば何も言わない ／ 載っていなければ unlisted", async () => {
    expect(await run(archive([V], { metadata: cut }))).toEqual([]);
    expect(await run(archive([], { metadata: cut }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("記録の無い URL が載っていれば unrecorded", async () => {
    expect(await run(archive([V]))).toEqual([bad("unrecorded", { url: V }, WARC)]);
  });

  it("status の無い記録・送る本文を持たない応答・endUnobservable・bodyOmitted の記録は載らない（載せれば unrecorded）", async () => {
    for (const fields of [
      { method: "GET" },
      { method: "GET", status: "204" },
      { method: "HEAD", status: "200" },
      { method: "GET", status: "304" },
      { method: "GET", status: "200", endUnobservable: "true" },
      { method: "GET", status: "200", bodyOmitted: "content-type" },
    ]) {
      expect(await run(archive([], { metadata: [unfinished(fields)] })), JSON.stringify(fields)).toEqual([]);
      expect(await run(archive([V], { metadata: [unfinished(fields)] })), JSON.stringify(fields)).toEqual([bad("unrecorded", { url: V }, WARC)]);
    }
  });

  it("同じ URL に本文を持つ 200 が在れば載らない ／ WARC-Truncated の 200 なら載る", async () => {
    const whole: WarcResponseSpec = { uri: V, mime: "video/mp4", body: "x" };
    expect(await run(archive([], { metadata: cut, responses: [whole] }))).toEqual([]);
    expect(await run(archive([], { metadata: cut, responses: [{ ...whole, truncated: "length" }] }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("body not kept のレコードが指す 200 は本文を持たない（載る）", async () => {
    const whole: WarcResponseSpec = { uri: V, mime: "video/mp4", body: "" };
    const notKept: WarcMetadataSpec = { uri: V, refersTo: responseRecordId(0), fields: { truncated: "content-type" } };
    expect(await run(archive([], { metadata: [...cut, notKept], responses: [whole] }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("HEAD への 200 だけが在る時は載る ／ GET の 200 なら載らない", async () => {
    const whole: WarcResponseSpec = { uri: V, mime: "video/mp4", body: "" };
    const head = { warcRequests: [{ uri: V, method: "HEAD", concurrentTo: responseRecordId(0) }] };
    expect(await run(archive([], { metadata: cut, responses: [whole], ...head }))).toEqual([bad("unlisted", { url: V })]);
    const get = { warcRequests: [{ uri: V, method: "GET", concurrentTo: responseRecordId(0) }] };
    expect(await run(archive([], { metadata: cut, responses: [whole], ...get }))).toEqual([]);
  });

  it("206 の組が全体を覆えば載らない ／ 1 バイトの穴・違う ETag・違う N・bytes */N では載る", async () => {
    const covered = [part("bytes 0-99/200", '"x"'), part("bytes 100-199/200", '"x"')];
    expect(await run(archive([], { metadata: cut, responses: covered }))).toEqual([]);
    for (const responses of [
      [part("bytes 0-99/200"), part("bytes 101-199/200")],
      [part("bytes 0-99/200", '"x"'), part("bytes 100-199/200", '"y"')],
      [part("bytes 0-99/200", 'W/"x"'), part("bytes 100-199/200", '"x"')],
      [part("bytes 0-99/200"), part("bytes 100-199/300")],
      [part("bytes */200")],
      [part("bytes 0-199/*")],
    ]) {
      expect(await run(archive([], { metadata: cut, responses })), JSON.stringify(responses.map((r) => r.httpHeaders))).toEqual([bad("unlisted", { url: V })]);
    }
  });

  it("全体を覆う組と、ETag か N の違う別の 206 が並んでも載らない ／ どの組も覆わなければ載る", async () => {
    const covering = [part("bytes 0-199/200", '"x"'), part("bytes 0-99/300", '"y"'), part("bytes 0-99/*")];
    expect(await run(archive([], { metadata: cut, responses: covering }))).toEqual([]);
    const neither = [part("bytes 0-99/200", '"x"'), part("bytes 0-99/300", '"y"')];
    expect(await run(archive([], { metadata: cut, responses: neither }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("Content-Range の単位の大文字小文字と前後の空白は問わない ／ 終わりが全体の長さを越える範囲は覆いに数えない", async () => {
    expect(await run(archive([], { metadata: cut, responses: [part(" Bytes 0-199/200 ")] }))).toEqual([]);
    expect(await run(archive([], { metadata: cut, responses: [part("bytes 0-200/100")] }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("一覧が空でないのに complete が true なら complete-true", async () => {
    expect(await run(archive([V], { metadata: cut, complete: true }))).toEqual([bad("complete-true", {})]);
  });

  it("一覧が無い・配列でないなら missing", async () => {
    expect(await run(archive(undefined))).toEqual([bad("missing", {})]);
    expect(await run(archive(V))).toEqual([bad("missing", {})]);
  });

  it("整列していない・同じ URL が 2 度なら unsorted", async () => {
    const B = "https://site.test/b";
    const two = [unfinished({ method: "GET", status: "200" }, B), ...cut];
    expect(await run(archive([B, V].sort(), { metadata: two }))).toEqual([]);
    expect(await run(archive([V, B], { metadata: two }))).toEqual([bad("unsorted", { url: B })]);
  });

  it("method を持たない記録は no-method", async () => {
    expect(await run(archive([], { metadata: [unfinished({ status: "206" })] }))).toEqual([bad("no-method", { url: V }, WARC)]);
  });

  it("1.35.0 を名乗る archive では reason: evicted の記録を数えない（載せれば unrecorded） ／ 1.34.0 では数える（載せないと unlisted）", async () => {
    const PROFILE_1_35 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/";
    const evicted = [unfinished({ reason: "evicted", method: "GET", status: "200" })];
    expect(await run(archive([], { metadata: evicted, conformsTo: PROFILE_1_35 }))).toEqual([]);
    expect(await run(archive([V], { metadata: evicted, conformsTo: PROFILE_1_35 }))).toEqual([bad("unrecorded", { url: V }, WARC)]);
    expect(await run(archive([], { metadata: evicted }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("reason: not-recorded の記録は、名乗るバージョンに依らず数えない（載せれば unrecorded） ／ 同じ形の stop-while-fetching-body は数える", async () => {
    const notRecorded = [unfinished({ reason: "not-recorded", method: "GET", status: "200", target: "service_worker" })];
    expect(await run(archive([], { metadata: notRecorded }))).toEqual([]);
    expect(await run(archive([V], { metadata: notRecorded }))).toEqual([bad("unrecorded", { url: V }, WARC)]);
    const fetching = [unfinished({ reason: "stop-while-fetching-body", method: "GET", status: "200" })];
    expect(await run(archive([], { metadata: fetching }))).toEqual([bad("unlisted", { url: V })]);
  });

  it("1.34.0 より前を名乗る archive には当てない", async () => {
    expect(await run(archive(undefined, { metadata: cut, conformsTo: PROFILE_1_33 }))).toEqual([]);
  });

  it("spec の profile では走らない", async () => {
    expect(await run(archive([], { metadata: cut }), { name: "spec" })).toEqual([]);
  });
});
