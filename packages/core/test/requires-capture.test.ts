// @module-tag engine
/**
 * BrowserHive を名乗る WACZ にだけ当てる rule (`applicability.requiresCapture`。CAPTURE-33)。
 *
 * 名乗らない WACZ (`browserhive:capture` が無い) では走らせず、`skipped` に `not-declared` で残し、`passed` に
 * 数えない。以前は rule の中で黙って指摘 0 件で返し、報告は「通った」と言っていた。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProfileSelector } from "@wacz-validator/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import type { Report, ValidationRule } from "../src/validate/domain.js";
import { ok } from "../src/result.js";
import { WaczReader } from "../src/wacz/reader.js";
import { fileTransport } from "../src/wacz/transport.js";
import { buildWacz } from "./fixtures/generator.js";

let dir: string;
let plain: string;
let declared: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wacz-validator-requires-capture-"));
  plain = join(dir, "plain.wacz");
  declared = join(dir, "declared.wacz");
  await writeFile(plain, (await buildWacz()).bytes);
  await writeFile(declared, (await buildWacz({ conformsTo: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/" })).bytes);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const run = async (path: string, rules: readonly ValidationRule[], profile = "browserhive"): Promise<Report> => {
  const reader = await WaczReader.open(fileTransport(path as never));
  try {
    const selector = parseProfileSelector(profile);
    if (selector === null) throw new Error("bad selector");
    const result = await runValidation(reader, { validatorVersion: "0.0.0", rules, profile: selector });
    if (!result.ok) throw new Error("unreachable");
    return result.value;
  } finally {
    await reader.close();
  }
};

/** 指摘を 1 件も出さない作り物の rule (走れば passed)。 */
const quiet = (name: string, requiresCapture: boolean): ValidationRule => ({
  name,
  descriptionKey: `${name}.desc`,
  conformance: "MUST",
  docs: [{ label: "spec", url: { en: `https://example.test/${name}` } }],
  applicability: { excludeProfiles: ["spec", "lenient"], ...(requiresCapture && { requiresCapture }) },
  run: () => Promise.resolve(ok([])),
});

describe("requiresCapture", () => {
  const rules = [quiet("t/needs-capture", true), quiet("t/any", false)];

  it("名乗らない WACZ では走らせず、skipped に not-declared で残し、passed に数えない", async () => {
    const report = await run(plain, rules);
    expect(report.skipped).toEqual([{ rule: "t/needs-capture", reason: "not-declared" }]);
    expect(report.rules.map((r) => [r.rule, r.outcome, r.reason])).toEqual([
      ["t/needs-capture", "skipped", "not-declared"],
      ["t/any", "passed", undefined],
    ]);
    expect(report.summary.passed).toBe(1);
  });

  it("名乗る WACZ では走る", async () => {
    const report = await run(declared, rules);
    expect(report.skipped).toBeUndefined();
    expect(report.rules.map((r) => r.outcome)).toEqual(["passed", "passed"]);
    expect(report.summary.passed).toBe(2);
  });

  it("本物の rule でも、名乗らない WACZ に browserhive の profile を当てると、名乗りの要る rule は passed に入らない", async () => {
    const report = await run(plain, DEFAULT_RULES);
    const needs = DEFAULT_RULES.filter((r) => r.applicability?.requiresCapture === true).map((r) => r.name);
    expect(needs.length).toBeGreaterThan(0);
    const passed = new Set(report.rules.filter((r) => r.outcome === "passed").map((r) => r.rule));
    for (const name of needs) expect(passed.has(name), name).toBe(false);
    expect(report.skipped?.map((s) => s.rule).sort()).toEqual([...needs].sort());
  });

  it("spec の profile では、名乗りの要る rule は profile で外れたまま (skipped に載らない)", async () => {
    const report = await run(plain, DEFAULT_RULES, "spec");
    expect(report.skipped).toBeUndefined();
  });
});
