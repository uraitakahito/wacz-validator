// @module-tag warc
/**
 * `warc/payload-digest` が照らす記録と照らさない記録の試験。
 *
 * payload は WARC 1.1 の §6 が type ごとに定める。warcinfo と metadata には payload の定義が無く、
 * §5.9 はそこに `WARC-Payload-Digest` を書くこと自体を禁じる（書いてあることは
 * `warc/fields-by-type` が言う）。分割した記録の digest は論理記録全体の payload のもので、
 * 1 つの segment の block とは合わない。どちらも照らさない。conversion は block を payload として照らす。
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Base32, toBase32 } from "../src/wacz/digest.js";
import type { FixtureOptions } from "./fixtures/generator.js";
import { rawRecord, reportFor } from "./fixtures/warc11.js";

const RULE = "warc/payload-digest";
const WRONG = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const digestIssues = async (options: FixtureOptions): Promise<string[]> =>
  (await reportFor(options)).issues.filter((i) => i.rule === RULE).map((i) => i.messageKey.slice(RULE.length + 1));

const conversion = (digest: string, block = "converted text"): Buffer =>
  rawRecord(
    [
      "WARC/1.1",
      "WARC-Type: conversion",
      "WARC-Record-ID: <urn:uuid:00000000-0000-0000-0000-000000000990>",
      "WARC-Date: 2026-05-13T00:00:00Z",
      "WARC-Target-URI: https://site.test/doc.pdf",
      "Content-Type: text/plain",
      `WARC-Payload-Digest: ${digest}`,
      `Content-Length: ${String(Buffer.byteLength(block))}`,
    ],
    block,
  );

describe("warc/payload-digest が照らす記録", () => {
  it("warcinfo と metadata の Payload-Digest は照らさない（書いたことは fields-by-type が言う）", async () => {
    const options: FixtureOptions = {
      warcIncompleteRecords: 1,
      warcRecordPatches: [
        { index: 0, set: { "WARC-Payload-Digest": WRONG } },
        { index: 1, set: { "WARC-Payload-Digest": WRONG } },
      ],
    };
    expect(await digestIssues(options)).toEqual([]);
    const forbidden = (await reportFor(options)).issues.filter((i) => i.messageKey === "warc/fields-by-type.forbidden");
    expect(forbidden.map((i) => i.params?.["type"])).toEqual(["warcinfo", "metadata"]);
  });

  it("分割した記録の Payload-Digest は論理記録のものなので照らさず、照らしていないことを info で告げる", async () => {
    const logical = sha256Base32(Buffer.from("first part, last part"));
    const options: FixtureOptions = {
      warcSegmented: [{ uri: "https://site.test/big", parts: ["first part, ", "last part"] }],
      warcRecordPatches: [
        { index: 1, set: { "WARC-Payload-Digest": logical } },
        { index: 2, set: { "WARC-Payload-Digest": logical } },
      ],
    };
    expect(await digestIssues(options)).toEqual(["segment-not-verified", "segment-not-verified"]);
  });

  it("conversion は block を payload として照らす", async () => {
    expect(await digestIssues({ warcRawMembers: [conversion(sha256Base32(Buffer.from("converted text")))] })).toEqual([]);
    expect(await digestIssues({ warcRawMembers: [conversion(WRONG)] })).toEqual(["mismatch"]);
  });

  it("応答の Payload-Digest は今までどおり照らす", async () => {
    const options: FixtureOptions = {
      payloadDigestBad: true,
      warcResponses: [{ uri: "https://site.test/", mime: "text/html", body: "<p>ok</p>" }],
    };
    expect(await digestIssues(options)).toEqual(["mismatch"]);
  });

  it("payloadDigestBad は応答が無いと組めない（warcinfo に digest を書かない）", async () => {
    await expect(reportFor({ payloadDigestBad: true })).rejects.toThrow(/warcResponses/);
  });
});

describe("warc/payload-digest が読む digest の書き方", () => {
  const BODY = "<p>ok</p>";
  const hex = createHash("sha256").update(BODY).digest("hex");
  const withDigest = (digest: string): FixtureOptions => ({
    warcResponses: [{ uri: "https://site.test/", mime: "text/html", body: BODY }],
    warcRecordPatches: [{ index: 1, set: { "WARC-Payload-Digest": digest } }],
  });

  it("Base16（16 進）の digest も、大文字でも小文字でも照らせる（Scoop は Base16 で書く）", async () => {
    expect(await digestIssues(withDigest(`sha256:${hex}`))).toEqual([]);
    expect(await digestIssues(withDigest(`sha256:${hex.toUpperCase()}`))).toEqual([]);
  });

  it("Base32 は大小と末尾の padding を揃えて読む", async () => {
    const b32 = sha256Base32(Buffer.from(BODY)).slice("sha256:".length);
    expect(await digestIssues(withDigest(`sha256:${b32.toLowerCase()}`))).toEqual([]);
    expect(await digestIssues(withDigest(`sha256:${b32}====`))).toEqual([]);
  });

  it("値が違えば、宣言と同じ書き方の計算値を添えて不一致", async () => {
    const wrong = `sha256:${"0".repeat(64)}`;
    const report = await reportFor(withDigest(wrong));
    const issue = report.issues.find((i) => i.rule === RULE);
    expect(issue?.messageKey).toBe(`${RULE}.mismatch`);
    expect((issue?.details as { actual?: string } | undefined)?.actual).toBe(`sha256:${hex}`);
  });
});

describe("warc/payload-digest が照らす algorithm", () => {
  const BODY = "<p>ok</p>";
  const withDigests = (digests: readonly string[]): FixtureOptions => ({
    warcResponses: digests.map((_, i) => ({ uri: `https://site.test/${String(i)}`, mime: "text/html", body: BODY })),
    // 記録は warcinfo・応答の順に積む。応答の i 番目は index 1 + i。
    warcRecordPatches: digests.map((digest, i) => ({ index: 1 + i, set: { "WARC-Payload-Digest": digest } })),
  });
  const of = (algorithm: string, encoding: "hex" | "base32"): string => {
    const digest = createHash(algorithm).update(BODY).digest();
    return encoding === "hex" ? digest.toString("hex") : toBase32(digest);
  };

  it("sha1・md5・sha512 も照らす（Webrecorder は sha1 の Base32 で書く）。合えば何も言わない", async () => {
    const good = [`sha1:${of("sha1", "base32")}`, `md5:${of("md5", "hex")}`, `sha512:${of("sha512", "hex")}`, `SHA-1:${of("sha1", "base32")}`];
    expect(await digestIssues(withDigests(good))).toEqual([]);
  });

  it("sha1 の値が違えば mismatch（v0.57.0 までは照らさずに info だった）", async () => {
    expect(await digestIssues(withDigests([`sha1:${"A".repeat(32)}`]))).toEqual(["mismatch"]);
  });

  it("計算できない algorithm だけを unverified-algorithm の info で告げ、同じ本では 4 件に丸める", async () => {
    const report = await reportFor(withDigests(Array.from({ length: 5 }, () => "blake3:abcd")));
    const issues = report.issues.filter((i) => i.rule === RULE);
    expect(issues.map((i) => [i.severity, i.messageKey, i.params?.["algo"]])).toEqual(
      Array.from({ length: 4 }, () => ["info", `${RULE}.unverified-algorithm`, "blake3"]),
    );
    expect(issues.at(-1)?.params?.["more"]).toBe(1);
  });
});

describe("warc/payload-digest が照らす本と member（CAPTURE-10 の残り 1）", () => {
  const BODY = "<p>payload</p>";
  const hexOf = (text: string): string => `sha256:${createHash("sha256").update(text).digest("hex")}`;
  /** Payload-Digest を持つ http の response の記録 1 つ。 */
  const response = (id: number, digest: string): Buffer => {
    const block = `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${String(Buffer.byteLength(BODY))}\r\n\r\n${BODY}`;
    return rawRecord(
      [
        "WARC/1.1",
        "WARC-Type: response",
        `WARC-Record-ID: <urn:uuid:00000000-0000-0000-0000-${String(5000 + id).padStart(12, "0")}>`,
        "WARC-Date: 2026-05-13T00:00:00Z",
        `WARC-Target-URI: https://site.test/${String(id)}`,
        "WARC-IP-Address: 192.0.2.1",
        `WARC-Payload-Digest: ${digest}`,
        "Content-Type: application/http;msgtype=response",
        `Content-Length: ${String(Buffer.byteLength(block))}`,
      ],
      block,
    );
  };
  const GOOD = hexOf(BODY);
  const BAD = hexOf("something else");
  const said = async (options: FixtureOptions): Promise<[string, string, unknown][]> =>
    (await reportFor(options)).issues
      .filter((i) => i.rule === RULE)
      .map((i) => [i.severity, i.messageKey.slice(RULE.length + 1), i.params?.["memberIdx"]]);

  it("圧縮していない本の記録も照らす（壊した digest は mismatch・壊していなければ何も言わない）", async () => {
    const plain = (digest: string): FixtureOptions => ({
      extraWarcs: [{ name: "data-001.warc", uncompressed: true, rawMembers: [response(1, digest)] }],
    });
    expect(await said(plain(BAD))).toEqual([["warning", "mismatch", "2"]]);
    expect(await said(plain(GOOD))).toEqual([]);
  });

  it("1 つの gzip の member に入った 2 つ目からの記録も照らす", async () => {
    const two = (digest: string): FixtureOptions => ({ warcRawMembers: [Buffer.concat([response(1, GOOD), response(2, digest)])] });
    // 本の 1 番目は warcinfo なので、member の 2 つ目の記録は本の 3 番目。
    expect(await said(two(BAD))).toEqual([["warning", "mismatch", "3"]]);
    expect(await said(two(GOOD))).toEqual([]);
  });

  it("同じ本の不一致は 4 件に丸め、出す 4 件はみな payload の hex を持つ（捨てる分の hex は走査が持たない）", async () => {
    const members = Array.from({ length: 6 }, (_, i) => response(10 + i, BAD));
    const issues = (await reportFor({ warcRawMembers: members })).issues.filter((i) => i.rule === RULE);
    expect(issues.map((i) => i.params?.["memberIdx"])).toEqual(["2", "3", "4", "5"]);
    expect(issues.at(-1)?.params?.["more"]).toBe(2);
    expect(issues.every((i) => Array.isArray((i.details as { hexPreview?: unknown }).hexPreview))).toBe(true);
  });

  it("照らせない分割の記録は、黙らずに info で告げる（論理記録の digest は 1 つの segment と合わない）", async () => {
    const options: FixtureOptions = {
      warcSegmented: [{ uri: "https://site.test/big", parts: ["first part, ", "last part"] }],
      warcRecordPatches: [{ index: 1, set: { "WARC-Payload-Digest": GOOD } }],
    };
    expect(await said(options)).toEqual([["info", "segment-not-verified", "2"]]);
  });
});
