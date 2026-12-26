// @module-tag engine
/**
 * `browserhive/unrecorded-listed` のテスト。
 *
 * 守っている主張は profile 1.36.0 の unrecordedUrls（と BrowserHive WARC Profile 1.13.0 の `reason: not-recorded` の記録）。
 * producer がヘッダ部を見たのに交信のほかを記録しなかった要求の URL を、本文を送る応答のもので、archive がその URL の本文を
 * 全部持つ時を除いて一覧に載せる。「全部を持つ」の照らしは `browserhive/interrupted-listed` と同じ関数なので、細部の表はそちらで試す。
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

const RULE = "browserhive/unrecorded-listed";
const PROFILE_1_36 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.36.0/";
const PROFILE_1_35 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.35.0/";
const WARC = "archive/data.warc.gz";

/** service worker が取った要求。 */
const U = "https://site.test/sw-data.json";

const bad = (messageKey: string, params: Record<string, string>, entry = "datapackage.json"): Issue => ({
  rule: RULE,
  severity: "error",
  messageKey: `${RULE}.${messageKey}`,
  params,
  location: { entry },
});

/** `reason: not-recorded` の unfinished request のレコード 1 つ。`fields` で欄を足す・崩す。 */
const unrecorded = (fields: Record<string, string>, uri = U): WarcMetadataSpec => ({
  uri,
  fields: { incomplete: "true", reason: "not-recorded", method: "GET", status: "200", target: "service_worker", ...fields },
});

