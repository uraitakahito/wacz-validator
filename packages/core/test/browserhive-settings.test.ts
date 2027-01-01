// @module-tag engine
/**
 * `browserhive/settings-shape` と `browserhive/url-policies` のテスト。
 *
 * この 2 本が守っているのは 2 つの主張:
 *
 *   1. profile 1.3.0 の必須 member が **揃っている**。この検査が無かったせいで、
 *      1.1.0 の `cache` は「どの実装も書かない必須 member」として、いくつかのバージョンのあいだ残った ——
 *      適合を名乗るアーカイブが必須 member を欠いていても、誰も気づけなかった。
 *   2. `urlPolicies` は **一致が 0 でも在る**。空の配列が「濾していない」と
 *      いう主張の綴りなので、不在と空を混ぜると証憑としての意味が消える。
 *
 * バージョンの条件があるので古い browserhive のアーカイブでは走らない —— バージョンを下げた
 * ケースを 1 つ置いて、「見ていない」ことが「問題なし」と混ざらないようにする。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseReportSource, type Issue, type RuleProfile } from "../src/validate/domain.js";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import { fileTransport } from "../src/wacz/transport.js";
import { WaczReader } from "../src/wacz/reader.js";
import { buildWacz, type FixtureOptions } from "./fixtures/generator.js";

const SHAPE = "browserhive/settings-shape";
/** profile 1.3.0 §settings の「Required: yes」の行。rule の一覧と一致するべきもの。 */
const REQUIRED_MEMBERS = [
  "signature",
  "viewport",
  "devicePixelRatios",
  "session",
  "behaviors",
  "limits",
  "urlPolicies",
  "contentTypePolicies",
] as const;
const POLICIES = "browserhive/url-policies";
const V8 = { major: 8, minor: 0, patch: 0 };
const PROFILE_1_14 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.14.0/";
const PROFILE_1_15 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.15.0/";
const PROFILE_1_32 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/";
const PROFILE_1_19 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.19.0/";
const PROFILE_1_20 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.20.0/";
const PROFILE_1_21 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.21.0/";
const PROFILE_1_22 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.22.0/";
const PROFILE_1_36 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.36.0/";
const PROFILE_1_37 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.37.0/";
const PROFILE_1_38 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.38.0/";
const PROFILE_1_39 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.39.0/";

/** browserhive のアーカイブであることを示すだけの最小の目録。 */
const minimalInventory: Record<string, unknown> = {
  profile: "browserhive:storage/1",
  stage: "after-behaviors",
  valuesRecorded: false,
  origins: [],
};

/** profile 1.3.0 どおりの settings。 */
const goodSettings = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  signature: "none",
  viewport: { width: 1280, height: 800 },
  devicePixelRatios: [1],
  session: "isolated",
  behaviors: ["autoscroll"],
  limits: { maxResponseBytes: 20_971_520, maxTaskBytes: 209_715_200 },
  urlPolicies: [],
  contentTypePolicies: [],
  ...over,
});

/** profile 1.15.0 どおりの settings。変数もシークレットも渡されなかった取り込み。 */
const settings115 = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  goodSettings({ variables: {}, secrets: [], ...over });

/** `goodSettings()` から member を 1 つ落とした形。 */
const settingsWithout = (member: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(goodSettings()).filter(([k]) => k !== member));

const runFor = async (
  tmpDir: string,
  options: FixtureOptions,
  rule: string,
  profile: RuleProfile = "browserhive",
  version: { major: number; minor: number; patch: number } = V8,
): Promise<Issue[]> => {
  const { bytes } = await buildWacz(options);
  const path = join(tmpDir, "fixture.wacz");
  await writeFile(path, bytes);
  const source = parseReportSource(path);
  if (!source.ok || source.value.kind !== "file") throw new Error("unreachable");
  const reader = await WaczReader.open(fileTransport(source.value.path));
  try {
    const result = await runValidation(reader, {
      validatorVersion: "0.0.0",
      rules: DEFAULT_RULES,
      profile: { name: profile, version },
    });
    if (!result.ok) throw new Error("runValidation returned err — unreachable");
    return result.value.issues.filter((i) => i.rule === rule);
  } finally {
    await reader.close();
  }
};

