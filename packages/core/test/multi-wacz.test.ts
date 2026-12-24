// @module-tag engine
/**
 * 包んだ束 (`datapackage.json` の `profile` が `multi-wacz-package`。CAPTURE-33) の見方。
 *
 * 外には束の規則 (`multi-wacz/*`) だけを当て、葉の規則は `skipped` に `multi-wacz-package` で残す。中の WACZ は
 * 1 本ずつ今の規則で見て `members` に載せ、`summary` に中の数を足す。葉の WACZ では束の規則は `excluded`。
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { ZipArchive } from "archiver";
import { parseProfileSelector } from "@wacz-validator/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import type { MemberReport, Report, ValidationRule } from "../src/validate/domain.js";
import { renderJson } from "../src/render/json.js";
import { packageNameOf } from "../src/validate/package-name.js";
import { WaczReader } from "../src/wacz/reader.js";
import { fileTransport } from "../src/wacz/transport.js";
import { buildWacz } from "./fixtures/generator.js";

const sha = (b: Buffer): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;

interface Member {
  name: string;
  bytes: Buffer;
  /** zip に入れる時に圧縮する。 */
  deflate?: boolean;
  /** resources に書く hash を替える。 */
  hash?: string;
}

/** 外の zip を組む。中は既定で無圧縮。 */
const bundle = async (members: Member[], extraDatapackage: Record<string, unknown> = {}): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  const collector = new Writable({
    write(chunk: Buffer, _enc, cb): void {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });
  const done = new Promise<void>((resolve) => {
    collector.on("finish", () => {
      resolve();
    });
  });
  const zip = new ZipArchive({ zlib: { level: 6 } });
  zip.pipe(collector);
  const date = new Date("2026-01-01T00:00:00Z");
  for (const m of members) zip.append(m.bytes, { name: m.name, store: m.deflate !== true, date });
  const datapackage = {
    profile: "multi-wacz-package",
    wacz_version: "1.1.1",
    title: "試験の束",
    resources: members.map((m) => ({ name: m.name, path: m.name, hash: m.hash ?? sha(m.bytes), bytes: m.bytes.length })),
    ...extraDatapackage,
  };
  zip.append(Buffer.from(JSON.stringify(datapackage)), { name: "datapackage.json", date });
  await zip.finalize();
  await done;
  return Buffer.concat(chunks);
};

let dir: string;
let n = 0;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wacz-validator-multi-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** 見られた中の報告 (読めなかった 1 本は undefined)。 */
const reportOf = (member: MemberReport | undefined): Report | undefined =>
  member !== undefined && "report" in member ? member.report : undefined;