/** 1.36.0 を名乗る archive。 */
const archive = (
  listed: unknown,
  over: { metadata?: WarcMetadataSpec[]; responses?: WarcResponseSpec[]; complete?: boolean; conformsTo?: string } & Partial<FixtureOptions> = {},
): FixtureOptions => {
  const { metadata, responses, complete, conformsTo, ...rest } = over;
  return {
    conformsTo: conformsTo ?? PROFILE_1_36,
    warcMetadata: metadata ?? [],
    ...(responses !== undefined && { warcResponses: responses }),
    completeness: {
      bodylessUrls: [],
      truncatedUrls: [],
      uninterceptedUrls: [],
      interruptedUrls: [],
      evictedUrls: [],
      ...(listed !== undefined && { unrecordedUrls: listed }),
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

describe("browserhive/unrecorded-listed", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-unrecorded-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = async (options: FixtureOptions, selector: ProfileSelector = { name: "browserhive" }): Promise<Issue[]> =>
    (await reportFor(tmpDir, options, selector)).issues.filter((i) => i.rule === RULE);

  it("本文を送る応答の記録の URL が載っていれば何も言わない ／ 載っていなければ unlisted", async () => {
    const records = [unrecorded({})];
    expect(await run(archive([U], { metadata: records }))).toEqual([]);
    expect(await run(archive([], { metadata: records }))).toEqual([bad("unlisted", { url: U })]);
  });

  it("本文を送らない応答（204・304・HEAD）の記録は載らない（載せれば unrecorded） ／ 200 の GET は載る", async () => {
    for (const fields of [{ status: "204" }, { status: "304" }, { method: "HEAD" }]) {
      expect(await run(archive([], { metadata: [unrecorded(fields)] })), JSON.stringify(fields)).toEqual([]);
      expect(await run(archive([U], { metadata: [unrecorded(fields)] })), JSON.stringify(fields)).toEqual([bad("unrecorded", { url: U }, WARC)]);
    }
  });

  it("status の無い not-recorded の記録は載らず no-status ／ status の在る同じ記録は載り、何も言わない", async () => {
    const noStatus: WarcMetadataSpec = { uri: U, fields: { incomplete: "true", reason: "not-recorded", method: "GET", target: "shared_worker" } };
    expect(await run(archive([], { metadata: [noStatus] }))).toEqual([bad("no-status", { url: U }, WARC)]);
    expect(await run(archive([U], { metadata: [unrecorded({ target: "shared_worker" })] }))).toEqual([]);
  });

  it("target が無いか値の外なら no-target ／ 5 つの値なら言わない", async () => {
    const noTarget: WarcMetadataSpec = { uri: U, fields: { incomplete: "true", reason: "not-recorded", method: "GET", status: "200" } };
    expect(await run(archive([U], { metadata: [noTarget] }))).toEqual([bad("no-target", { url: U }, WARC)]);
    expect(await run(archive([U], { metadata: [unrecorded({ target: "window" })] }))).toEqual([bad("no-target", { url: U }, WARC)]);
    for (const target of ["page", "iframe", "worker", "service_worker", "shared_worker"]) {
      expect(await run(archive([U], { metadata: [unrecorded({ target })] })), target).toEqual([]);
    }
  });

  it("bodyOmitted を持つ not-recorded の記録は body-omitted を言い、欠けとして数える ／ endUnobservable を持っても載る", async () => {
    expect(await run(archive([U], { metadata: [unrecorded({ bodyOmitted: "url-policy" })] }))).toEqual([bad("body-omitted", { url: U }, WARC)]);
    expect(await run(archive([], { metadata: [unrecorded({ endUnobservable: "true" })] }))).toEqual([bad("unlisted", { url: U })]);
  });

  it("count が 1 以上の整数でなければ bad-count ／ 1 以上の整数なら言わない", async () => {
    for (const count of ["0", "abc", "-2", "1.5"]) {
      expect(await run(archive([U], { metadata: [unrecorded({ count })] })), count).toEqual([bad("bad-count", { url: U }, WARC)]);
    }
    expect(await run(archive([U], { metadata: [unrecorded({ count: "12" })] }))).toEqual([]);
  });

  it("reason が not-recorded でない記録は、この一覧に載らない（載せれば unrecorded）", async () => {
    for (const reason of ["evicted", "stop-while-pending"]) {
      const other: WarcMetadataSpec = { uri: U, fields: { incomplete: "true", reason, method: "GET", status: "200" } };
      expect(await run(archive([], { metadata: [other] })), reason).toEqual([]);
      expect(await run(archive([U], { metadata: [other] })), reason).toEqual([bad("unrecorded", { url: U }, WARC)]);
    }
  });

  it("同じ URL に本文を持つ 200 が在れば載らない ／ WARC-Truncated の 200（service worker が素通しした要求のページの側）なら載る", async () => {
    const records = [unrecorded({})];
    const whole: WarcResponseSpec = { uri: U, mime: "application/json", body: "{}" };
    expect(await run(archive([], { metadata: records, responses: [whole] }))).toEqual([]);
    expect(await run(archive([], { metadata: records, responses: [{ ...whole, truncated: "not-intercepted" }] }))).toEqual([bad("unlisted", { url: U })]);
  });

  it("count の付いた記録も URL は 1 度だけ載る", async () => {
    expect(await run(archive([U], { metadata: [unrecorded({ count: "3" }), unrecorded({ status: "304" })] }))).toEqual([]);
  });

  it("記録の無い URL が載っていれば unrecorded", async () => {
    expect(await run(archive([U]))).toEqual([bad("unrecorded", { url: U }, WARC)]);
  });

  it("一覧が空でないのに complete が true なら complete-true", async () => {
    expect(await run(archive([U], { metadata: [unrecorded({})], complete: true }))).toEqual([bad("complete-true", {})]);
  });

  it("一覧が無い・配列でないなら missing", async () => {
    expect(await run(archive(undefined))).toEqual([bad("missing", {})]);
    expect(await run(archive(U))).toEqual([bad("missing", {})]);
  });

  it("整列していない・同じ URL が 2 度なら unsorted", async () => {
    const B = "https://site.test/b";
    const two = [unrecorded({}, B), unrecorded({})];
    expect(await run(archive([B, U].sort(), { metadata: two }))).toEqual([]);
    expect(await run(archive([U, B].sort().reverse(), { metadata: two }))).toEqual([bad("unsorted", { url: B })]);
  });

  it("1.36.0 より前を名乗る archive には当てない ／ 1.36.0 には当てる", async () => {
    const records = [unrecorded({})];
    expect(await run(archive(undefined, { metadata: records, conformsTo: PROFILE_1_35 }))).toEqual([]);
    expect(await run(archive(undefined, { metadata: records }))).toEqual([bad("missing", {})]);
  });

  it("spec の profile では走らない", async () => {
    expect(await run(archive([], { metadata: [unrecorded({})] }), { name: "spec" })).toEqual([]);
  });
});
