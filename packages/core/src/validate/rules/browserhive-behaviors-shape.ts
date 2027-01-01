/**
 * Rule: browserhive/behaviors-shape(browserhive profile 限定 · >=8.6.0)
 *
 * `behaviors/custom.jsonl` の中身と、`settings.behaviors` との対応。
 *
 * 「在るか」と「壊れていないか」はここでは見ない —— それぞれ
 * `datapackage/resources-complete`(ZIP の実体がすべて宣言されているか)と
 * `datapackage/resource-hashes`(宣言と実体の hash 一致)が既に見ている。
 *
 * 決まりは、archive が名乗る WACZ Profile のバージョン (`conformsTo`) で 2 つに分かれる。
 *
 * ## 1.31.0 まで (名乗りが無い・読めないものも)
 *
 *   1. 各行が JSON として読め、`browserhive:behaviors/1` を名乗り、`id` と `source` を持つ
 *   2. `settings.behaviors` が `origin: "custom"` と述べた id は、すべてここに行がある
 *   3. 逆は求めない —— **行は対応する項目を持たなくてよい** (そのバージョンの仕様の文。持ち込まれた source が
 *      runtime のバンドルに連結されて評価され、そのあと何もしないことを選べた頃の決まり)
 *
 * ## 1.32.0 から
 *
 *   1. 各行が JSON として読め、`browserhive:behaviors/2` を名乗り、`id` と、`source` か `digest` の
 *      **ちょうどどちらか 1 つ**を持つ。`digest` は `sha256:` に小文字の 16 進数字 64 字
 *   2. `origin` が `custom` の項目と行は、**同じ顔ぶれで同じ順**に並ぶ (1.32.0 は、項目を「ページに置いた物を、
 *      要求が並べた順に」と決めた。行と同じ条件なので、逆も成り立つ)
 *   3. 項目は `archive` (`source` か `digest`) を持ち、行が持つ物と合う
 *
 * `digest` が正しく計算されているかは見ない —— 検証器は、計算に要る nonce もコードも持たない
 * (nonce はパッケージに書かれない。それが、この記録の要点)。見られるのは形だけ。
 *
 * どちらのバージョンでも、空の `source` は誤り。コードは 1 字以上で届く (BrowserHive の契約) ので、空の文字列は
 * コードを持たない行で、「リクエスト由来のコードが走った」という項目の申告を辿れなくする。
 *
 * `behaviors/` の不在は違反ではない。behavior を注入しなかった取り込みでは
 * エントリごと無いのが正しい形で、在ることを求めるのはこの rule の仕事ではない。
 *
 * バージョンの条件 (producer のバージョン) があるのは、このディレクトリが browserhive 8.6.0 で入ったため。
 * それ未満では無くて当然で、走らせなかったことは `Report.skipped` に残る。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#behaviors-custom
 */
import { ok } from "../../result.js";
import { readCapture } from "../browserhive-storage.js";
import {
  behaviorsLineProfile,
  checkScriptLines,
  CUSTOM_ENTRY,
  customEntriesFromSettings,
  linesMayCarryDigest,
  pairEntriesWithLines,
  readScriptLines,
} from "../browserhive-behaviors.js";
import type { MsgParams } from "../../i18n/translate.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/behaviors-shape";

export const browserhiveBehaviorsShapeRule: ValidationRule = {
  // docs の抽出器はソースを文字列として読むので、ここは定数ではなく
  // リテラルで書く (他の rule も同じ)。
  name: "browserhive/behaviors-shape",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §Request-supplied behaviors",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/#behaviors-custom",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.32.0/ja/#behaviors-custom",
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
    requiresCapture: true,
    profileVersions: { browserhive: ">=8.6.0" },
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    // BrowserHive WACZ ではない / datapackage が読めない。
    if (capture === undefined) return ok([]);

    const issues: Issue[] = [];
    const issue = (messageKey: string, params: MsgParams, line?: number): void => {
      issues.push({
        rule: RULE,
        severity: "error",
        messageKey: `${RULE}.${messageKey}`,
        params,
        ...(line !== undefined && { location: { entry: CUSTOM_ENTRY, line } }),
      });
    };

    const withDigest = linesMayCarryDigest(capture["conformsTo"]);
    const declared = customEntriesFromSettings(capture);
    const raw = await readScriptLines(wacz, CUSTOM_ENTRY);

    // エントリが無いのは「持ち込みを置かなかった」。それ自体は正しい形だが、
    // settings が持ち込みを申告しているなら食い違っている。
    if (raw === null) {
      for (const { id } of declared) issue("missing-entry", { id });
      return ok(issues);
    }

    const { faults, lines } = checkScriptLines(raw, behaviorsLineProfile(capture["conformsTo"]), withDigest);
    for (const { lineNumber, fault } of faults) {
      const line = String(lineNumber);
      switch (fault.key) {
        case "unknown-profile":
          issue(fault.key, { line, found: fault.found }, lineNumber);
          break;
        case "missing-member":
        case "not-a-string":
          issue(fault.key, { line, members: fault.members }, lineNumber);
          break;
        default:
          issue(fault.key, { line }, lineNumber);
      }
    }

    if (!withDigest) {
      // 1.31.0 まで: 申告した持ち込みは、すべて行が在らねばならない。**逆は見ない**。
      const present = new Set(lines.map((line) => line.id));
      for (const { id } of declared) {
        if (!present.has(id)) issue("source-missing", { id });
      }
      return ok(issues);
    }

    for (const fault of pairEntriesWithLines(declared, lines)) {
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
