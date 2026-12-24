/**
 * Rule: multi-wacz/member-hashes
 *
 * 包んだ束の外の `resources` の `hash`・`bytes` が、中の entry のバイトと合うか。中を流して計る (丸ごと持たない) ——
 * 葉の WACZ の `datapackage/resource-hashes` は entry を丸ごと読むので、数 GB の束には当てない (束では走らない)。
 * 外の `hash` は、ビューア (wabac.js) が照らさない (WACZ を見分ける名に使うだけ) ので、ここが外と中を結ぶ唯一の照らし。
 * 束の外にだけ当てる (`multiWacz`)。
 *
 * Spec: 草案 (webrecorder/specs #112) の `resources` の `hash`・`bytes`。
 */
import { createHash } from "node:crypto";
import { ok } from "../../result.js";
import { ZIP_COMPRESSION_STORE } from "../../wacz/reader.js";
import type { Issue, ValidationRule } from "../domain.js";
import { memberResources } from "../multi-wacz.js";

const RULE = "multi-wacz/member-hashes";

export const multiWaczMemberHashesRule: ValidationRule = {
  name: "multi-wacz/member-hashes",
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
      // 無い・圧縮した entry は members-stored が言う
      if (meta?.compressionMethod !== ZIP_COMPRESSION_STORE) continue;
      if (member.hash === undefined) {
        issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.no-hash`, params: { entry: member.path } });
      }
      if (member.bytes !== undefined && member.bytes !== meta.uncompressedSize) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.bytes-mismatch`,
          params: { entry: member.path, expected: String(member.bytes), actual: String(meta.uncompressedSize) },
          location: { entry: member.path },
        });
      }
      if (member.hash === undefined) continue;
      const hash = createHash("sha256");
      const step = 8 * 1024 * 1024;
      for (let at = 0; at < meta.uncompressedSize; at += step) {
        hash.update(await wacz.member(member.path, at, Math.min(step, meta.uncompressedSize - at)));
      }
      const actual = `sha256:${hash.digest("hex")}`;
      if (actual !== member.hash) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.hash-mismatch`,
          params: { entry: member.path, expected: member.hash, actual },
          location: { entry: member.path },
        });
      }
    }
    return ok(issues);
  },
};
