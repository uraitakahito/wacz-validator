// @module-tag engine
/**
 * `browserhive/digest-form` のテスト。
 *
 * 守っている主張は BrowserHive WARC Profile 1.9.0 の Digests。どの記録の `WARC-Block-Digest`・`WARC-Payload-Digest` も、
 * 値は `sha256:` と小文字の 16 進 64 字。1.8.0 以前を名乗る本（埋めない base32 で書いた）は見ない。
 *
 * **落とす標本と通す標本は 1 か所だけ違う。** 値の書き方、欄の名、記録の種類、warcinfo が名乗るバージョン。どれか 1 つでも
 * 同じ形にすると、「大小を見ない」「Payload しか見ない」「warcinfo を見ない」「バージョンを見ない」のような誤った実装が緑で通る。
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Issue, RuleProfile } from "../src/validate/domain.js";
import { sha256Base32 } from "../src/wacz/digest.js";
import { rawRecord, reportFor } from "./fixtures/warc11.js";

const RULE = "browserhive/digest-form";
const WARC_PROFILE = "https://uraitakahito.github.io/browserhive-warc-spec";
const WARC_1_8 = `${WARC_PROFILE}/1.8.0/`;
const WARC_1_9 = `${WARC_PROFILE}/1.9.0/`;
const WARC_1_10 = `${WARC_PROFILE}/1.10.0/`;
const WARC_2_0 = `${WARC_PROFILE}/2.0.0/`;
const ENTRY = "data-001.warc.gz";
const URI = "https://site.test/start";
const BODY = "<p>hi</p>";

const hex = (text: string): string => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const base32 = (text: string): string => sha256Base32(Buffer.from(text));

const recordId = (n: number): string => `<urn:uuid:00000000-0000-0000-0000-${String(3000 + n).padStart(12, "0")}>`;

/** 先頭の warcinfo。`declared` が null なら `conformsTo` を書かない。`digest` は自分の block の digest の書き方。 */
const warcinfo = (declared: string | null, digest: (text: string) => string = hex): Buffer => {
  const block = ["software: test", ...(declared === null ? [] : [`conformsTo: ${declared}`])]
    .map((line) => `${line}\r\n`)
    .join("");
  return rawRecord(
    [
      "WARC/1.1",
      "WARC-Type: warcinfo",
      `WARC-Record-ID: ${recordId(0)}`,
      "WARC-Date: 2026-12-21T00:00:00Z",
      `WARC-Block-Digest: ${digest(block)}`,
      "Content-Type: application/warc-fields",
      `Content-Length: ${String(Buffer.byteLength(block))}`,
    ],
    block,
  );
};

/** `digests` を持つ resource の記録 1 つ（`["WARC-Payload-Digest", 値]` の並び。同じ欄を 2 度書ける）。 */
const resource = (digests: readonly (readonly [string, string])[], type = "resource", id = 1): Buffer =>
  rawRecord(
    [
      "WARC/1.1",
      `WARC-Type: ${type}`,
      `WARC-Record-ID: ${recordId(id)}`,
      "WARC-Date: 2026-12-21T00:00:00Z",
      `WARC-Target-URI: ${URI}`,
      ...digests.map(([name, value]) => `${name}: ${value}`),
      "Content-Type: text/html",
      `Content-Length: ${String(Buffer.byteLength(BODY))}`,
    ],
    BODY,
  );

/** 正しい形の 2 つの欄。 */
const good = (): [string, string][] => [
  ["WARC-Block-Digest", hex(BODY)],
  ["WARC-Payload-Digest", hex(BODY)],
];

const run = async (members: readonly Buffer[], profile: RuleProfile = "browserhive"): Promise<Issue[]> => {
  const report = await reportFor({ extraWarcs: [{ name: ENTRY, omitWarcinfo: true, rawMembers: [...members] }] }, profile);
  return report.issues.filter((issue) => issue.rule === RULE);
};

/** 言った欄と値。 */
const said = (issues: readonly Issue[]): [unknown, unknown][] => issues.map((issue) => [issue.params?.["field"], issue.params?.["value"]]);

