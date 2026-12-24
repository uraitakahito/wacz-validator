// @module-tag warc
/**
 * `warc/truncated` の試験。HTTP の Content-Length より本文が短い response に WARC-Truncated が在るか。
 *
 * 鳴らない見本は、鳴る見本から 1 か所だけ変える: 状態（204・304）・見出し（Transfer-Encoding・Content-Encoding）・
 * 分割の番号・要求の方法（HEAD）・要求の向き（Concurrent-To を応答に書く・要求に書く）・要求の有無・WARC-Truncated。
 */
import { describe, expect, it } from "vitest";
import type { RuleProfile } from "../src/validate/domain.js";
import type { FixtureOptions, WarcRequestSpec } from "./fixtures/generator.js";
import { firedWarc11Rules, rawRecord, reportFor } from "./fixtures/warc11.js";

const RULE = "warc/truncated";
const URI = "https://site.test/big.bin";
const RESPONSE_ID = "<urn:uuid:00000000-0000-0000-0000-000000004000>";
const REQUEST_ID = "<urn:uuid:00000000-0000-0000-0000-000000004001>";

interface ResponseSpec {
  status?: string;
  head?: readonly string[];
  fields?: readonly string[];
  /** 応答の側に書く Concurrent-To（要求を指す）。 */
  concurrentTo?: string;
}

/** HTTP の Content-Length が 100 なのに、本文が 10 バイトの応答。 */
const response = ({ status = "200 OK", head = ["Content-Length: 100"], fields = [], concurrentTo }: ResponseSpec = {}): Buffer => {
  const block = `HTTP/1.1 ${status}\r\nContent-Type: application/octet-stream\r\n${head.map((h) => `${h}\r\n`).join("")}\r\n0123456789`;
  return rawRecord(
    [
      "WARC/1.1",
      "WARC-Type: response",
      `WARC-Record-ID: ${RESPONSE_ID}`,
      "WARC-Date: 2026-05-13T00:00:00Z",
      `WARC-Target-URI: ${URI}`,
      "WARC-IP-Address: 192.0.2.1",
      ...(concurrentTo === undefined ? [] : [`WARC-Concurrent-To: ${concurrentTo}`]),
      ...fields,
      "Content-Type: application/http;msgtype=response",
      `Content-Length: ${String(Buffer.byteLength(block))}`,
    ],
    block,
  );
};

const request = (over: Partial<WarcRequestSpec> = {}): WarcRequestSpec => ({ uri: URI, recordId: REQUEST_ID, concurrentTo: RESPONSE_ID, ...over });

const archive = (raw: Buffer, requests: readonly WarcRequestSpec[] = [request()]): FixtureOptions => ({
  warcRequests: [...requests],
  warcRawMembers: [raw],
});

const found = async (options: FixtureOptions, profile: RuleProfile = "spec"): Promise<string[]> =>
  (await reportFor(options, profile)).issues
    .filter((i) => i.rule === RULE)
    .map((i) => [i.severity, i.messageKey.slice(RULE.length + 1), i.params?.["declared"], i.params?.["actual"]].join(" "));

describe("warc/truncated", () => {
  it("本文が HTTP の Content-Length より短く、印が無い GET の応答に言う（この rule だけ。browserhive で error・lenient で info）", async () => {
    const report = await reportFor(archive(response()));
    expect(firedWarc11Rules(report)).toEqual([RULE]);
    expect(await found(archive(response()))).toEqual(["warning unmarked 100 10"]);
    expect(await found(archive(response()), "browserhive")).toEqual(["error unmarked 100 10"]);
    expect(await found(archive(response()), "lenient")).toEqual(["info unmarked 100 10"]);
  });

  it("Concurrent-To が応答の側にだけ在っても、要求を見つけて言う", async () => {
    const options = archive(response({ concurrentTo: REQUEST_ID }), [{ uri: URI, recordId: REQUEST_ID }]);
    expect(await found(options)).toEqual(["warning unmarked 100 10"]);
  });

  it("WARC-Truncated の在る応答と、長さの合う応答には言わない", async () => {
    expect(await found(archive(response({ fields: ["WARC-Truncated: length"] })))).toEqual([]);
    expect(await found(archive(response({ head: ["Content-Length: 10"] })))).toEqual([]);
    expect(await found(archive(response({ head: ["Content-Length: 5"] })))).toEqual([]);
  });

  it("本文を送らない状態・符号化した応答・分割した記録には言わない", async () => {
    expect(await found(archive(response({ status: "204 No Content" })))).toEqual([]);
    expect(await found(archive(response({ status: "304 Not Modified" })))).toEqual([]);
    expect(await found(archive(response({ head: ["Content-Length: 100", "Transfer-Encoding: chunked"] })))).toEqual([]);
    expect(await found(archive(response({ head: ["Content-Length: 100", "Content-Encoding: gzip"] })))).toEqual([]);
    expect(await found(archive(response({ fields: ["WARC-Segment-Number: 1"] })))).toEqual([]);
  });

  it("HEAD の要求への応答と、要求の見つからない応答には言わない", async () => {
    expect(await found(archive(response(), [request({ method: "HEAD" })]))).toEqual([]);
    expect(await found(archive(response({ concurrentTo: REQUEST_ID }), [{ uri: URI, recordId: REQUEST_ID, method: "HEAD" }]))).toEqual([]);
    expect(await found(archive(response(), []))).toEqual([]);
  });
});