describe("browserhive/settings-shape", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-settings-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = (options: FixtureOptions, version?: typeof V8): Promise<Issue[]> =>
    runFor(tmpDir, options, SHAPE, "browserhive", version);

  it("profile どおりの settings には何も言わない", async () => {
    expect(await run({ settings: goodSettings() })).toEqual([]);
  });

  it("settings ごと無ければ落とす", async () => {
    // browserhive のアーカイブであることは storage で示し、settings だけを落とす。
    // 両方無いと `browserhive:capture` 自体が現れず、その場合この profile の MUST を
    // 当てる相手が居ない —— 「browserhive のアーカイブではない」が正しい読み。
    const issues = await run({ storage: minimalInventory });
    expect(issues.map((i) => i.messageKey)).toEqual([`${SHAPE}.missing`]);
  });

  /**
   * **これが 1.1.0 で起きたこと。** 必須 member を 1 つ落としたまま適合を
   * 名乗れてしまう状態が、この rule が無い間ずっと続いていた。
   *
   * 7 つを 1 つずつ回すのは、必須一覧そのものを固定するため。1 つだけ試すと、
   * 一覧から別の member を外しても緑のまま通る —— 一覧がこの rule の契約なので、
   * 全要素が反証可能でなければ意味がない。
   */
  it.each(REQUIRED_MEMBERS)("必須 member %s を落としたら落とす", async (member) => {
    const issues = await run({ settings: settingsWithout(member) });
    expect(issues.map((i) => i.messageKey)).toContain(`${SHAPE}.missing-member`);
    expect(issues.map((i) => i.params?.["member"])).toContain(member);
  });

  it("型が違えば落とす", async () => {
    const issues = await run({ settings: goodSettings({ devicePixelRatios: "1" }) });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.messageKey).toBe(`${SHAPE}.wrong-type`);
    expect(issues[0]?.params?.["member"]).toBe("devicePixelRatios");
  });

  it("acceptLanguage は任意なので、無くても何も言わない", async () => {
    expect(await run({ settings: goodSettings() })).toEqual([]);
  });

  it("8.0.0 未満の browserhive では走らない", async () => {
    expect(
      await run({ settings: settingsWithout("session") }, { major: 7, minor: 9, patch: 9 }),
    ).toEqual([]);
  });

  describe("variables と secrets（WACZ Profile 1.15.0 で必須）", () => {
    const said = (issues: Issue[]): unknown[] => issues.map((i) => [i.severity, i.messageKey, i.params]);
    const without = (member: string, settings: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(settings).filter(([name]) => name !== member));

    it.each(["variables", "secrets"])("1.15.0 を名乗って %s が無ければ落とす", async (member) => {
      expect(said(await run({ conformsTo: PROFILE_1_15, settings: without(member, settings115()) }))).toEqual([
        ["error", `${SHAPE}.missing-member`, { member }],
      ]);
    });

    it.each(["variables", "secrets"])("後のバージョン（1.32.0）を名乗っても、%s が無ければ落とす", async (member) => {
      const settings = settings115({ userAgent: "Probe/1 BrowserHive", secretArchive: {} });
      expect(await run({ conformsTo: PROFILE_1_32, settings })).toEqual([]);
      expect(said(await run({ conformsTo: PROFILE_1_32, settings: without(member, settings) }))).toEqual([
        ["error", `${SHAPE}.missing-member`, { member }],
      ]);
    });

    it("空の object と空の配列を通す —— それが「1 つも渡されなかった」の綴り", async () => {
      expect(await run({ conformsTo: PROFILE_1_15, settings: settings115() })).toEqual([]);
    });

    it("渡された変数の値とシークレットの名前が在っても何も言わない", async () => {
      const settings = settings115({ variables: { keyword: "民法" }, secrets: ["api_token"] });
      expect(await run({ conformsTo: PROFILE_1_15, settings })).toEqual([]);
    });

    it.each([
      ["variables", [], "array"],
      ["variables", "x", "string"],
      ["secrets", {}, "object"],
      ["secrets", "api_token", "string"],
    ])("1.15.0 を名乗って %s が違う型（%o）なら落とす", async (member, value, found) => {
      expect(said(await run({ conformsTo: PROFILE_1_15, settings: settings115({ [member]: value }) }))).toEqual([
        ["error", `${SHAPE}.wrong-type`, { member, found }],
      ]);
    });

    /**
     * **正しい古い archive を落とさない。** 1.14.0 までは、この 2 つを書く決まりが無い。線を 1 つ手前に引き間違えた
     * 実装（1.14 以上）と、バージョンを見ない実装は、ここで赤くなる。
     */
    it("1.14.0 を名乗る archive には当てない", async () => {
      expect(await run({ conformsTo: PROFILE_1_14, settings: goodSettings() })).toEqual([]);
    });

    it("バージョンを名乗らない archive には当てない", async () => {
      expect(await run({ settings: goodSettings() })).toEqual([]);
    });
  });

  describe("userAgent（WACZ Profile 1.20.0 で必須）", () => {
    it("1.20.0 を名乗って userAgent が無ければ落とす", async () => {
      const issues = await run({ conformsTo: PROFILE_1_20, settings: settings115() });
      expect(issues.map((i) => [i.messageKey, i.params?.["member"]])).toEqual([[`${SHAPE}.missing-member`, "userAgent"]]);
    });

    it("1.19.0 を名乗る archive には当てない", async () => {
      expect(await run({ conformsTo: PROFILE_1_19, settings: settings115() })).toEqual([]);
    });

    it("バージョンを名乗らない archive には当てない", async () => {
      expect(await run({ settings: goodSettings() })).toEqual([]);
    });

    it("1.20.0 を名乗って userAgent が文字列でなければ落とす", async () => {
      const issues = await run({ conformsTo: PROFILE_1_20, settings: settings115({ userAgent: 1 }) });
      expect(issues.map((i) => [i.messageKey, i.params?.["member"]])).toEqual([[`${SHAPE}.wrong-type`, "userAgent"]]);
    });

    it("1.20.0 を名乗って文字列の userAgent が在れば何も言わない", async () => {
      expect(await run({ conformsTo: PROFILE_1_20, settings: settings115({ userAgent: "Probe/1 BrowserHive" }) })).toEqual([]);
    });
  });

  describe("serviceWorkers（WACZ Profile 1.39.0 で必須）", () => {
    /** 1.37.0 からの limits の 4 つと、1.22.0 までの必須を持つ settings。 */
    const settings139 = (over: Record<string, unknown> = {}): Record<string, unknown> =>
      settings115({
        userAgent: "Probe/1 BrowserHive",
        secretArchive: {},
        limits: { maxResponseBytes: 1, maxTaskBytes: 1, maxWarcBytes: 1, maxPendingRequests: 1 },
        ...over,
      });

    it("1.39.0 を名乗って serviceWorkers が無ければ落とす ／ 文字列で在れば何も言わない", async () => {
      const issues = await run({ conformsTo: PROFILE_1_39, settings: settings139() });
      expect(issues.map((i) => [i.messageKey, i.params?.["member"]])).toEqual([[`${SHAPE}.missing-member`, "serviceWorkers"]]);
      expect(await run({ conformsTo: PROFILE_1_39, settings: settings139({ serviceWorkers: "bypass" }) })).toEqual([]);
    });

    it("1.39.0 を名乗って serviceWorkers が文字列でなければ落とす", async () => {
      const issues = await run({ conformsTo: PROFILE_1_39, settings: settings139({ serviceWorkers: true }) });
      expect(issues.map((i) => [i.messageKey, i.params?.["member"]])).toEqual([[`${SHAPE}.wrong-type`, "serviceWorkers"]]);
    });

    it("1.38.0 を名乗る archive には当てない", async () => {
      expect(await run({ conformsTo: PROFILE_1_38, settings: settings139() })).toEqual([]);
    });
  });

  describe("secretArchive（WACZ Profile 1.22.0 で必須）", () => {
    /** 1.22.0 どおりの settings。名前 `api_token` と `login` が渡され、`api_token` だけ値を残すと頼まれた。 */
    const settings122 = (over: Record<string, unknown> = {}): Record<string, unknown> =>
      settings115({ userAgent: "Probe/1 BrowserHive", secrets: ["api_token", "login"], secretArchive: { api_token: "keep" }, ...over });

    const said = (issues: Issue[]): unknown[] => issues.map((i) => [i.messageKey, i.params]);

    it("1.22.0 を名乗って secretArchive が無ければ落とす", async () => {
      const { secretArchive: _dropped, ...settings } = settings122();
      expect(said(await run({ conformsTo: PROFILE_1_22, settings }))).toEqual([[`${SHAPE}.missing-member`, { member: "secretArchive" }]]);
    });

    it.each([
      ["配列", [], "array"],
      ["文字列", "keep", "string"],
    ])("1.22.0 を名乗って secretArchive が %s なら落とす", async (_label, secretArchive, found) => {
      expect(said(await run({ conformsTo: PROFILE_1_22, settings: settings122({ secretArchive }) }))).toEqual([
        [`${SHAPE}.wrong-type`, { member: "secretArchive", found }],
      ]);
    });

    it("値を残すと頼まれたシークレットが無ければ、空の object を通す —— それが「全部隠した」の綴り", async () => {
      expect(await run({ conformsTo: PROFILE_1_22, settings: settings122({ secretArchive: {} }) })).toEqual([]);
    });

    it("鍵が settings.secrets の部分集合で、値が keep なら何も言わない", async () => {
      expect(await run({ conformsTo: PROFILE_1_22, settings: settings122() })).toEqual([]);
      expect(
        await run({ conformsTo: PROFILE_1_22, settings: settings122({ secretArchive: { api_token: "keep", login: "keep" } }) }),
      ).toEqual([]);
    });

    it("鍵が settings.secrets に無ければ落とす", async () => {
      expect(
        said(await run({ conformsTo: PROFILE_1_22, settings: settings122({ secretArchive: { api_token: "keep", other: "keep" } }) })),
      ).toEqual([[`${SHAPE}.secret-archive-name`, { name: "other" }]]);
    });

    it("settings.secrets が読めなければ、どの鍵も部分集合ではない", async () => {
      expect(said(await run({ conformsTo: PROFILE_1_22, settings: settings122({ secrets: "api_token" }) }))).toEqual([
        [`${SHAPE}.wrong-type`, { member: "secrets", found: "string" }],
        [`${SHAPE}.secret-archive-name`, { name: "api_token" }],
      ]);
    });

    it.each([["drop"], [true], [null], ["KEEP"]])("値が %o なら落とす（値は文に載せない）", async (value) => {
      expect(
        said(await run({ conformsTo: PROFILE_1_22, settings: settings122({ secretArchive: { api_token: value } }) })),
      ).toEqual([[`${SHAPE}.secret-archive-value`, { name: "api_token" }]]);
    });

    it("1.21.0 を名乗る archive には当てない —— 無くても、形が違っても", async () => {
      expect(await run({ conformsTo: PROFILE_1_21, settings: settings115({ userAgent: "Probe/1 BrowserHive" }) })).toEqual([]);
      expect(
        await run({
          conformsTo: PROFILE_1_21,
          settings: settings115({ userAgent: "Probe/1 BrowserHive", secretArchive: { other: "drop" } }),
        }),
      ).toEqual([]);
    });

    it("バージョンを名乗らない archive には当てない", async () => {
      expect(await run({ settings: goodSettings({ secretArchive: { other: "drop" } }) })).toEqual([]);
    });
  });

  describe("limits の member（WACZ Profile 1.37.0 で必須）", () => {
    const LIMITS = { maxResponseBytes: 20_971_520, maxTaskBytes: 209_715_200, maxWarcBytes: 1_000_000_000, maxPendingRequests: 5000 };
    /** 1.37.0 どおりの settings。limits は 4 つの member を持つ。 */
    const settings137 = (limits: Record<string, unknown> = LIMITS): Record<string, unknown> =>
      settings115({ userAgent: "Probe/1 BrowserHive", secretArchive: {}, limits });
    const without = (member: string): Record<string, unknown> =>
      Object.fromEntries(Object.entries(LIMITS).filter(([k]) => k !== member));
    const said = (issues: Issue[]): unknown[] => issues.map((i) => [i.messageKey, i.params]);

    it("4 つが 1 以上の整数なら何も言わない", async () => {
      expect(await run({ conformsTo: PROFILE_1_37, settings: settings137() })).toEqual([]);
      expect(
        await run({ conformsTo: PROFILE_1_37, settings: settings137({ ...LIMITS, maxPendingRequests: 1, maxResponseBytes: 1 }) }),
      ).toEqual([]);
    });

    it.each([["maxResponseBytes"], ["maxTaskBytes"], ["maxPendingRequests"]])(
      "1.37.0 を名乗って %s が無ければ落とす",
      async (member) => {
        expect(said(await run({ conformsTo: PROFILE_1_37, settings: settings137(without(member)) }))).toEqual([
          [`${SHAPE}.limits-missing`, { member }],
        ]);
      },
    );

    it.each([
      ["0", 0, "0"],
      ["負の数", -1, "-1"],
      ["小数", 1.5, "1.5"],
      ["文字列", "5000", "string"],
      ["null", null, "null"],
      ["配列", [5000], "array"],
    ])("1.37.0 を名乗って maxPendingRequests が %s なら落とす", async (_label, value, found) => {
      expect(
        said(await run({ conformsTo: PROFILE_1_37, settings: settings137({ ...LIMITS, maxPendingRequests: value }) })),
      ).toEqual([[`${SHAPE}.limits-not-positive-integer`, { member: "maxPendingRequests", found }]]);
    });

    it("maxWarcBytes の欠けは browserhive/warc-files の 1 件だけで、この rule は言わない（同じ欠けを 2 件にしない）", async () => {
      const options = { conformsTo: PROFILE_1_37, settings: settings137(without("maxWarcBytes")) };
      expect(await run(options)).toEqual([]);
      const warcFiles = await runFor(tmpDir, options, "browserhive/warc-files", "browserhive", { major: 35, minor: 0, patch: 0 });
      expect(warcFiles.filter((i) => i.messageKey === "browserhive/warc-files.max-warc-bytes")).toHaveLength(1);
    });

    it("1.36.0 を名乗る archive には当てない —— 無くても、形が違っても", async () => {
      expect(await run({ conformsTo: PROFILE_1_36, settings: settings137(without("maxPendingRequests")) })).toEqual([]);
      expect(
        await run({ conformsTo: PROFILE_1_36, settings: settings137({ ...LIMITS, maxPendingRequests: "many" }) }),
      ).toEqual([]);
    });

    it("バージョンを名乗らない archive には当てない", async () => {
      expect(await run({ settings: goodSettings() })).toEqual([]);
    });
  });
});