const validate = async (
  bytes: Buffer,
  profile = "spec",
  rules: readonly ValidationRule[] = DEFAULT_RULES,
): Promise<Report> => {
  const path = join(dir, `b${String(n++)}.wacz`);
  await writeFile(path, bytes);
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

const issueKeys = (report: Report): string[] => report.issues.map((i) => i.messageKey);

describe("multi-wacz-package", () => {
  it("外には束の規則だけを当て、中の WACZ を 1 本ずつ見て、数を足す", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const b = (await buildWacz({ taskId: "b" })).bytes;
    const report = await validate(await bundle([{ name: "a.wacz", bytes: a }, { name: "b.wacz", bytes: b }]));
    // 葉の WACZ の必須の file・profile の値・索引の誤りを、外には出さない
    expect(report.issues).toEqual([]);
    const outcome = new Map(report.rules.map((r) => [r.rule, r]));
    for (const name of ["multi-wacz/members-stored", "multi-wacz/member-hashes", "multi-wacz/members-are-wacz"]) {
      expect(outcome.get(name)?.outcome, name).toBe("passed");
    }
    expect(outcome.get("wacz/required-files")).toMatchObject({ outcome: "skipped", reason: "multi-wacz-package" });
    expect(report.skipped?.every((s) => s.reason === "multi-wacz-package")).toBe(true);
    expect(report.members?.map((m) => [m.name, m.path, reportOf(m)?.source])).toEqual([
      ["a.wacz", "a.wacz", { kind: "file", path: `${report.source.kind === "file" ? report.source.path : ""}#!/a.wacz` }],
      ["b.wacz", "b.wacz", { kind: "file", path: `${report.source.kind === "file" ? report.source.path : ""}#!/b.wacz` }],
    ]);
    const inner = reportOf(report.members?.[0]);
    expect(inner?.summary.failed).toBe(0);
    expect(inner?.members).toBeUndefined();
    // 外の 3 本 + 中の 2 本の passed を足す
    const innerPassed = (report.members ?? []).reduce((sum, m) => sum + (reportOf(m)?.summary.passed ?? 0), 0);
    expect(report.summary.passed).toBe(3 + innerPassed);
  });

  it("中の WACZ の誤りは、束の誤りに数える (CLI の終了コードが拾う)", async () => {
    // datapackage.json しか無い「WACZ」: 中では必須の file の誤りが出る
    const bad = await bundle([], { profile: "data-package", resources: [] });
    const report = await validate(await bundle([{ name: "bad.wacz", bytes: bad }]));
    const inner = reportOf(report.members?.[0]);
    expect(inner?.issues.map((i) => i.rule)).toContain("wacz/required-files");
    expect(inner?.summary.failed).toBeGreaterThan(0);
    expect(report.issues).toEqual([]);
    expect(report.summary.failed).toBe(inner?.summary.failed);
  });

  it("中が圧縮されていれば誤りで、その 1 本は中を見ない", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const report = await validate(await bundle([{ name: "a.wacz", bytes: a, deflate: true }]));
    expect(issueKeys(report)).toContain("multi-wacz/members-stored.compressed");
    expect(report.members).toEqual([]);
    expect(report.summary.failed).toBeGreaterThan(0);
  });

  it("外の hash が中と違えば誤り (外と中を結ぶ照らし)", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const report = await validate(await bundle([{ name: "a.wacz", bytes: a, hash: sha(Buffer.from("other")) }]));
    expect(issueKeys(report)).toContain("multi-wacz/member-hashes.hash-mismatch");
  });

  it("中が zip でなければ・datapackage.json が無ければ・それ自身が束なら誤り", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const nested = await bundle([{ name: "a.wacz", bytes: a }]);
    const report = await validate(
      await bundle([
        { name: "text.wacz", bytes: Buffer.from("zip ではない") },
        { name: "nested.wacz", bytes: nested },
      ]),
    );
    const keys = issueKeys(report);
    expect(keys).toContain("multi-wacz/members-are-wacz.not-zip");
    expect(keys).toContain("multi-wacz/members-are-wacz.nested");
  });

  it("resources に在って zip に無い WACZ は誤り", async () => {
    const report = await validate(
      await bundle([], { resources: [{ name: "gone.wacz", path: "gone.wacz", hash: sha(Buffer.from("x")), bytes: 1 }] }),
    );
    expect(issueKeys(report)).toContain("multi-wacz/members-stored.missing");
  });

  it("resources が無い・空の束は誤り (何も見ずに通さない)", async () => {
    for (const resources of [undefined, []]) {
      const report = await validate(await bundle([], { resources }));
      expect(issueKeys(report)).toContain("multi-wacz/members-stored.no-resources");
      expect(report.summary.failed).toBeGreaterThan(0);
    }
  });

  it("path の無い resources の行は誤り", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const report = await validate(
      await bundle([{ name: "a.wacz", bytes: a }], {
        resources: [{ name: "a.wacz", path: "a.wacz", hash: sha(a), bytes: a.length }, { name: "no-path.wacz" }],
      }),
    );
    expect(issueKeys(report)).toContain("multi-wacz/members-stored.bad-row");
  });

  it("書き出す JSON では、中の報告の指摘と rule も字が解かれている", async () => {
    const bad = await bundle([], { profile: "data-package", resources: [] });
    const report = await validate(await bundle([{ name: "bad.wacz", bytes: bad }]));
    const wire = JSON.parse(renderJson(report, "ja")) as {
      members: { report: { issues: { message?: string }[]; rules: { description?: string; docs: { url: unknown }[] }[] } }[];
    };
    const inner = wire.members[0]?.report;
    expect(inner?.issues.length).toBeGreaterThan(0);
    expect(inner?.issues.every((i) => typeof i.message === "string")).toBe(true);
    expect(inner?.rules.every((r) => typeof r.description === "string")).toBe(true);
    expect(inner?.rules.flatMap((r) => r.docs).every((d) => typeof d.url === "string")).toBe(true);
  });

  it("中の 1 本の検証が投げても、束の報告とほかの中は残り、その 1 本を failed に数える", async () => {
    const a = (await buildWacz({ taskId: "a" })).bytes;
    const b = (await buildWacz({ taskId: "b" })).bytes;
    const throwsOnB: ValidationRule = {
      name: "t/throws-on-b",
      descriptionKey: "t/throws-on-b.desc",
      conformance: "MUST",
      docs: [{ label: "t", url: { en: "https://example.test/t" } }],
      run: (wacz) =>
        packageNameOf(wacz.source) === "b.wacz" ? Promise.reject(new Error("読めない")) : Promise.resolve({ ok: true, value: [] }),
    };
    const report = await validate(
      await bundle([{ name: "a.wacz", bytes: a }, { name: "b.wacz", bytes: b }]),
      "spec",
      [...DEFAULT_RULES, throwsOnB],
    );
    expect(report.members?.map((m) => ("error" in m ? ["error", m.name] : ["report", m.name]))).toEqual([
      ["report", "a.wacz"],
      ["error", "b.wacz"],
    ]);
    expect(report.summary.failed).toBe(1);
  });

  it("中の WACZ の名は、http の source でも #!/ の後ろを見る", () => {
    expect(packageNameOf({ kind: "http", url: "https://store.test/b.multi.wacz#!/a.browserhive.wacz" as never })).toBe(
      "a.browserhive.wacz",
    );
    expect(packageNameOf({ kind: "file", path: "/x/b.multi.wacz#!/a.wacz" as never })).toBe("a.wacz");
    expect(packageNameOf({ kind: "http", url: "https://store.test/b.multi.wacz" as never })).toBe("b.multi.wacz");
  });

  it("葉の WACZ では、束の規則は excluded で、members の key は無い", async () => {
    const report = await validate((await buildWacz()).bytes);
    expect(report.members).toBeUndefined();
    for (const r of report.rules.filter((r) => r.rule.startsWith("multi-wacz/"))) expect(r.outcome).toBe("excluded");
  });
});
