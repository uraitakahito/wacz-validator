// @module-tag warc
/**
 * `warc/record-relations` の試験。記録どうしの関わり（ID の重なり・Concurrent-To の WARC-Date・revisit の
 * Refers-To-*）を、WACZ の全部の本を跨いで見る。
 *
 * 落とす見本と通す見本は 1 か所だけ違う。日時は字でなく時刻として比べるので、精度だけ違う字の組を通す見本に置き、
 * 「字で比べる」実装が緑で通らないようにする。Concurrent-To は片方の向きにだけ書いた見本で、両向きを見る。
 */
import { describe, expect, it } from "vitest";
import type { RuleProfile } from "../src/validate/domain.js";
import { responseRecordId, type FixtureOptions } from "./fixtures/generator.js";
import { firedWarc11Rules, reportFor } from "./fixtures/warc11.js";

const RULE = "warc/record-relations";
const URI = "https://site.test/a";
const RESPONSE = { uri: URI, mime: "text/html", body: "<p>a</p>" };

const found = async (options: FixtureOptions, profile: RuleProfile = "spec"): Promise<string[]> =>
  (await reportFor(options, profile)).issues
    .filter((i) => i.rule === RULE)
    .map((i) => [i.severity, i.messageKey.slice(RULE.length + 1), i.params?.["record"]].join(" "));

describe("warc/record-relations の duplicate-id", () => {
  it("本ごとに違う ID の記録には言わない（生成器は本ごとに ID の組を分ける）", async () => {
    expect(await found({ warcResponses: [RESPONSE], extraWarcs: [{ name: "data-001.warc.gz", responses: [RESPONSE] }] })).toEqual([]);
  });

  it("別の本の記録と同じ ID なら、読んだ順で後の記録に言う（spec で warning・browserhive で error・lenient で info）", async () => {
    const options: FixtureOptions = {
      warcResponses: [RESPONSE],
      extraWarcs: [{ name: "data-001.warc.gz", responses: [{ ...RESPONSE, recordId: responseRecordId(0) }] }],
    };
    const report = await reportFor(options);
    expect(firedWarc11Rules(report)).toEqual([RULE]);
    const issue = report.issues.find((i) => i.rule === RULE);
    expect([issue?.messageKey, issue?.location?.entry, issue?.params?.["first"]]).toEqual([
      `${RULE}.duplicate-id`,
      // 本は entry の名の順に読む（data-001 が data より先）。
      "archive/data.warc.gz",
      "archive/data-001.warc.gz #2",
    ]);
    expect(await found(options, "browserhive")).toEqual(["error duplicate-id 2"]);
    expect(await found(options, "lenient")).toEqual(["info duplicate-id 2"]);
  });
});

describe("warc/record-relations の concurrent-date", () => {
  const exchange = (requestDate: string, responseDate = "2026-05-13T00:00:00Z"): FixtureOptions => ({
    warcResponses: [{ ...RESPONSE, date: responseDate }],
    warcRequests: [{ uri: URI, concurrentTo: responseRecordId(0), date: requestDate }],
  });

  it("同じ時刻なら、精度だけが違う字でも言わない", async () => {
    expect(await found(exchange("2026-05-13T00:00:00Z"))).toEqual([]);
    expect(await found(exchange("2026-05-13T00:00:00.000Z"))).toEqual([]);
    expect(await found(exchange("2026-05-13T00:00:00.5Z", "2026-05-13T00:00:00.500Z"))).toEqual([]);
  });

  it("違う時刻なら、Concurrent-To を書いた記録に言う（browserhive で error）", async () => {
    expect(await found(exchange("2026-05-13T00:00:01Z"))).toEqual(["warning concurrent-date 3"]);
    expect(await found(exchange("2026-05-13T00:00:00.001Z", "2026-05-13T00:00:00.002Z"), "browserhive")).toEqual([
      "error concurrent-date 3",
    ]);
  });

  it("精度の粗い方の粒度で比べる（秒までの字と、小数のある字は、秒が同じなら同じ）", async () => {
    expect(await found(exchange("2026-05-13T00:00:00.999Z"))).toEqual([]);
    expect(await found(exchange("2026-05-13T00:00Z", "2026-05-13T00:00:59Z"))).toEqual([]);
  });

  it("指す記録が WACZ に無ければ比べない", async () => {
    const options: FixtureOptions = {
      warcRequests: [{ uri: URI, concurrentTo: "<urn:uuid:00000000-0000-0000-0000-999999999999>", date: "2030-01-01T00:00:00Z" }],
    };
    expect(await found(options)).toEqual([]);
  });
});

describe("warc/record-relations の refers-to-differs", () => {
  const revisitOf = (over: { refersToTargetUri?: string; refersToDate?: string }): FixtureOptions => ({
    warcResponses: [RESPONSE],
    warcRevisits: [
      {
        uri: URI,
        payloadDigest: `sha256:${"ab".repeat(32)}`,
        refersTo: responseRecordId(0),
        refersToTargetUri: over.refersToTargetUri ?? URI,
        refersToDate: over.refersToDate ?? "2026-05-13T00:00:00Z",
        block: "HTTP/1.1 200 OK\r\n\r\n",
        truncated: "length",
      },
    ],
  });

  it("指す記録の Target-URI と WARC-Date に合えば言わない", async () => {
    expect(await found(revisitOf({}))).toEqual([]);
    expect(await found(revisitOf({ refersToDate: "2026-05-13T00:00:00.000Z" }))).toEqual([]);
  });

  it("違えば info（browserhive で warning）で、どちらの欄かを添える", async () => {
    const report = await reportFor(revisitOf({ refersToTargetUri: "https://site.test/b", refersToDate: "2026-05-14T00:00:00Z" }));
    expect(firedWarc11Rules(report)).toEqual([RULE]);
    expect(report.issues.filter((i) => i.rule === RULE).map((i) => [i.severity, i.params?.["field"], i.params?.["expected"]])).toEqual([
      ["info", "WARC-Refers-To-Target-URI", URI],
      ["info", "WARC-Refers-To-Date", "2026-05-13T00:00:00Z"],
    ]);
    expect(await found(revisitOf({ refersToTargetUri: "https://site.test/b" }), "browserhive")).toEqual(["warning refers-to-differs 3"]);
  });
});
