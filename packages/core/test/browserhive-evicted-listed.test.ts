// @module-tag engine
/**
 * `browserhive/evicted-listed` のテスト。
 *
 * 守っている主張は profile 1.35.0 の evictedUrls（と BrowserHive WARC Profile 1.12.0 の `reason: evicted` の記録）。
 * producer が終わる前に追うのを止めた要求の URL を、`status` の有無に依らず、archive がその URL の本文を全部持つ時を除いて
 * 一覧に載せる。「全部を持つ」の照らしは `browserhive/interrupted-listed` と同じ関数なので、細部の表はそちらで試す。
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
import { buildWacz, type FixtureOptions, type WarcMetadataSpec, type WarcResponseSpec } from "./fixtures/generator.js";

const RULE = "browserhive/evicted-listed";
const PROFILE_1_35 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/";
const PROFILE_1_34 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.34.0/";
const WARC = "archive/data.warc.gz";

/** 追い出した要求。 */
const U = "https://site.test/api/feed";

const bad = (messageKey: string, params: Record<string, string>, entry = "datapackage.json"): Issue => ({
  rule: RULE,
  severity: "error",
  messageKey: `${RULE}.${messageKey}`,
  params,
  location: { entry },
});

/** `reason: evicted` の unfinished request のレコード 1 つ。`fields` で欄を足す・崩す。 */
const evicted = (fields: Record<string, string>, uri = U): WarcMetadataSpec => ({
  uri,
  fields: { incomplete: "true", reason: "evicted", ...fields },
});

/** 1.35.0 を名乗る archive。 */
const archive = (
  listed: unknown,
  over: { metadata?: WarcMetadataSpec[]; responses?: WarcResponseSpec[]; complete?: boolean; conformsTo?: string } & Partial<FixtureOptions> = {},
): FixtureOptions => {
  const { metadata, responses, complete, conformsTo, ...rest } = over;
  return {
    conformsTo: conformsTo ?? PROFILE_1_35,
    warcMetadata: metadata ?? [],
    ...(responses !== undefined && { warcResponses: responses }),
    completeness: {
      bodylessUrls: [],
      truncatedUrls: [],
      uninterceptedUrls: [],
      interruptedUrls: [],
      ...(listed !== undefined && { evictedUrls: listed }),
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

describe("browserhive/evicted-listed", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-evicted-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = async (options: FixtureOptions, selector: ProfileSelector = { name: "browserhive" }): Promise<Issue[]> =>
    (await reportFor(tmpDir, options, selector)).issues.filter((i) => i.rule === RULE);

  it("status の無い記録の URL が載っていれば何も言わない ／ 載っていなければ unlisted", async () => {
    const records = [evicted({ method: "GET" })];
    expect(await run(archive([U], { metadata: records }))).toEqual([]);
    expect(await run(archive([], { metadata: records }))).toEqual([bad("unlisted", { url: U })]);
  });

  it("status を持ち、本文を送る応答の記録も載る ／ 本文を送らない応答（204・304）の記録は載らない（載せれば unrecorded）", async () => {
    expect(await run(archive([U], { metadata: [evicted({ method: "GET", status: "200" })] }))).toEqual([]);
    for (const status of ["204", "304"]) {
      expect(await run(archive([], { metadata: [evicted({ method: "GET", status })] })), status).toEqual([]);
      expect(await run(archive([U], { metadata: [evicted({ method: "GET", status })] })), status).toEqual([bad("unrecorded", { url: U }, WARC)]);
    }
  });

  it("HEAD・endUnobservable・bodyOmitted の記録は載らない（載せれば unrecorded） ／ 同じ形の GET は載る", async () => {
    for (const fields of [{ method: "HEAD" }, { method: "GET", endUnobservable: "true" }, { method: "GET", bodyOmitted: "url-policy" }]) {
      expect(await run(archive([], { metadata: [evicted(fields)] })), JSON.stringify(fields)).toEqual([]);
      expect(await run(archive([U], { metadata: [evicted(fields)] })), JSON.stringify(fields)).toEqual([bad("unrecorded", { url: U }, WARC)]);
    }
    expect(await run(archive([U], { metadata: [evicted({ method: "GET" })] }))).toEqual([]);
  });

  it("reason が evicted でない記録は、この一覧に載らない（載せれば unrecorded）", async () => {
    const other: WarcMetadataSpec = { uri: U, fields: { incomplete: "true", reason: "stop-while-pending", method: "GET" } };
    expect(await run(archive([], { metadata: [other] }))).toEqual([]);
    expect(await run(archive([U], { metadata: [other] }))).toEqual([bad("unrecorded", { url: U }, WARC)]);
  });

  it("同じ URL に本文を持つ 200 が在れば載らない ／ WARC-Truncated の 200 なら載る", async () => {
    const records = [evicted({ method: "GET" })];
    const whole: WarcResponseSpec = { uri: U, mime: "application/json", body: "{}" };
    expect(await run(archive([], { metadata: records, responses: [whole] }))).toEqual([]);
    expect(await run(archive([], { metadata: records, responses: [{ ...whole, truncated: "length" }] }))).toEqual([bad("unlisted", { url: U })]);
  });

  it("記録の無い URL が載っていれば unrecorded", async () => {
    expect(await run(archive([U]))).toEqual([bad("unrecorded", { url: U }, WARC)]);
  });

  it("一覧が空でないのに complete が true なら complete-true", async () => {
    expect(await run(archive([U], { metadata: [evicted({ method: "GET" })], complete: true }))).toEqual([bad("complete-true", {})]);
  });

  it("一覧が無い・配列でないなら missing", async () => {
    expect(await run(archive(undefined))).toEqual([bad("missing", {})]);
    expect(await run(archive(U))).toEqual([bad("missing", {})]);
  });

  it("整列していない・同じ URL が 2 度なら unsorted", async () => {
    const B = "https://site.test/b";
    const two = [evicted({ method: "GET" }, B), evicted({ method: "GET" })];
    expect(await run(archive([B, U].sort(), { metadata: two }))).toEqual([]);
    expect(await run(archive([B, U], { metadata: two }))).toEqual([bad("unsorted", { url: U })]);
  });

  it("1.35.0 より前を名乗る archive には当てない ／ 1.35.0 には当てる", async () => {
    const records = [evicted({ method: "GET" })];
    expect(await run(archive(undefined, { metadata: records, conformsTo: PROFILE_1_34 }))).toEqual([]);
    expect(await run(archive(undefined, { metadata: records }))).toEqual([bad("missing", {})]);
  });

  it("spec の profile では走らない", async () => {
    expect(await run(archive([], { metadata: [evicted({ method: "GET" })] }), { name: "spec" })).toEqual([]);
  });
});
