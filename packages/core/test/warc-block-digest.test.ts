// @module-tag warc
/**
 * `warc/block-digest` の試験。WARC-Block-Digest の値が、記録の block 全体の digest と同じか。
 *
 * 照らし方は `warc/payload-digest` と同じ（`checkLabelledDigest`）。走査が Content-Length で記録を
 * 区切るので、圧縮していない本と、1 つの member に記録が 2 つ在る本も照らせる。
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toBase32 } from "../src/wacz/digest.js";
import type { FixtureOptions } from "./fixtures/generator.js";
import { firedWarc11Rules, metadataHeader, rawRecord, reportFor } from "./fixtures/warc11.js";

const RULE = "warc/block-digest";
const BLOCK = "a: b\r\n";

const hex = (algorithm: string, text: string): string => createHash(algorithm).update(text).digest("hex");
const base32 = (algorithm: string, text: string): string => toBase32(createHash(algorithm).update(text).digest());

/** Block-Digest を持つ metadata の記録。 */
const withBlockDigest = (id: number, digest: string, block = BLOCK): Buffer =>
  rawRecord([...metadataHeader(id, Buffer.byteLength(block)), `WARC-Block-Digest: ${digest}`], block);

const blockIssues = async (options: FixtureOptions): Promise<[string, string, unknown][]> =>
  (await reportFor(options)).issues
    .filter((i) => i.rule === RULE)
    .map((i) => [i.severity, i.messageKey.slice(RULE.length + 1), i.params?.["record"]]);

describe("warc/block-digest が照らす値", () => {
  it("生成器の記録（warcinfo の sha256 の Base32）と、正しい値の記録では鳴らない", async () => {
    expect(await blockIssues({})).toEqual([]);
    const good = [
      `sha256:${hex("sha256", BLOCK)}`,
      `sha1:${base32("sha1", BLOCK)}`,
      `sha1:${hex("sha1", BLOCK).toUpperCase()}`,
      `md5:${hex("md5", BLOCK)}`,
      // MD5 の Base32 は padding つきで 32 字（Base16 と同じ長さ）。`=` で Base32 と分かる。
      `md5:${base32("md5", BLOCK)}======`,
      `sha512:${hex("sha512", BLOCK)}`,
      `SHA-1:${base32("sha1", BLOCK)}`,
    ];
    expect(await blockIssues({ warcRawMembers: good.map((d, i) => withBlockDigest(900 + i, d)) })).toEqual([]);
  });

  it("値が block と違えば warning の mismatch。計算した値は宣言と同じ書き方で添える", async () => {
    const wrong = `sha1:${base32("sha1", "something else")}`;
    const report = await reportFor({ warcRawMembers: [withBlockDigest(901, wrong)] });
    expect(firedWarc11Rules(report)).toEqual([RULE]);
    const issue = report.issues.find((i) => i.rule === RULE);
    expect([issue?.severity, issue?.messageKey, issue?.params?.["record"], issue?.params?.["type"]]).toEqual([
      "warning",
      `${RULE}.mismatch`,
      "2",
      "metadata",
    ]);
    expect((issue?.details as { actual?: string } | undefined)?.actual).toBe(`sha1:${base32("sha1", BLOCK)}`);
  });

  it("計算できない algorithm は info で告げるだけ。同じ本の同じ message は 4 件に丸める", async () => {
    const members = Array.from({ length: 6 }, (_, i) => withBlockDigest(910 + i, "xxh3:0123456789abcdef"));
    const report = await reportFor({ warcRawMembers: members });
    const issues = report.issues.filter((i) => i.rule === RULE);
    expect(issues.map((i) => [i.severity, i.messageKey, i.params?.["algo"]])).toEqual(
      Array.from({ length: 4 }, () => ["info", `${RULE}.unverified-algorithm`, "xxh3"]),
    );
    expect(issues.at(-1)?.params?.["more"]).toBe(2);
  });

  it("圧縮していない本と、1 つの member に記録が 2 つ在る本も照らす", async () => {
    const wrong = `sha256:${hex("sha256", "other")}`;
    const uncompressed = await blockIssues({
      extraWarcs: [{ name: "data-001.warc", uncompressed: true, rawMembers: [withBlockDigest(920, wrong)] }],
    });
    expect(uncompressed).toEqual([["warning", "mismatch", "2"]]);
    const two = Buffer.concat([withBlockDigest(921, `sha256:${hex("sha256", BLOCK)}`), withBlockDigest(922, wrong)]);
    expect(await blockIssues({ warcRawMembers: [two] })).toEqual([["warning", "mismatch", "3"]]);
  });

  it("構造の崩れた記録は照らさない（block の範囲を信じられない）", async () => {
    const wrong = `sha256:${hex("sha256", "other")}`;
    const broken = rawRecord([...metadataHeader(930, 3), `WARC-Block-Digest: ${wrong}`], BLOCK);
    expect(await blockIssues({ warcRawMembers: [broken] })).toEqual([]);
  });
});