describe("browserhive/url-policies", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-blocklist-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = (options: FixtureOptions, version?: typeof V8): Promise<Issue[]> =>
    runFor(tmpDir, options, POLICIES, "browserhive", version);

  /**
   * **この rule の要。** 空の配列は「効いていたパターンが無い」という積極的な
   * 主張なので、通さなければならない。落とすと、正しく申告したアーカイブが
   * 罰せられる。
   */
  it("空の配列を通す —— それが「濾していない」の綴り", async () => {
    expect(await run({ settings: goodSettings({ urlPolicies: [] }) })).toEqual([]);
  });

  it("policy が並んでいても通す", async () => {
    expect(
      await run({
        settings: goodSettings({
          urlPolicies: [
            { pattern: "*://*.google-analytics.com/*", action: "no-archive" },
            { pattern: "*://*.doubleclick.net/*", action: "deny" },
          ],
        }),
      }),
    ).toEqual([]);
  });

  it("no-body も通す", async () => {
    expect(
      await run({
        settings: goodSettings({
          urlPolicies: [{ pattern: "*://cdn.site.test/*", action: "no-body" }],
        }),
      }),
    ).toEqual([]);
  });

  /**
   * 不在と空は別物。不在は何も述べていないので落とす —— 読み手は
   * 「何も要求しなかったページ」と「記録しないことにした取り込み」を
   * 区別できないままになる。
   */
  it("member ごと無ければ落とす", async () => {
    const issues = await run({ settings: settingsWithout("urlPolicies") });
    expect(issues.map((i) => i.messageKey)).toEqual([`${POLICIES}.absent`]);
  });

  it("配列でなければ落とす", async () => {
    const issues = await run({ settings: goodSettings({ urlPolicies: "*://*/*" }) });
    expect(issues.map((i) => i.messageKey)).toEqual([`${POLICIES}.not-array`]);
  });

  it("pattern が文字列でない項目があれば落とす", async () => {
    const issues = await run({
      settings: goodSettings({
        urlPolicies: [
          { pattern: 1, action: "deny" },
          { pattern: "*://ok/*", action: "deny" },
          "*://not-an-object/*",
        ],
      }),
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.messageKey).toBe(`${POLICIES}.bad-pattern`);
    expect(issues[0]?.params?.["count"]).toBe("2");
  });

  /**
   * **action がこの rule のもう 1 つの要。** 送られたかどうかを述べるのはこの欄で、
   * 読めない値が入っていると archive は「何かを落とした」までしか言えなくなる。
   */
  it("このバージョンが定めていない action があれば落とす", async () => {
    const issues = await run({
      settings: goodSettings({
        urlPolicies: [
          { pattern: "*://a/*", action: "drop" },
          { pattern: "*://b/*", action: "block" },
          { pattern: "*://c/*", action: "deny" },
        ],
      }),
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.messageKey).toBe(`${POLICIES}.unknown-action`);
    // 種類ごとに 1 件へ畳む。整列してあるので出力が安定する。
    expect(issues[0]?.params?.["found"]).toBe("block, drop");
  });

  it("8.0.0 未満の browserhive では走らない", async () => {
    expect(
      await run({ settings: settingsWithout("urlPolicies") }, { major: 7, minor: 9, patch: 9 }),
    ).toEqual([]);
  });
});
