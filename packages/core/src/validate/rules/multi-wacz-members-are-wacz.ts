/**
 * Rule: multi-wacz/members-are-wacz
 *
 * 包んだ束の中の entry が、それぞれ WACZ として開け (zip で、`datapackage.json` を持つ)、それ自身は束でないか
 * (入れ子は 1 段まで —— 草案 #129 は決めておらず、読み手 wabac.js も 1 段しか読まない)。中の WACZ の中身は、engine が
 * 1 本ずつ今の規則で見る (`Report.members`)。束の外にだけ当てる (`multiWacz`)。
 *
 * Spec: 草案 (webrecorder/specs #112・#129)。
 */
import { ok } from "../../result.js";
import { WaczReader, ZIP_COMPRESSION_STORE } from "../../wacz/reader.js";
import type { Issue, ValidationRule } from "../domain.js";
import { isMultiWacz, memberResources } from "../multi-wacz.js";

const RULE = "multi-wacz/members-are-wacz";

export const multiWaczMembersAreWaczRule: ValidationRule = {
  name: "multi-wacz/members-are-wacz",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "WACZ multi-WACZ (webrecorder/specs #112)",
      url: { en: "https://github.com/webrecorder/specs/issues/112" },
    },
  ],
  applicability: {
    multiWacz: true,
  },
  run: async (wacz) => {
    const issues: Issue[] = [];
    for (const member of await memberResources(wacz)) {
      const meta = wacz.getEntryMeta(member.path);
      if (meta?.compressionMethod !== ZIP_COMPRESSION_STORE) continue;
      let inner: WaczReader;
      try {
        inner = await WaczReader.fromEntry(wacz, member.path);
      } catch (cause) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.not-zip`,
          params: { entry: member.path, reason: (cause as Error).message },
          location: { entry: member.path },
        });
        continue;
      }
      try {
        if (!inner.entryNames().includes("datapackage.json")) {
          issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.no-datapackage`, params: { entry: member.path }, location: { entry: member.path } });
        } else if (await isMultiWacz(inner)) {
          issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.nested`, params: { entry: member.path }, location: { entry: member.path } });
        }
      } finally {
        await inner.close();
      }
    }
    return ok(issues);
  },
};
