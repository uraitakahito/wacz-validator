// @module-tag engine
/**
 * `browserhive/service-workers` のテスト。
 *
 * 守っている主張は BrowserHive WACZ Profile 1.39.0 の `serviceWorkerScripts`（文字列の配列で必ず在り、同じ URL を 2 度
 * 持たない）と、索引の `target`（値は service_worker か shared_worker・鍵と時刻を同じくする行では target の無い行が後ろ）。
 * 1.38.0 までを名乗る archive には当てない。
 *
 * どの組も、結果を分ける 1 点だけを変えた対で書く。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseReportSource, type Issue } from "../src/validate/domain.js";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import { fileTransport } from "../src/wacz/transport.js";
import { WaczReader } from "../src/wacz/reader.js";
import { buildWacz, type FixtureOptions } from "./fixtures/generator.js";

const RULE = "browserhive/service-workers";
const PROFILE_1_39 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.39.0/";
const PROFILE_1_38 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.38.0/";
const PROFILE_1_40 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.40.0/";

/** 索引の 1 行。`target` を足せる。 */
const line = (path: string, ts: string, extra: Record<string, string> = {}): string =>
  `test,site)/${path} ${ts} ${JSON.stringify({ url: `https://site.test/${path}`, mime: "application/json", status: "200", digest: "sha256:aa", length: "100", offset: "0", filename: "data.warc.gz", ...extra })}`;

const archive = (over: { conformsTo?: string; serviceWorkerScripts?: unknown; index?: string[] } = {}): FixtureOptions => ({
  conformsTo: over.conformsTo ?? PROFILE_1_39,
  ...("serviceWorkerScripts" in over ? { serviceWorkerScripts: over.serviceWorkerScripts } : { serviceWorkerScripts: [] }),
  ...(over.index !== undefined && { cdxjOverride: `${over.index.join("\n")}\n` }),
});

describe("browserhive/service-workers", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-sw-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = async (options: FixtureOptions): Promise<Issue[]> => {
    const { bytes } = await buildWacz(options);
    const path = join(tmpDir, "fixture.wacz");
    await writeFile(path, bytes);
    const source = parseReportSource(path);
    if (!source.ok || source.value.kind !== "file") throw new Error("unreachable");
    const reader = await WaczReader.open(fileTransport(source.value.path));
    try {
      const result = await runValidation(reader, { validatorVersion: "0.0.0", rules: DEFAULT_RULES, profile: { name: "browserhive" } });
      if (!result.ok) throw new Error("runValidation returned err — unreachable");
      return result.value.issues.filter((i) => i.rule === RULE);
    } finally {
      await reader.close();
    }
  };
  const keys = (issues: Issue[]): string[] => issues.map((i) => i.messageKey);

  it("serviceWorkerScripts が文字列の配列なら何も言わない（空も） ／ 無ければ scripts-missing", async () => {
    expect(await run(archive({ serviceWorkerScripts: ["https://site.test/sw.js"] }))).toEqual([]);
    expect(await run(archive({ serviceWorkerScripts: [] }))).toEqual([]);
    expect(keys(await run(archive({ serviceWorkerScripts: undefined })))).toEqual([`${RULE}.scripts-missing`]);
  });

  it("文字列でない要素は scripts-not-strings ／ 同じ URL を 2 度持てば scripts-duplicate", async () => {
    expect(keys(await run(archive({ serviceWorkerScripts: [1] })))).toEqual([`${RULE}.scripts-not-strings`]);
    expect(keys(await run(archive({ serviceWorkerScripts: "https://site.test/sw.js" })))).toEqual([`${RULE}.scripts-not-strings`]);
    expect(await run(archive({ serviceWorkerScripts: ["https://site.test/sw.js", "https://site.test/sw.js"] }))).toEqual([
      expect.objectContaining({ messageKey: `${RULE}.scripts-duplicate`, params: { url: "https://site.test/sw.js" } }),
    ]);
  });

  it("同じ鍵と時刻で target の在る行が前・無い行が後ろなら何も言わない ／ 逆なら page-line-first", async () => {
    const sw = line("a.json", "20261227010203", { target: "service_worker" });
    const page = line("a.json", "20261227010203");
    expect(await run(archive({ index: [sw, page] }))).toEqual([]);
    expect(keys(await run(archive({ index: [page, sw] })))).toEqual([`${RULE}.page-line-first`]);
  });

  it("鍵と時刻を同じくする行が隣り合わなくても（索引が整列していなくても）、ページの行の後ろの worker の行を言う", async () => {
    const sw = line("a.json", "20261227010203", { target: "service_worker" });
    const page = line("a.json", "20261227010203");
    const other = line("b.json", "20261227010203");
    expect(keys(await run(archive({ index: [page, other, sw] })))).toEqual([`${RULE}.page-line-first`]);
  });

  it("時刻が違えば並びを問わない（読み手は時刻の近さで選ぶ）", async () => {
    expect(await run(archive({ index: [line("a.json", "20261227010203"), line("a.json", "20261227010204", { target: "service_worker" })] }))).toEqual([]);
  });

  it("target の値は service_worker と shared_worker だけ ／ ほかの値は bad-target", async () => {
    expect(await run(archive({ index: [line("a.json", "20261227010203", { target: "shared_worker" })] }))).toEqual([]);
    expect(keys(await run(archive({ index: [line("a.json", "20261227010203", { target: "page" })] })))).toEqual([`${RULE}.bad-target`]);
  });

  it("1.40.0: script ごとの object の配列で、url は在れば文字列（方針で外した url の無い object も通す） ／ 文字列の配列は scripts-not-objects", async () => {
    const at140 = (scripts: unknown): FixtureOptions => archive({ conformsTo: PROFILE_1_40, serviceWorkerScripts: scripts });
    expect(await run(at140([{ url: "https://site.test/sw.js" }, {}]))).toEqual([]);
    expect(keys(await run(at140(["https://site.test/sw.js"])))).toEqual([`${RULE}.scripts-not-objects`]);
    expect(keys(await run(at140([{ url: 1 }])))).toEqual([`${RULE}.scripts-not-objects`]);
  });

  it("1.40.0: 同じ url の object も、url の無い object がいくつ在っても言わない（置き換えで別の URL が同じ字になりうる）", async () => {
    const at140 = (scripts: unknown): FixtureOptions => archive({ conformsTo: PROFILE_1_40, serviceWorkerScripts: scripts });
    expect(await run(at140([{ url: "https://site.test/sw.js?v=***" }, { url: "https://site.test/sw.js?v=***" }]))).toEqual([]);
    expect(await run(at140([{}, {}]))).toEqual([]);
  });

  it("1.38.0 を名乗る archive には当てない（欄が無くても、並びが逆でも）", async () => {
    const page = line("a.json", "20261227010203");
    const sw = line("a.json", "20261227010203", { target: "service_worker" });
    expect(await run(archive({ conformsTo: PROFILE_1_38, serviceWorkerScripts: undefined, index: [page, sw] }))).toEqual([]);
  });
});
