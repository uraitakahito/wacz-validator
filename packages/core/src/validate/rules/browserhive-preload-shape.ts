/**
 * Rule: browserhive/preload-shape(browserhive profile 限定)
 *
 * `preload/scripts.jsonl` の中身と、`settings.preload` との対応。遷移の前に走らせるために持ち込まれた
 * スクリプトの記録で、`behaviors/custom.jsonl` の兄弟 (`browserhive/behaviors-shape`)。
 *
 * この記録は WACZ Profile 1.8.0 で入った。それより前の版を名乗る archive (名乗りが無い・読めないも) には
 * 何も言わない —— その版で初めて決まった MUST を、何に対して書かれたか分からない archive に当てない。
 *
 * ## どの版でも (1.8.0 から)
 *
 *   1. **ファイルと member は 1 つの主張。** `preload/scripts.jsonl` が在ることと、`settings.preload` が
 *      空でないことは、揃っていなければならない。preload のスクリプトは何も報告できないので、
 *      パッケージが述べなければ、持ち込まれなかったのと区別が付かない
 *   2. 各行が JSON として読め、その版の `profile` を名乗り、`id` とコードを持つ
 *   3. `settings.preload` の項目は、すべてここに行がある
 *
 * ## 1.32.0 から
 *
 *   4. 行は `browserhive:preload/2` を名乗り、`source` か `digest` の**ちょうどどちらか 1 つ**を持つ。
 *      `digest` は `sha256:` に小文字の 16 進数字 64 字
 *   5. 項目と行は、**同じ顔ぶれで同じ順** (登録した順) に並ぶ
 *   6. 項目は `archive` (`source` か `digest`) を持ち、行が持つ物と合う
 *
 * `digest` が正しく計算されているかは見ない (`browserhive/behaviors-shape` と同じ訳。nonce はパッケージに無い)。
 *
 * 「在るか」と「壊れていないか」は、`datapackage/resources-complete` と `datapackage/resource-hashes` が見る。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#preload-directory
 */
import { ok } from "../../result.js";
import { profileAtLeast, readCapture } from "../browserhive-storage.js";
import {
  checkScriptLines,
  linesMayCarryDigest,
  pairEntriesWithLines,
  PRELOAD_ENTRY,
  preloadEntriesFromSettings,
  preloadLineProfile,
  readScriptLines,
} from "../browserhive-behaviors.js";
import type { MsgParams } from "../../i18n/translate.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/preload-shape";

export const browserhivePreloadShapeRule: ValidationRule = {
  // docs の抽出器はソースを文字列として読むので、ここは定数ではなく
  // リテラルで書く (他の rule も同じ)。
  name: "browserhive/preload-shape",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §The preload directory",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#preload-directory",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/ja/#preload-directory",
      },
    },
    {
      label: "BrowserHive WACZ Profile §Sources recorded as a digest",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#withheld-sources",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/ja/#withheld-sources",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined || !profileAtLeast(capture["conformsTo"], 1, 8)) return ok([]);

    const issues: Issue[] = [];
    const issue = (messageKey: string, params: MsgParams, line?: number): void => {
      issues.push({
        rule: RULE,
        severity: "error",
        messageKey: `${RULE}.${messageKey}`,
        params,
        ...(line !== undefined && { location: { entry: PRELOAD_ENTRY, line } }),
      });
    };

    const withDigest = linesMayCarryDigest(capture["conformsTo"]);
    const entries = preloadEntriesFromSettings(capture);
    const raw = await readScriptLines(wacz, PRELOAD_ENTRY);

    // ファイルが無い: member が空 (か、member ごと無い) なら「1 本も持ち込まれなかった」で揃っている。
    // member ごと無いことを咎めるのは `browserhive/settings-shape` の仕事。
    if (raw === null) {
      for (const { id } of entries ?? []) issue("missing-entry", { id });
      return ok(issues);
    }

    // ファイルが在るのに、member が無いか空。片方だけでは適合しない。
    if (entries === undefined || entries.length === 0) {
      issue("entry-without-member", {});
    }

    const { faults, lines } = checkScriptLines(raw, preloadLineProfile(capture["conformsTo"]), withDigest);
    for (const { lineNumber, fault } of faults) {
      const line = String(lineNumber);
      switch (fault.key) {
        case "unknown-profile":
          issue(fault.key, { line, found: fault.found }, lineNumber);
          break;
        case "missing-member":
          issue(fault.key, { line, members: fault.members }, lineNumber);
          break;
        default:
          issue(fault.key, { line }, lineNumber);
      }
    }

    if (entries === undefined || entries.length === 0) return ok(issues);

    if (!withDigest) {
      // 1.31.0 まで: 項目は、すべて行が在らねばならない。
      const present = new Set(lines.map((line) => line.id));
      for (const { id } of entries) {
        if (!present.has(id)) issue("source-missing", { id });
      }
      return ok(issues);
    }

    for (const fault of pairEntriesWithLines(entries, lines)) {
      switch (fault.key) {
        case "line-without-entry":
          issue(fault.key, { id: fault.id, line: String(fault.lineNumber) }, fault.lineNumber);
          break;
        case "archive-mismatch":
          issue(
            fault.key,
            { id: fault.id, line: String(fault.lineNumber), archive: fault.archive, found: fault.found },
            fault.lineNumber,
          );
          break;
        case "order":
          issue(fault.key, {});
          break;
        default:
          issue(fault.key, { id: fault.id });
      }
    }
    return ok(issues);
  },
};
