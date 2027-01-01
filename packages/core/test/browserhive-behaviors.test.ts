// @module-tag engine
/**
 * `browserhive/behaviors-shape` のテスト。
 *
 * この rule が守っているのは 1 つの向きだけの主張:
 *
 *   `settings.behaviors` が **リクエスト由来** と述べた behavior は、すべて
 *   `behaviors/custom.jsonl` に source を持つ。
 *
 * **逆は求めない。** ここが要点で、対応する項目を持たない行が在ってよい ——
 * 持ち込まれた source は runtime のバンドルに連結され `register(<class 式>)` として
 * 評価されるので、そのあと `isMatch()` が false を返して `run()` が呼ばれなくても、
 * class 式そのものはページ上で走っている。1 対 1 を求めると、**実行されたコードを
 * 記録したアーカイブを不適合にしてしまう**。
 *
 * `behaviors/` の不在も違反ではない。behavior を注入しなかった取り込みでは
 * エントリごと無いのが正しい形。
 *
 * ここまでは、WACZ Profile 1.31.0 までの archive (名乗りが無い archive も) の決まり。1.32.0 からは、
 * 行が `source` か `digest` のちょうどどちらか 1 つを持ち、項目と行が同じ顔ぶれで同じ順に並ぶ
 * (逆も求める)。下の「WACZ Profile 1.32.0 から」の組が、境の両側を見る。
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

const RULE = "browserhive/behaviors-shape";
const V86 = { major: 8, minor: 6, patch: 0 };

/** browserhive のアーカイブであることを示すだけの最小の目録。 */
const minimalInventory: Record<string, unknown> = {
  profile: "browserhive:storage/1",
  stage: "after-behaviors",
  valuesRecorded: false,
  origins: [],
};

const settingsWith = (
  behaviors: { id: string; origin: string }[],
): Record<string, unknown> => ({
  signature: "none",
  viewport: { width: 1280, height: 800 },
  devicePixelRatios: [1],
  session: "isolated",
  behaviors,
  limits: { maxResponseBytes: 20_971_520, maxTaskBytes: 209_715_200 },
  urlPolicies: [],
  contentTypePolicies: [],
});

const line = (id: string): Record<string, unknown> => ({
  profile: "browserhive:behaviors/1",
  id,
  source: `class { static id = '${id}'; }`,
});

const runFor = async (
  tmpDir: string,
  options: FixtureOptions,
  profile: RuleProfile = "browserhive",
  version: { major: number; minor: number; patch: number } = V86,
): Promise<Issue[]> => {
  const { bytes } = await buildWacz({ storage: minimalInventory, ...options });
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
    return result.value.issues.filter((i) => i.rule === RULE);
  } finally {
    await reader.close();
  }
};

