// @module-tag engine
/**
 * `browserhive/document-recorded` のテスト。
 *
 * 守っている主張は BrowserHive WARC Profile 1.1.0（写し）と 1.3.0（スクリーンショット）の metadata の `document-record`:
 * 写した文書を届けた `response` の記録が capture に在れば名指し、無ければ書かない。無い時に、その文書の URL を
 * warning で言う（CAPTURE-599）。
 *
 * 標本は、主の写しと絵の resource と metadata の組と、datapackage の `snapshots`・`screenshots` の項目だけを持つ。
 * ほかの rule が言う食い違い（ページ一覧・索引など）は、この rule の issue だけを見るので効かない。どの組も、結果を
 * 分ける 1 点だけを変えた対で書き、issue は丸ごと（場所も）比べる。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProfileSelector } from "@wacz-validator/contract";
import { parseReportSource, type Issue, type IssueLocation, type Report } from "../src/validate/domain.js";
import { runValidation } from "../src/validate/engine.js";
import { DEFAULT_RULES } from "../src/validate/rules/index.js";
import { fileTransport } from "../src/wacz/transport.js";
import { WaczReader } from "../src/wacz/reader.js";
import {
  buildWacz,
  responseRecordId,
  type FixtureOptions,
  type WarcMetadataSpec,
  type WarcRecordInfo,
  type WarcResourceSpec,
} from "./fixtures/generator.js";

const RULE = "browserhive/document-recorded";
const WACZ_1_16 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.16.0/";
const WACZ_1_17 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.17.0/";
const WACZ_1_30 = "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.30.0/";
const MAIN = "archive/data.warc.gz";

const DOC_A = "https://site.test/";
const DOC_B = "https://site.test/results";

/** 写しか絵 1 枚の、archive に現れる値。 */
interface Shot {
  readonly kind: "snapshot" | "screenshot";
  readonly stage: "after-load" | "after-capture-scripts";
  readonly documentUri: string;
  /** `WARC-Record-ID` の中の URI（山括弧なし）。 */
  readonly record: string;
  /** metadata の `document-record`。省けば書かない。 */
  readonly documentRecord?: string;
  /** metadata に足す欄（子フレームの写しの `frame`・`parent` など）。 */
  readonly extra?: Readonly<Record<string, string>>;
}

const DATE = "2026-11-02T01:20:05.118Z";
const uriOf = (s: Shot): string => `urn:browserhive:${s.kind}:${s.stage}:${s.documentUri.split("#", 1)[0] ?? ""}`;
const resourceOf = (s: Shot): WarcResourceSpec => ({
  uri: uriOf(s),
  date: DATE,
  recordId: `<${s.record}>`,
  body: s.kind === "snapshot" ? "<!DOCTYPE html><html><head></head><body></body></html>" : "RIFF",
  ...(s.kind === "screenshot" && { contentType: "image/webp" }),
});
const metadataOf = (s: Shot): WarcMetadataSpec => ({
  uri: uriOf(s),
  date: DATE,
  refersTo: `<${s.record}>`,
  fields: {
    [s.kind]: s.stage,
    "document-uri": s.documentUri,
    ...(s.documentRecord !== undefined && { "document-record": s.documentRecord }),
    ...(s.kind === "snapshot" ? { "secrets-replaced": "0" } : { viewport: "1280x800", "device-pixel-ratio": "1", "image-size": "1280x800" }),
    ...s.extra,
  },
});
const entryOf = (s: Shot): Record<string, unknown> => ({ stage: s.stage, url: uriOf(s), date: DATE, record: s.record, bytes: 1 });

const snap = (over: Partial<Shot> = {}): Shot => ({
  kind: "snapshot",
  stage: "after-load",
  documentUri: DOC_A,
  record: "urn:uuid:5e0f6a3c-2d7b-4f1e-9a8c-1b2d3e4f5a6b",
  ...over,
});
const shot = (over: Partial<Shot> = {}): Shot => ({
  kind: "screenshot",
  stage: "after-load",
  documentUri: DOC_A,
  record: "urn:uuid:8f3a1c7e-52d4-4b9a-b6e0-1d7c9a4f2e35",
  ...over,
});

/** 写しと絵を並べた archive。項目は渡した順に `snapshots`・`screenshots` へ。 */
const archive = (shots: readonly Shot[], over: Partial<FixtureOptions> = {}): FixtureOptions => ({
  software: "browserhive/35.0.0",
  conformsTo: WACZ_1_30,
  warcResponses: [{ uri: DOC_A, mime: "text/html", body: "<!DOCTYPE html><title>Shop</title>" }],
  warcResources: shots.map(resourceOf),
  warcMetadata: shots.map(metadataOf),
  snapshots: shots.filter((s) => s.kind === "snapshot").map(entryOf),
  screenshots: shots.filter((s) => s.kind === "screenshot").map(entryOf),
  ...over,
});

