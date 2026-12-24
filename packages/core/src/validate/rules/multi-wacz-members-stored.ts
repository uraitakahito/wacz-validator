/**
 * Rule: multi-wacz/members-stored
 *
 * 包んだ束 (`multi-wacz-package`) の外の `resources` が指す entry が zip に在り、無圧縮 (STORE) で入っているか。
 * 読み手 (wabac.js) は中の WACZ を外の entry の上で範囲読みするので、圧縮した entry は開けない (中の WACZ の途中を
 * 範囲で切れない)。束の外にだけ当てる (`multiWacz`)。
 *
 * Spec: 草案 (webrecorder/specs #112) は圧縮を決めていない。決まりは読み手 (wabac.js の `ZipBlockLoader`) の作り。
 */
import { ok } from "../../result.js";
import { ZIP_COMPRESSION_STORE } from "../../wacz/reader.js";
import type { Issue, ValidationRule } from "../domain.js";
import { memberResources } from "../multi-wacz.js";

const RULE = "multi-wacz/members-stored";

export const multiWaczMembersStoredRule: ValidationRule = {
  name: "multi-wacz/members-stored",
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
      if (meta === undefined) {
        issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.missing`, params: { entry: member.path } });
        continue;
      }
      if (meta.compressionMethod !== ZIP_COMPRESSION_STORE) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.compressed`,
          params: { entry: member.path, method: String(meta.compressionMethod) },
          location: { entry: member.path },
        });
      }
    }
    return ok(issues);
  },
};
