// @module-tag engine
/**
 * `browserhive/preload-shape` のテスト。
 *
 * この rule が守る主張は 2 つ:
 *
 *   1. `preload/scripts.jsonl` が在ることと、`settings.preload` が空でないことは、1 つの主張として揃う。
 *      preload のスクリプトは何も報告できないので、パッケージが述べなければ、持ち込まれなかったのと
 *      区別が付かない
 *   2. 項目は、すべて行を持つ。1.32.0 からは、行が `source` か `digest` のちょうどどちらか 1 つを持ち、
 *      項目と行が同じ顔ぶれで同じ順に並び、項目の `archive` が行の持つ物と合う
 *
 * 記録は WACZ Profile 1.8.0 で入ったので、それより前のバージョンを名乗る archive と、名乗りの無い archive には当てない。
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

const RULE = "browserhive/preload-shape";
const WACZ_1_7 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.7.0/";
const WACZ_1_8 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.8.0/";
const WACZ_1_31 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.31.0/";
const WACZ_1_32 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/";
/** WACZ Profile 1.32.0 §withheld-sources の見本の値。 */
const DIGEST = "sha256:84a728d86d57dc3ba3f7ff356192c49a7a4389342bffdc279031cf712ffaf032";

/** browserhive のアーカイブであることを示すだけの最小の目録。 */
const minimalInventory: Record<string, unknown> = {
  profile: "browserhive:storage/1",
  stage: "after-behaviors",
  valuesRecorded: false,
  origins: [],
};

/** `preload` を渡さなければ、member ごと持たない設定になる。 */
const settingsWith = (preload?: Record<string, unknown>[]): Record<string, unknown> => ({
  signature: "none",
  viewport: { width: 1280, height: 800 },
  devicePixelRatios: [1],
  session: "isolated",
  behaviors: [],
  ...(preload !== undefined && { preload }),
  limits: { maxResponseBytes: 20_971_520, maxTaskBytes: 209_715_200 },
  urlPolicies: [],
  contentTypePolicies: [],
});

const oldLine = (id: string): Record<string, unknown> => ({
  profile: "browserhive:preload/1",
  id,
  source: `window.__seen = '${id}';`,
});
const sourceLine = (id: string): Record<string, unknown> => ({
  profile: "browserhive:preload/2",
  id,
  source: `window.__seen = '${id}';`,
});
const digestLine = (id: string, digest: string = DIGEST): Record<string, unknown> => ({
  profile: "browserhive:preload/2",
  id,
  digest,
});

