/**
 * Rule: browserhive/service-workers (error · browserhive profile 限定 · WACZ Profile 1.39.0 から)
 *
 * BrowserHive WACZ Profile 1.39.0 は、ページの要求に service worker を答えさせず（迂回）、service worker 自身の交信を
 * 記録する。それに伴う 2 つの MUST を見る。
 *
 *   - `browserhive:capture.serviceWorkerScripts` が在り、同じ URL を 2 度持たない（取り込みの間に動いていた service
 *     worker の script。空は「動いていなかった」）。1.39.0 では URL の文字列の配列、1.40.0 からは script ごとの object の
 *     配列で、`url` は文字列（方針と伏せた文書の時は書かないので、在れば文字列であることだけを見る）
 *   - 索引（`indexes/index.cdxj`）の行の `target` は `"service_worker"` か `"shared_worker"` だけで、鍵と時刻を同じくする
 *     行どうしでは、`target` を持たない行が持つ行より後ろに来る。読み手（wabac）は同じ URL・同じ秒の同じ種類の行の最後を
 *     残すので、並びが逆だと、worker が同じ秒に同じ URL を取って同じ種類の答えを受けた時に、ページの受けた応答でなく
 *     worker の応答が配られうる。照らすのは隣り合う行だけ: 索引は鍵と時刻で整列しているので（`cdxj/*` が見る）、
 *     同じ鍵と時刻の行は隣り合う
 *
 * どの行がページの木の応答で、どの行が worker の応答かは、`target` の有無でしか言えない。だから「worker の行が
 * `target` を持つか」は、ここでは見られない（WARC の記録はどの target の物かを持たない）。
 *
 * **archive 自身の宣言 (`conformsTo`) で分ける。** 1.38.0 までを名乗る archive には、`serviceWorkerScripts` も索引の
 * `target` も定められていない（今の dev と保管庫の WACZ を error にしない）。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.40.0/#service-worker-scripts
 *       https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.39.0/#archive-files
 */
import { ok } from "../../result.js";
import { parseCdxj } from "../../wacz/cdxj-parser.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/service-workers";
const CDXJ_ENTRY = "indexes/index.cdxj";
const TARGETS: ReadonlySet<string> = new Set(["service_worker", "shared_worker"]);

export const browserhiveServiceWorkersRule: ValidationRule = {
  name: "browserhive/service-workers",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §serviceWorkerScripts",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.40.0/#service-worker-scripts",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.40.0/ja/#service-worker-scripts",
      },
    },
    {
      label: "BrowserHive WACZ Profile §Archive files",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.39.0/#archive-files",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.39.0/ja/#archive-files",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 39)) return ok([]);
    const issues: Issue[] = [];

    const scripts = capture["serviceWorkerScripts"];
    // 1.40.0 から script ごとの object（url は書かないことがある）。1.39.0 は URL の文字列。
    const objects = profileAtLeast(capture["conformsTo"], 1, 40);
    const shapeKey = objects ? `${RULE}.scripts-not-objects` : `${RULE}.scripts-not-strings`;
    if (scripts === undefined) {
      issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.scripts-missing`, params: {} });
    } else if (!Array.isArray(scripts)) {
      issues.push({ rule: RULE, severity: "error", messageKey: shapeKey, params: {} });
    } else {
      const urls: string[] = [];
      let shapeBroken = false;
      for (const item of scripts as unknown[]) {
        const url: unknown = objects ? (isRecord(item) ? item["url"] : null) : item;
        if (objects && url === undefined) continue;
        if (typeof url === "string") urls.push(url);
        else shapeBroken = true;
      }
      if (shapeBroken) issues.push({ rule: RULE, severity: "error", messageKey: shapeKey, params: {} });
      const seen = new Set<string>();
      for (const url of urls) {
        if (seen.has(url)) issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.scripts-duplicate`, params: { url } });
        seen.add(url);
      }
    }

    const buf = await wacz.readEntry(CDXJ_ENTRY);
    // 索引が無い・読めないことは cdxj/* の規則が言う。
    if (buf) {
      const { entries } = parseCdxj(buf.toString("utf-8"));
      let previous: { key: string; target: boolean } | undefined;
      for (const entry of entries) {
        const target = entry.fields["target"];
        if (target !== undefined && (typeof target !== "string" || !TARGETS.has(target))) {
          issues.push({
            rule: RULE,
            severity: "error",
            messageKey: `${RULE}.bad-target`,
            params: { surt: entry.surt, value: typeof target === "string" ? target : JSON.stringify(target) },
            location: { entry: CDXJ_ENTRY },
          });
        }
        const key = `${entry.surt} ${entry.timestamp}`;
        const has = target !== undefined;
        if (previous?.key === key && !previous.target && has) {
          issues.push({
            rule: RULE,
            severity: "error",
            messageKey: `${RULE}.page-line-first`,
            params: { surt: entry.surt, timestamp: entry.timestamp },
            location: { entry: CDXJ_ENTRY },
          });
        }
        previous = { key, target: has };
      }
    }
    return ok(issues);
  },
};