/** 主の本の中の、`n` 番目（0 始まり）の metadata の記録の位置。 */
const metadataAt = (records: readonly WarcRecordInfo[], n = 0): IssueLocation => {
  const found = records.filter((r) => r.type === "metadata")[n];
  if (found === undefined) throw new Error(`no metadata record #${String(n)}`);
  return { entry: MAIN, offset: found.offset };
};

const missing = (url: string, stages: string, location: IssueLocation): Issue => ({
  rule: RULE,
  severity: "warning",
  messageKey: `${RULE}.missing`,
  params: { url, stages },
  location,
});

describe("browserhive/document-recorded", () => {
  let tmpDir: string;
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "wacz-validator-document-recorded-"));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  const reportOf = async (
    options: FixtureOptions,
    selector: ProfileSelector = { name: "browserhive" },
  ): Promise<{ report: Report; records: WarcRecordInfo[] }> => {
    const { bytes, warcRecords } = await buildWacz(options);
    const path = join(tmpDir, "fixture.wacz");
    await writeFile(path, bytes);
    const source = parseReportSource(path);
    if (!source.ok || source.value.kind !== "file") throw new Error("unreachable");
    const reader = await WaczReader.open(fileTransport(source.value.path));
    try {
      const result = await runValidation(reader, { validatorVersion: "0.0.0", rules: DEFAULT_RULES, profile: selector });
      if (!result.ok) throw new Error("runValidation returned err — unreachable");
      return { report: result.value, records: warcRecords };
    } finally {
      await reader.close();
    }
  };
  /** この rule の issue と、主の本の記録の位置。 */
  const runWith = async (
    options: FixtureOptions,
    selector?: ProfileSelector,
  ): Promise<{ issues: Issue[]; records: WarcRecordInfo[] }> => {
    const { report, records } = await reportOf(options, selector);
    return { issues: report.issues.filter((i) => i.rule === RULE), records };
  };
  const run = async (options: FixtureOptions): Promise<Issue[]> => (await runWith(options)).issues;

  describe("主の写しの文書", () => {
    it("document-record が無く document-uri が http(s) なら warning 1 件", async () => {
      const { issues, records } = await runWith(archive([snap()]));
      expect(issues).toEqual([missing(DOC_A, "snapshot: after-load", metadataAt(records))]);
    });

    it("document-record が在る response を名指せば 0 件", async () => {
      expect(await run(archive([snap({ documentRecord: responseRecordId(0) })]))).toEqual([]);
    });

    it("pushState の形（document-uri が応答の URL と違い fragment を持つ）でも、document-record が在れば 0 件", async () => {
      expect(await run(archive([snap({ documentUri: `${DOC_B}#top`, documentRecord: responseRecordId(0) })]))).toEqual([]);
    });

    it("同じ pushState の形で document-record だけが無ければ、fragment を除いた URL で 1 件", async () => {
      const { issues, records } = await runWith(archive([snap({ documentUri: `${DOC_B}#top` })]));
      expect(issues).toEqual([missing(DOC_B, "snapshot: after-load", metadataAt(records))]);
    });

    it.each(["about:blank", "chrome-error://chromewebdata/", "data:text/html,hi"])(
      "http(s) でない文書（%s）は、document-record が無くても言わない",
      async (documentUri) => {
        expect(await run(archive([snap({ documentUri })]))).toEqual([]);
      },
    );

    it("scheme の大小は問わない（HTTPS: の文書は言う）", async () => {
      const { issues, records } = await runWith(archive([snap({ documentUri: "HTTPS://site.test/" })]));
      expect(issues).toEqual([missing("HTTPS://site.test/", "snapshot: after-load", metadataAt(records))]);
    });

    it("document-uri の無い metadata は飛ばす（欠けは browserhive/snapshots が言う）", async () => {
      const s = snap();
      const { "document-uri": _dropped, ...fields } = metadataOf(s).fields;
      expect(await run(archive([s], { warcMetadata: [{ ...metadataOf(s), fields }] }))).toEqual([]);
    });

    it("撮らなかった項目（skipped）は見ない", async () => {
      expect(await run(archive([], { snapshots: [{ stage: "after-load", skipped: "too-large" }] }))).toEqual([]);
    });
  });

  describe("子フレームの写しには当てない", () => {
    /** 子フレームの写しの metadata（frame・parent の欄を持つ）。 */
    const child = snap({
      record: "urn:uuid:2b7d9e14-6a3c-4f8b-9e1d-5c0a7b3f8e26",
      documentUri: "https://site.test/frame",
      extra: { frame: "1", parent: "0" },
    });

    it("frames の項目が名指す子の写しは、document-record が無くても言わない", async () => {
      const main = snap({ documentRecord: responseRecordId(0) });
      const options = archive([main, child], {
        snapshots: [{ ...entryOf(main), frames: [{ frame: 1, parent: 0, url: uriOf(child), record: child.record }] }],
      });
      expect(await run(options)).toEqual([]);
    });

    it("同じ metadata を主の項目が名指せば言う —— 見るのは主の項目だけ", async () => {
      const { issues, records } = await runWith(archive([child]));
      expect(issues).toEqual([missing("https://site.test/frame", "snapshot: after-load", metadataAt(records))]);
    });
  });

  describe("スクリーンショットとまとめ", () => {
    it("同じ文書の写しと絵は 1 件にまとめ、時点を並べ、場所は先に読んだ写しの metadata", async () => {
      const { issues, records } = await runWith(archive([snap(), shot()]));
      expect(issues).toEqual([missing(DOC_A, "snapshot: after-load, screenshot: after-load", metadataAt(records, 0))]);
    });

    it("時点ごとに文書が違えば、それぞれの場所で 2 件", async () => {
      const later = snap({ stage: "after-capture-scripts", documentUri: DOC_B, record: "urn:uuid:d6874c5c-9710-40d4-9fb8-ceb24bb0dfc8" });
      const { issues, records } = await runWith(archive([snap(), later]));
      expect(issues).toEqual([
        missing(DOC_A, "snapshot: after-load", metadataAt(records, 0)),
        missing(DOC_B, "snapshot: after-capture-scripts", metadataAt(records, 1)),
      ]);
    });

    it("写しを撮らず絵だけの時点も、絵の metadata で言う", async () => {
      const { issues, records } = await runWith(
        archive([shot()], { snapshots: [{ stage: "after-load", skipped: "too-large" }] }),
      );
      expect(issues).toEqual([missing(DOC_A, "screenshot: after-load", metadataAt(records))]);
    });

    it("絵の metadata の欄は大小を問わず読む（browserhive/screenshots と同じ）: Document-Record が在る response を名指せば 0 件", async () => {
      const s = shot();
      const { "document-uri": uri, ...rest } = metadataOf(s).fields;
      const fields = { ...rest, "Document-URI": uri ?? "", "Document-Record": responseRecordId(0) };
      const options = archive([s], {
        warcMetadata: [{ ...metadataOf(s), fields }],
        snapshots: [{ stage: "after-load", skipped: "too-large" }],
      });
      expect(await run(options)).toEqual([]);
    });

    it("同じ大文字の綴りで Document-Record だけが無ければ、絵の metadata で 1 件", async () => {
      const s = shot();
      const { "document-uri": uri, ...rest } = metadataOf(s).fields;
      const options = archive([s], {
        warcMetadata: [{ ...metadataOf(s), fields: { ...rest, "Document-URI": uri ?? "" } }],
        snapshots: [{ stage: "after-load", skipped: "too-large" }],
      });
      const { issues, records } = await runWith(options);
      expect(issues).toEqual([missing(DOC_A, "screenshot: after-load", metadataAt(records))]);
    });

    it("同じ絵に document-record が在れば 0 件", async () => {
      const options = archive([shot({ documentRecord: responseRecordId(0) })], {
        snapshots: [{ stage: "after-load", skipped: "too-large" }],
      });
      expect(await run(options)).toEqual([]);
    });
  });

  describe("当てる archive", () => {
    it("WACZ Profile 1.17.0 を名乗る archive には当たる", async () => {
      expect(await run(archive([snap()], { conformsTo: WACZ_1_17 }))).toHaveLength(1);
    });

    it("1.16.0 を名乗る archive には当てない", async () => {
      expect(await run(archive([snap()], { conformsTo: WACZ_1_16 }))).toEqual([]);
    });

    it("conformsTo を持たない archive には当てない", async () => {
      const { conformsTo: _dropped, ...options } = archive([snap()]);
      expect(await run(options)).toEqual([]);
    });

    it("conformsTo が読めない archive には当てない", async () => {
      expect(await run(archive([snap()], { conformsTo: "not-a-profile" }))).toEqual([]);
    });

    it.each(["spec", "lenient"] as const)("%s の profile では走らない（excluded）", async (name) => {
      const { report } = await reportOf(archive([snap()]), { name });
      expect(report.rules.find((r) => r.rule === RULE)?.outcome).toBe("excluded");
      expect(report.issues.filter((i) => i.rule === RULE)).toEqual([]);
    });

    it("browserhive の profile では走る", async () => {
      const { report } = await reportOf(archive([snap()]));
      expect(report.rules.find((r) => r.rule === RULE)?.outcome).toBe("warned");
    });
  });
});