describe("browserhive/behaviors-shape", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-behaviors-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = (options: FixtureOptions, version?: typeof V86): Promise<Issue[]> =>
    runFor(tmpDir, options, "browserhive", version);

  it("持ち込みを置かなかったアーカイブには何も言わない", async () => {
    expect(
      await run({ settings: settingsWith([{ id: "autoscroll", origin: "builtin" }]) }),
    ).toEqual([]);
  });

  it("申告した持ち込みに source が在れば通す", async () => {
    expect(
      await run({
        settings: settingsWith([
          { id: "autoscroll", origin: "builtin" },
          { id: "x.test:one", origin: "custom" },
        ]),
        behaviorsCustom: [line("x.test:one")],
      }),
    ).toEqual([]);
  });

  /**
   * **これがこの rule の存在理由。** source はリクエストと共に届いたもので、
   * 応答を捨てた時点で他のどこからも取り出せない。settings が「リクエスト由来の
   * コードが走った」と述べながら中身を持たないアーカイブは、辿れない主張をしている。
   */
  it("申告した持ち込みの source が無ければ落とす", async () => {
    const issues = await run({
      settings: settingsWith([{ id: "x.test:one", origin: "custom" }]),
      behaviorsCustom: [line("y.test:two")],
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.source-missing`]);
    expect(issues[0]?.params?.["id"]).toBe("x.test:one");
  });

  it("エントリごと無ければ、申告のぶんだけ落とす", async () => {
    const issues = await run({
      settings: settingsWith([{ id: "x.test:one", origin: "custom" }]),
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.missing-entry`]);
  });

  /**
   * **逆は求めない。** 対応する項目を持たない行は正しい ——
   * ページに置かれ、`isMatch()` が断り、`run()` は呼ばれなかった behavior。
   * class 式そのものは走っているので、記録するのが正しい。
   *
   * `browserhive-behaviors-shape.ts` に「present の各 id が declared に在ること」を
   * 足すと、ここが赤くなる。
   */
  it("走らなかった持ち込みの行だけが在っても通す", async () => {
    expect(
      await run({
        settings: settingsWith([{ id: "autoscroll", origin: "builtin" }]),
        behaviorsCustom: [line("never-matched:one")],
      }),
    ).toEqual([]);
  });

  it("JSON として読めない行を落とす", async () => {
    const issues = await run({
      settings: settingsWith([]),
      behaviorsCustom: "not json at all\n",
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.not-json`]);
  });

  /**
   * バージョンが違えば、下の member 検査は別の規則を当てていることになる。
   * 判断の材料が無いので打ち切る —— member 不足としては報告しない。
   */
  it("知らないバージョンを名乗る行は、そこで打ち切る", async () => {
    const issues = await run({
      settings: settingsWith([]),
      behaviorsCustom: [{ profile: "browserhive:behaviors/9", id: "a" }],
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.unknown-profile`]);
  });

  it.each(["profile", "id", "source"])("必須 member %s を落としたら落とす", async (member) => {
    const full = line("x.test:one");
    const partial = Object.fromEntries(Object.entries(full).filter(([k]) => k !== member));
    const issues = await run({ settings: settingsWith([]), behaviorsCustom: [partial] });
    // profile を落とした行は unknown-profile で打ち切る。それ以外は member 不足。
    expect(issues.map((i) => i.messageKey)).toContain(
      member === "profile" ? `${RULE}.unknown-profile` : `${RULE}.missing-member`,
    );
  });

  /**
   * バージョンの下限。`behaviors/` は browserhive 8.6.0 で入ったので、それ未満の
   * アーカイブに 1.5.0 の MUST を当てて落とすのは検証器として誤り。
   */
  it("8.6.0 未満のアーカイブには当てない", async () => {
    const broken: FixtureOptions = {
      settings: settingsWith([{ id: "x.test:one", origin: "custom" }]),
    };
    // 8.6.0 なら落ちる形であることを先に確かめる。落ちない形でバージョンだけ下げても、
    // 「見ていない」と「問題なし」が区別できない。
    expect((await run(broken)).length).toBeGreaterThan(0);
    expect(await run(broken, { major: 8, minor: 5, patch: 0 })).toEqual([]);
  });

  it("source が空の行を落とす", async () => {
    const issues = await run({
      settings: settingsWith([{ id: "x.test:one", origin: "custom" }]),
      behaviorsCustom: [{ ...line("x.test:one"), source: "" }],
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.empty-source`]);
  });

  /**
   * 前のバージョンの archive には、`digest` の行を認めない。そのバージョンの行は `source` を持つ。
   */
  it("1.31.0 の archive の、source の無い digest の行を落とす", async () => {
    const issues = await run({
      conformsTo: WACZ_1_31,
      settings: settingsWith([{ id: "hidden-1", origin: "custom" }]),
      behaviorsCustom: [{ profile: "browserhive:behaviors/1", id: "hidden-1", digest: DIGEST }],
    });
    expect(issues.map((i) => i.messageKey)).toEqual([`${RULE}.missing-member`]);
  });
});

const WACZ_1_31 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.31.0/";
const WACZ_1_32 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/";
/** WACZ Profile 1.32.0 §withheld-sources の見本の値。 */
const DIGEST = "sha256:84a728d86d57dc3ba3f7ff356192c49a7a4389342bffdc279031cf712ffaf032";

const entry = (id: string, archive?: string): Record<string, unknown> => ({
  id,
  origin: "custom",
  ...(archive !== undefined && { archive }),
});
const sourceLine = (id: string): Record<string, unknown> => ({
  profile: "browserhive:behaviors/2",
  id,
  source: `document.title = '${id}';`,
});
const digestLine = (id: string, digest: string = DIGEST): Record<string, unknown> => ({
  profile: "browserhive:behaviors/2",
  id,
  digest,
});

describe("browserhive/behaviors-shape: WACZ Profile 1.32.0 から", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-behaviors-132-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = (
    behaviors: Record<string, unknown>[],
    behaviorsCustom: FixtureOptions["behaviorsCustom"],
    conformsTo: string = WACZ_1_32,
  ): Promise<Issue[]> =>
    runFor(tmpDir, {
      conformsTo,
      settings: settingsWith(behaviors as { id: string; origin: string }[]),
      ...(behaviorsCustom !== undefined && { behaviorsCustom }),
    });
  const keys = (issues: Issue[]): string[] => issues.map((i) => i.messageKey);

  it("source の行と digest の行が、項目と同じ順に並んでいれば通す", async () => {
    expect(
      await run(
        [{ id: "autoscroll", origin: "builtin" }, entry("x.test:one", "source"), entry("hidden-1", "digest")],
        [sourceLine("x.test:one"), digestLine("hidden-1")],
      ),
    ).toEqual([]);
  });

  /**
   * 境の両側。1.32.0 の形の行は、1.31.0 を名乗る archive では「知らないバージョン」になり、
   * 1.31.0 の形の行は、1.32.0 を名乗る archive で同じく落ちる。
   */
  it("行の profile は、archive が名乗るバージョンで決まる", async () => {
    const behaviors = [entry("x.test:one", "source")];
    expect(keys(await run(behaviors, [sourceLine("x.test:one")], WACZ_1_31))).toContain(
      `${RULE}.unknown-profile`,
    );
    expect(keys(await run(behaviors, [line("x.test:one")], WACZ_1_32))).toContain(
      `${RULE}.unknown-profile`,
    );
    // 名乗りの無い archive は、前のバージョンの決まりで読む。
    expect(
      await runFor(tmpDir, {
        settings: settingsWith([{ id: "x.test:one", origin: "custom" }]),
        behaviorsCustom: [line("x.test:one")],
      }),
    ).toEqual([]);
  });

  it("source と digest の両方を持つ行を落とす", async () => {
    const issues = await run(
      [entry("hidden-1", "digest")],
      [{ ...digestLine("hidden-1"), source: "document.title;" }],
    );
    expect(keys(issues)).toEqual([`${RULE}.source-and-digest`]);
  });

  it("source も digest も無い行を落とす", async () => {
    const issues = await run(
      [entry("hidden-1", "digest")],
      [{ profile: "browserhive:behaviors/2", id: "hidden-1" }],
    );
    expect(keys(issues)).toEqual([`${RULE}.missing-member`]);
    expect(issues[0]?.params?.["members"]).toBe("source / digest");
  });

  it.each([
    ["大文字の 16 進", `sha256:${"A".repeat(64)}`],
    ["接頭辞が無い", "a".repeat(64)],
    ["短い", `sha256:${"a".repeat(63)}`],
    ["base32", "sha256:LFLTDUYPOCIOVYR2E4GAGQ3M4SCC2MZXMNHXJ2OGCPDNQ3WPLQMA"],
  ])("digest の形が違えば落とす: %s", async (_name, digest) => {
    const issues = await run([entry("hidden-1", "digest")], [digestLine("hidden-1", digest)]);
    expect(keys(issues)).toEqual([`${RULE}.digest-form`]);
  });

  it("項目に archive が無ければ落とす", async () => {
    const issues = await run([entry("x.test:one")], [sourceLine("x.test:one")]);
    expect(keys(issues)).toEqual([`${RULE}.archive-missing`]);
  });

  /**
   * 項目が「source を持つ」と述べるのに行が digest、またはその逆。設定だけを読んだ読み手が、
   * パッケージに無いコードを在ると信じる (または逆) ことになる。
   */
  it.each([
    ["source", digestLine("x.test:one")],
    ["digest", sourceLine("x.test:one")],
  ])("項目の archive が %s なのに、行が持つ物が違えば落とす", async (archive, written) => {
    const issues = await run([entry("x.test:one", archive)], [written]);
    expect(keys(issues)).toEqual([`${RULE}.archive-mismatch`]);
  });

  /**
   * 1.32.0 は、項目を「ページに置いた物」と決めた。行と同じ条件なので、**逆も求める** ——
   * 1.31.0 までと違う所。
   */
  it("項目を持たない行を落とす (1.31.0 までは通していた)", async () => {
    const issues = await run([], [sourceLine("never-listed:one")]);
    expect(keys(issues)).toEqual([`${RULE}.line-without-entry`]);
  });

  it("行を持たない項目を落とす", async () => {
    const issues = await run(
      [entry("x.test:one", "source"), entry("hidden-1", "digest")],
      [sourceLine("x.test:one")],
    );
    expect(keys(issues)).toEqual([`${RULE}.source-missing`]);
    expect(issues[0]?.params?.["id"]).toBe("hidden-1");
  });

  it("顔ぶれが同じで順だけ違えば、1 度だけ言う", async () => {
    const issues = await run(
      [entry("a", "source"), entry("b", "source")],
      [sourceLine("b"), sourceLine("a")],
    );
    expect(keys(issues)).toEqual([`${RULE}.order`]);
  });

  it("同じ名前が 2 度出ても、数が合えば通す", async () => {
    expect(
      await run(
        [entry("hidden-1", "digest"), entry("hidden-1", "digest")],
        [digestLine("hidden-1"), digestLine("hidden-1")],
      ),
    ).toEqual([]);
  });

  it("エントリごと無ければ、申告のぶんだけ落とす", async () => {
    const issues = await run([entry("hidden-1", "digest")], undefined);
    expect(keys(issues)).toEqual([`${RULE}.missing-entry`]);
  });

  /**
   * 仕様は member の数で言う。値が文字列でない member も、在れば 1 つに数える ——
   * `"source": null` と `digest` を並べた行は、digest の行として通してはいけない。
   */
  it.each([
    ["source が null で digest が在る", { source: null, digest: DIGEST }],
    ["source が在って digest が数", { source: "document.title;", digest: 123 }],
  ])("member を 2 つとも持つ行を落とす: %s", async (_name, members) => {
    const issues = await run(
      [entry("hidden-1", "digest")],
      [{ profile: "browserhive:behaviors/2", id: "hidden-1", ...members }],
    );
    expect(keys(issues)).toEqual([`${RULE}.source-and-digest`]);
  });

  it("在る member が文字列でなければ落とす", async () => {
    const issues = await run(
      [entry("hidden-1", "digest")],
      [{ profile: "browserhive:behaviors/2", id: "hidden-1", digest: 123 }],
    );
    expect(keys(issues)).toEqual([`${RULE}.not-a-string`]);
    expect(issues[0]?.params?.["members"]).toBe("digest");
  });

  /**
   * **1 回の報告で言い切る。** 欠けや余りが在っても、組になった物の archive の食い違いと順の違いを言う。
   * 欠けを直して流し直すまで次の誤りが出ない、という形にしない。
   */
  it("行の欠けが在っても、組になった物の archive の食い違いを言う", async () => {
    const issues = await run([entry("a", "source"), entry("b", "digest")], [digestLine("a")]);
    expect(keys(issues).sort()).toEqual([`${RULE}.archive-mismatch`, `${RULE}.source-missing`].sort());
  });

  it("順が違っていても、組になった物の archive の食い違いを言う", async () => {
    const issues = await run(
      [entry("a", "source"), entry("b", "source")],
      [digestLine("b"), digestLine("a")],
    );
    expect(keys(issues).sort()).toEqual(
      [`${RULE}.archive-mismatch`, `${RULE}.archive-mismatch`, `${RULE}.order`].sort(),
    );
  });

  it("行の余りが在っても、組になった物の順の違いを言う", async () => {
    const issues = await run(
      [entry("a", "source"), entry("b", "source")],
      [sourceLine("b"), sourceLine("a"), sourceLine("c")],
    );
    expect(keys(issues).sort()).toEqual([`${RULE}.line-without-entry`, `${RULE}.order`].sort());
  });
});
