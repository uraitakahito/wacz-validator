/**
 * Rule: warc/recording-complete(info / warning · browserhive profile 限定)
 *
 * 一部の producer(browserhive)は、失敗した / 途中で打ち切った HTTP 取得を
 * 通常の `response` レコードではなく `WARC-Type: metadata` レコードとして
 * 記録する。body は `application/warc-fields`(`incomplete: true` /
 * `reason: loadingFailed` / `truncated: ...` / `action: ...` の key:value 行)。本ルールは
 * その metadata を数え、`response` を分母にした「未完了比率」を可視化する
 * (info、比率が高ければ warning)。`details.recording` に内訳とサンプル URL を
 * 載せ、TUI の Recording health パネルが描画する。
 *
 * **方針で省いたもの (blocked) は未完了に数えない。** `deny`・`no-archive` の要求と、
 * `url-policy`・`content-type` で省いた本文は、要求者が頼んだ省略で、記録の欠けではない。
 * 隠す値を含むので落とした本文 (`secret`。BrowserHive WARC Profile 1.2.0) も同じ —— 要求者がそのシークレットを残すと頼まなかった結果。
 * 以前は数えていて、`deny` しか当たらない archive にも「未完了」の warning が出ていた。
 * 内訳 (`byReason.blocked`) とサンプルには残すので、何を省いたかは見えるまま。
 *
 * **開かせなかったウィンドウの記録（`window` の欄。BrowserHive WACZ Profile 1.12.0）も数えない。** 要求を出していないので、取得の記録ではない。
 * 内訳にもサンプルにも入れない。形は `browserhive/window-shape` が見る。
 *
 * **DOM の写しの metadata（`snapshot` の欄。BrowserHive WARC Profile 1.1.0）も数えない。** 写しの `resource` が何かを
 * 言う記録で、取得の記録ではない。WARC Profile は、読み手がこれを本文の無い応答や止めた要求の記録として数えることを
 * 禁じる（MUST NOT）。`truncated`・`action`・`reason` のどれも持たないので、飛ばさなければ「未完了」に落ちる。
 * window と同じく、内訳にもサンプルにも入れない。写しの辻褄は `browserhive/snapshots` が見る。子フレームの写しの
 * metadata（WARC Profile 1.5.0）も `snapshot` の欄を持つので、同じく数えない（辻褄は `browserhive/frame-snapshots`）。
 *
 * **スクリーンショットの metadata（`screenshot` の欄。BrowserHive WARC Profile 1.3.0）も数えない。** 写しの metadata と
 * 同じ形の、絵の `resource` が何かを言うレコードで、WARC Profile は同じことを読み手に禁じる（MUST NOT）。辻褄は
 * `browserhive/screenshots` が見る。
 *
 * 規格との関係: この metadata 慣習は WARC 1.1・WACZ 1.1.1 の規格そのものではなく
 * browserhive 固有。よって `applicability.excludeProfiles` で
 * `spec` / `lenient` を除外し、`--profile browserhive` のときだけ走る。
 * 未完了レコードは「実際に起きた HTTP の正しい記録」で spec 違反ではない
 * ため、severity は info/warning(error にしない)。
 */
import { ok } from "../../result.js";
import { getHeader, parseWarcRecord } from "../../wacz/warc-header.js";
import { iterateWarcMembers } from "../../wacz/warc-iter.js";
import type { Issue, ValidationRule } from "../domain.js";
import { fieldRecord, parseWarcFieldsBody } from "../../wacz/named-fields.js";

/** 未完了比率がこれを超えたら info から warning に上げる。 */
const WARN_RATIO = 0.1;

type Reason = "failed" | "incomplete" | "truncated" | "unintercepted" | "unrecorded" | "blocked";

/**
 * metadata の fields から未完了の種別を判定する。
 *
 * 本文を省いた理由は `truncated` の欄に入る (browserhive の `buildMetadataRecord` が最初から
 * そう書いている)。以前ここは `skipBodyReason` を読んでいて、browserhive が一度も書いたことの
 * 無い欄だったので、切り詰めも方針の省略もすべて "incomplete" に落ちていた —— fixture に
 * 理由付きの記録が無く、気づかれなかった。
 *
 * - `truncated` が `too-large` / `task-cap`: 上限で落とした本文 ("truncated")
 * - `truncated` が `not-intercepted`: 届いたのにバイト列で読めなかった本文 ("unintercepted"。WACZ Profile 1.13.0)
 * - `truncated` が `content-type` / `url-policy`: 方針で省いた本文 ("blocked")
 * - `truncated` が `secret`: 隠す値を含むので落とした本文 ("blocked"。WARC Profile 1.2.0)
 * - `action` が `deny` / `no-archive`: 方針で記録しなかった要求 ("blocked")
 * - `reason: loadingFailed`: 失敗 ("failed")
 * - `reason: not-recorded`: producer が見出しを見たのに交信を記録しなかった要求 ("unrecorded"。WARC Profile 1.13.0)。
 *   `count` の数だけの要求を表す
 * - 残りは未完了 ("incomplete")
 */