describe("browserhive/preload-shape", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-preload-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const run = async (options: FixtureOptions, profile: "browserhive" | "spec" = "browserhive"): Promise<Issue[]> => {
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
        profile: { name: profile },
      });
      if (!result.ok) throw new Error("runValidation returned err — unreachable");
      return result.value.issues.filter((i) => i.rule === RULE);
    } finally {
      await reader.close();
    }
  };
  const keys = (issues: Issue[]): string[] => issues.map((i) => i.messageKey);

  describe("1.8.0 から 1.31.0 まで", () => {
    it("持ち込まれなかった archive (空の member・ファイル無し) には何も言わない", async () => {
      expect(await run({ conformsTo: WACZ_1_31, settings: settingsWith([]) })).toEqual([]);
    });

    it("項目と行が揃っていれば通す", async () => {
      expect(
        await run({
          conformsTo: WACZ_1_31,
          settings: settingsWith([{ id: "hide-webdriver" }]),
          preloadScripts: [oldLine("hide-webdriver")],
        }),
      ).toEqual([]);
    });

    /**
     * **これがこの rule の存在理由の片方。** 項目が在るのにファイルが無ければ、パッケージは
     * 「遷移の前にコードが走った」と述べながら、そのコードを持たない。
     */
    it("項目が在るのにファイルが無ければ、項目のぶんだけ落とす", async () => {
      const issues = await run({
        conformsTo: WACZ_1_31,
        settings: settingsWith([{ id: "a" }, { id: "b" }]),
      });
      expect(keys(issues)).toEqual([`${RULE}.missing-entry`, `${RULE}.missing-entry`]);
    });

    /**
     * もう片方。ファイルだけが在ると、設定だけを読んだ読み手は「1 本も持ち込まれなかった」と信じる。
     */
    it("ファイルが在るのに settings.preload が空の配列なら落とす", async () => {
      const issues = await run({
        conformsTo: WACZ_1_31,
        settings: settingsWith([]),
        preloadScripts: [oldLine("hide-webdriver")],
      });
      expect(keys(issues)).toEqual([`${RULE}.entry-without-member`]);
    });

    /**
     * `settings.preload` は 1.8.0 から必須の member。無ければ、「1 本も持ち込まれなかった」という主張そのものが
     * 無い —— ファイルが在っても無くても咎める。この member を見る rule は、ほかに無い。
     */
    it.each([
      ["ファイルも無い", undefined],
      ["ファイルは在る", [oldLine("hide-webdriver")]],
    ])("settings.preload の member が無ければ落とす: %s", async (_name, preloadScripts) => {
      const issues = await run({
        conformsTo: WACZ_1_31,
        settings: settingsWith(),
        ...(preloadScripts !== undefined && { preloadScripts }),
      });
      expect(keys(issues)).toEqual([`${RULE}.member-missing`]);
    });

    it("項目の行が無ければ落とす", async () => {
      const issues = await run({
        conformsTo: WACZ_1_31,
        settings: settingsWith([{ id: "a" }, { id: "b" }]),
        preloadScripts: [oldLine("a")],
      });
      expect(keys(issues)).toEqual([`${RULE}.source-missing`]);
      expect(issues[0]?.params?.["id"]).toBe("b");
    });

    it("JSON として読めない行・知らないバージョンの行・source の無い行・空の source を落とす", async () => {
      expect(
        keys(
          await run({
            conformsTo: WACZ_1_31,
            settings: settingsWith([{ id: "a" }]),
            preloadScripts: "not json\n",
          }),
        ),
      ).toContain(`${RULE}.not-json`);
      expect(
        keys(
          await run({
            conformsTo: WACZ_1_31,
            settings: settingsWith([{ id: "a" }]),
            preloadScripts: [sourceLine("a")],
          }),
        ),
      ).toContain(`${RULE}.unknown-profile`);
      expect(
        keys(
          await run({
            conformsTo: WACZ_1_31,
            settings: settingsWith([{ id: "a" }]),
            preloadScripts: [{ profile: "browserhive:preload/1", id: "a" }],
          }),
        ),
      ).toEqual([`${RULE}.missing-member`]);
      expect(
        keys(
          await run({
            conformsTo: WACZ_1_31,
            settings: settingsWith([{ id: "a" }]),
            preloadScripts: [{ ...oldLine("a"), source: "" }],
          }),
        ),
      ).toEqual([`${RULE}.empty-source`]);
    });

    /**
     * バージョンの下限。記録は 1.8.0 で入ったので、それより前を名乗る archive と、名乗りの無い archive に
     * この MUST を当てない。落ちる形であることを 1.8.0 で先に確かめる。
     */
    it("1.8.0 より前の archive と、名乗りの無い archive には当てない", async () => {
      const broken: FixtureOptions = { settings: settingsWith([{ id: "a" }]) };
      expect((await run({ ...broken, conformsTo: WACZ_1_8 })).length).toBeGreaterThan(0);
      expect(await run({ ...broken, conformsTo: WACZ_1_7 })).toEqual([]);
      expect(await run(broken)).toEqual([]);
      // member が無い事も、1.8.0 より前には言わない。
      const without: FixtureOptions = { settings: settingsWith() };
      expect((await run({ ...without, conformsTo: WACZ_1_8 })).length).toBeGreaterThan(0);
      expect(await run({ ...without, conformsTo: WACZ_1_7 })).toEqual([]);
      expect(await run(without)).toEqual([]);
    });

    it("spec の profile では当てない", async () => {
      const broken: FixtureOptions = { conformsTo: WACZ_1_31, settings: settingsWith([{ id: "a" }]) };
      expect((await run(broken)).length).toBeGreaterThan(0);
      expect(await run(broken, "spec")).toEqual([]);
    });
  });

  describe("1.32.0 から", () => {
    const at132 = (preload: Record<string, unknown>[], preloadScripts?: FixtureOptions["preloadScripts"]) =>
      run({
        conformsTo: WACZ_1_32,
        settings: settingsWith(preload),
        ...(preloadScripts !== undefined && { preloadScripts }),
      });

    it("source の行と digest の行が、項目と同じ順に並んでいれば通す", async () => {
      expect(
        await at132(
          [
            { id: "hide-webdriver", archive: "source" },
            { id: "hidden-1", archive: "digest" },
          ],
          [sourceLine("hide-webdriver"), digestLine("hidden-1")],
        ),
      ).toEqual([]);
    });

    it("前のバージョンの形の行 (profile /1) を落とす", async () => {
      const issues = await at132([{ id: "a", archive: "source" }], [oldLine("a")]);
      expect(keys(issues)).toContain(`${RULE}.unknown-profile`);
    });

    it("source と digest の両方を持つ行・どちらも無い行を落とす", async () => {
      expect(
        keys(
          await at132(
            [{ id: "hidden-1", archive: "digest" }],
            [{ ...digestLine("hidden-1"), source: "window.x = 1;" }],
          ),
        ),
      ).toEqual([`${RULE}.source-and-digest`]);
      expect(
        keys(
          await at132(
            [{ id: "hidden-1", archive: "digest" }],
            [{ profile: "browserhive:preload/2", id: "hidden-1" }],
          ),
        ),
      ).toEqual([`${RULE}.missing-member`]);
    });

    it("member を 2 つとも持つ行（source が null でも）を落とす", async () => {
      const issues = await at132(
        [{ id: "hidden-1", archive: "digest" }],
        [{ profile: "browserhive:preload/2", id: "hidden-1", source: null, digest: DIGEST }],
      );
      expect(keys(issues)).toEqual([`${RULE}.source-and-digest`]);
    });

    it("digest の形が違えば落とす", async () => {
      const issues = await at132(
        [{ id: "hidden-1", archive: "digest" }],
        [digestLine("hidden-1", `sha256:${"F".repeat(64)}`)],
      );
      expect(keys(issues)).toEqual([`${RULE}.digest-form`]);
    });

    it("項目に archive が無い・行の持つ物と合わない、を落とす", async () => {
      expect(keys(await at132([{ id: "a" }], [sourceLine("a")]))).toEqual([`${RULE}.archive-missing`]);
      expect(keys(await at132([{ id: "a", archive: "source" }], [digestLine("a")]))).toEqual([
        `${RULE}.archive-mismatch`,
      ]);
    });

    it("項目を持たない行・行を持たない項目・順の違いを落とす", async () => {
      expect(
        keys(await at132([{ id: "a", archive: "source" }], [sourceLine("a"), sourceLine("b")])),
      ).toEqual([`${RULE}.line-without-entry`]);
      expect(
        keys(
          await at132(
            [
              { id: "a", archive: "source" },
              { id: "b", archive: "source" },
            ],
            [sourceLine("a")],
          ),
        ),
      ).toEqual([`${RULE}.source-missing`]);
      expect(
        keys(
          await at132(
            [
              { id: "a", archive: "source" },
              { id: "b", archive: "source" },
            ],
            [sourceLine("b"), sourceLine("a")],
          ),
        ),
      ).toEqual([`${RULE}.order`]);
    });
  });
});