describe("browserhive/digest-form", () => {
  it("1.9.0 を名乗る本で、どの欄も小文字の 16 進なら通る", async () => {
    expect(await run([warcinfo(WARC_1_9), resource(good())])).toEqual([]);
  });

  it.each([
    ["埋めない base32（52 字）", base32(BODY)],
    ["埋めた base32", `${base32(BODY)}====`],
    ["大文字の 16 進", `sha256:${hex(BODY).slice("sha256:".length).toUpperCase()}`],
    ["sha256: が大文字", hex(BODY).replace("sha256:", "SHA256:")],
    ["sha1", `sha1:${createHash("sha1").update(BODY).digest("hex")}`],
    ["63 字", hex(BODY).slice(0, -1)],
    ["65 字", `${hex(BODY)}0`],
  ])("1.9.0 を名乗る本の WARC-Payload-Digest が %s なら落ちる", async (_label, value) => {
    const issues = await run([warcinfo(WARC_1_9), resource([["WARC-Block-Digest", hex(BODY)], ["WARC-Payload-Digest", value]])]);
    expect(said(issues)).toEqual([["WARC-Payload-Digest", value]]);
    expect(issues[0]).toMatchObject({ severity: "error", messageKey: `${RULE}.form`, location: { entry: `archive/${ENTRY}` } });
    expect(issues[0]?.params).toMatchObject({ type: "resource", url: URI });
  });

  it("WARC-Block-Digest も見る", async () => {
    const issues = await run([warcinfo(WARC_1_9), resource([["WARC-Block-Digest", base32(BODY)], ["WARC-Payload-Digest", hex(BODY)]])]);
    expect(said(issues)).toEqual([["WARC-Block-Digest", base32(BODY)]]);
  });

  it("warcinfo 自身の WARC-Block-Digest も見る", async () => {
    const issues = await run([warcinfo(WARC_1_9, base32), resource(good())]);
    expect(said(issues)).toHaveLength(1);
    expect(issues[0]?.params).toMatchObject({ field: "WARC-Block-Digest", type: "warcinfo" });
  });

  it("revisit・metadata・continuation の欄も見る", async () => {
    const issues = await run([
      warcinfo(WARC_1_9),
      resource([["WARC-Payload-Digest", base32(BODY)]], "revisit", 1),
      resource([["WARC-Block-Digest", base32(BODY)]], "metadata", 2),
      resource([["WARC-Payload-Digest", base32(BODY)]], "continuation", 3),
    ]);
    expect(issues.map((issue) => issue.params?.["type"])).toEqual(["revisit", "metadata", "continuation"]);
  });

  it.each([
    ["前が base32・後ろが 16 進", [base32(BODY), hex(BODY)]],
    ["前が 16 進・後ろが base32", [hex(BODY), base32(BODY)]],
  ])("同じ欄が 2 つあれば、どちらの値も見る（%s）", async (_label, values) => {
    const issues = await run([
      warcinfo(WARC_1_9),
      resource(values.map((value) => ["WARC-Payload-Digest", value] as const)),
    ]);
    expect(said(issues)).toEqual([["WARC-Payload-Digest", base32(BODY)]]);
  });

  it("値の後ろの空白は落としてから見る", async () => {
    expect(await run([warcinfo(WARC_1_9), resource([["WARC-Payload-Digest", `${hex(BODY)}  `]])])).toEqual([]);
  });

  it("欄の名の大小は問わない", async () => {
    const issues = await run([warcinfo(WARC_1_9), resource([["warc-payload-digest", base32(BODY)]])]);
    expect(said(issues)).toEqual([["warc-payload-digest", base32(BODY)]]);
  });

  it.each([
    ["1.10.0（字で比べると 1.9.0 より小さい）", WARC_1_10],
    ["2.0.0", WARC_2_0],
  ])("1.9.0 より後のバージョン（%s）を名乗る本も見る", async (_label, declared) => {
    expect(await run([warcinfo(declared), resource([["WARC-Payload-Digest", base32(BODY)]])])).toHaveLength(1);
  });

  it.each([
    ["1.8.0 を名乗る本", warcinfo(WARC_1_8, base32)],
    ["名乗りの無い本", warcinfo(null, base32)],
    ["バージョンでない latest/ を名乗る本", warcinfo(`${WARC_PROFILE}/latest/`, base32)],
  ])("%s は base32 でも見ない", async (_label, first) => {
    expect(await run([first, resource([["WARC-Block-Digest", base32(BODY)], ["WARC-Payload-Digest", base32(BODY)]])])).toEqual([]);
  });

  it("名乗りは本ごとに読む（名乗らない本が名の順で先でも、後ろの 1.9.0 の本を見る）", async () => {
    const base32Only = (): Buffer => resource([["WARC-Payload-Digest", base32(BODY)]]);
    const report = await reportFor(
      {
        extraWarcs: [
          { name: "data-001.warc.gz", omitWarcinfo: true, rawMembers: [warcinfo(WARC_1_8, base32), base32Only()] },
          { name: "data-002.warc.gz", omitWarcinfo: true, rawMembers: [warcinfo(WARC_1_9), base32Only()] },
        ],
      },
      "browserhive",
    );
    const issues = report.issues.filter((issue) => issue.rule === RULE);
    expect(issues.map((issue) => issue.location?.entry)).toEqual(["archive/data-002.warc.gz"]);
  });

  it("先頭が warcinfo でない本は見ない（後ろの warcinfo が 1.9.0 を名乗っても）", async () => {
    expect(await run([resource([["WARC-Payload-Digest", base32(BODY)]]), warcinfo(WARC_1_9, base32)])).toEqual([]);
  });

  it.each<RuleProfile>(["spec", "lenient"])("%s の profile では動かない", async (profile) => {
    expect(await run([warcinfo(WARC_1_9), resource([["WARC-Payload-Digest", base32(BODY)]])], profile)).toEqual([]);
  });

  it("同じ本の同じ言いは 4 件に丸め、残りの数を載せる", async () => {
    const records = [1, 2, 3, 4, 5, 6].map((n) => resource([["WARC-Payload-Digest", base32(BODY)]], "resource", n));
    const issues = await run([warcinfo(WARC_1_9), ...records]);
    expect(issues).toHaveLength(4);
    expect(issues[3]?.params?.["more"]).toBe(2);
  });
});