const classify = (f: Record<string, string>): Reason => {
  const truncated = f["truncated"];
  if (truncated === "too-large" || truncated === "task-cap") return "truncated";
  if (truncated === "not-intercepted") return "unintercepted";
  if (truncated === "content-type" || truncated === "url-policy" || truncated === "secret") return "blocked";
  if (f["action"] === "deny" || f["action"] === "no-archive") return "blocked";
  if (f["reason"] === "loadingFailed") return "failed";
  if (f["reason"] === "not-recorded") return "unrecorded";
  return "incomplete"; // reason: "stop-while-pending" 等(stop 時の in-flight ドレイン)
};

export const warcRecordingCompleteRule: ValidationRule = {
  name: "warc/recording-complete",
  descriptionKey: "warc/recording-complete.desc",
  conformance: "MAY",
  docs: [
      {
        label: "WARC 1.1 §metadata",
        url: {
          en: "https://uraitakahito.github.io/warc-specifications/specifications/warc-format/warc-1.1-annotated/#metadata",
        },
      },
  ],
  // 規格外の producer 指標。browserhive profile のときだけ走る。
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    // 下の classify() が読む `truncated` の "too-large" / "task-cap" は
    // browserhive v1.11.0 (PR #281 / #282) で入った値。metadata 慣習そのもの
    // は v1.4.0 からあるが、それ未満の archive にこの分類を当てると、
    // 切り詰められた応答を "incomplete" に丸めて数字が静かに嘘になる。
    // 誤った内訳を出すくらいなら走らせない — 落としたことは Report.skipped
    // に残るので、読者は「問題なし」と「見ていない」を区別できる。
    profileVersions: { browserhive: ">=1.11.0" },
  },

  run: async (wacz) => {
    // WARC 不在は resource-hashes / required-files が cover。本が何本でも、数えるのは全部の和。
    const buffers: Buffer[] = [];
    for (const entry of wacz.warcEntries()) {
      const buf = await wacz.readEntry(entry);
      if (buf) buffers.push(buf);
    }
    if (buffers.length === 0) return ok([]);

    let responses = 0;
    const byReason: Record<Reason, number> = { failed: 0, incomplete: 0, truncated: 0, unintercepted: 0, unrecorded: 0, blocked: 0 };
    // 案3 で metadata に追加された `resourceType` / `blockedReason` 内訳。
    // 旧 producer のレコードには無いので空のまま残る(欠落 ≠ 0 件の種別)。
    const byResourceType: Record<string, number> = {};
    const byBlockedReason: Record<string, number> = {};
    const samples: { url: string; reason: Reason; resourceType?: string }[] = [];

    for (const member of buffers.flatMap((buf) => Array.from(iterateWarcMembers(buf, { loose: true })))) {
      const record = parseWarcRecord(member.raw);
      if (!record) continue;
      const type = (getHeader(record, "WARC-Type") ?? "").toLowerCase();
      if (type === "response") {
        responses += 1;
        continue;
      }
      if (type !== "metadata") continue;
      const fields = fieldRecord(parseWarcFieldsBody(record.body).fields);
      // 開かせなかったウィンドウの記録（WACZ Profile 1.12.0）、DOM の写しの metadata（WARC Profile 1.1.0）、スクリーンショットの
      // metadata（WARC Profile 1.3.0）は、取得の記録ではない。未完了にも、方針の省略にも数えない。
      if (fields["window"] !== undefined || fields["snapshot"] !== undefined || fields["screenshot"] !== undefined) continue;
      const reason = classify(fields);
      // `not-recorded` の記録は、同じ URL・target・method・status の要求を `count` 本まとめる (WARC Profile 1.13.0)。
      // 1 以上の整数でない count は 1 と読む。ほかの reason の count は読まない (WARC Profile 1.13.0)。
      const raw = fields["count"] ?? "1";
      const count = reason === "unrecorded" && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : 1;
      byReason[reason] += count;
      // 内訳も、未完了の和と同じく count の数だけ数える。
      const rt = fields["resourceType"];
      if (rt) byResourceType[rt] = (byResourceType[rt] ?? 0) + count;
      const br = fields["blockedReason"];
      if (br) byBlockedReason[br] = (byBlockedReason[br] ?? 0) + count;
      if (samples.length < 10) {
        samples.push({
          url: getHeader(record, "WARC-Target-URI") ?? "?",
          reason,
          ...(rt ? { resourceType: rt } : {}),
        });
      }
    }

    // blocked は数えない (上の説明)。内訳には残す。
    const incomplete = byReason.failed + byReason.incomplete + byReason.truncated + byReason.unintercepted + byReason.unrecorded;
    if (incomplete === 0) return ok([]);

    const ratio = incomplete / (responses + incomplete);
    const percent = Math.round(ratio * 100);
    const issues: Issue[] = [
      {
        rule: "warc/recording-complete",
        severity: ratio > WARN_RATIO ? "warning" : "info",
        messageKey: "warc/recording-complete.incomplete",
        params: { incomplete, total: responses + incomplete, percent },
        details: {
          recording: { responses, incomplete, percent, byReason, byResourceType, byBlockedReason, samples },
        },
      },
    ];
    return ok(issues);
  },
};
