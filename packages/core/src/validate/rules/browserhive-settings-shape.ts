/**
 * Rule: browserhive/settings-shape(browserhive profile 限定 · >=8.0.0)
 *
 * `browserhive:capture.settings` が、BrowserHive WACZ Profile 1.3.0 が定める必須 member を
 * すべて持っているか。
 *
 * **この rule が無かったせいで、WACZ Profile と実装が 1 つずれたまま、いくつかのバージョンが流れた。**
 * 1.1.0 は `cache` を必須と書いていたが、実装はそれを `session` に畳んだあと
 * WACZ Profile を直しておらず、どの producer も `cache` を書いていなかった。適合を
 * 名乗るアーカイブが必須 member を欠いていても、誰も気づけない状態だった。
 * 1.2.0 で `cache` は `session` に置き換えられ、この rule がその種のずれを
 * これからは捕まえる。
 *
 * 見るのは **member が在るか** と、値がその型かどうかだけ。値の中身
 * (viewport が何ピクセルか、どの behavior が走ったか) は producer が決めることで、
 * WACZ Profile も綴りを定めていない。
 *
 * `acceptLanguage` は任意なので見ない —— 不在は「設定しなかった」で、違反ではない。
 *
 * `limits` の member は、1.36.0 までは表の説明が挙げるだけで、在ることの MUST が無かった（MUST は `limits` が在ることだけ）。
 * WACZ Profile 1.37.0 から、`limits` は `maxResponseBytes`・`maxTaskBytes`・`maxWarcBytes`・`maxPendingRequests` を 1 以上の整数で
 * 持たなければならない。ここが見るのは `maxWarcBytes` を除く 3 つ —— `maxWarcBytes` は `browserhive/warc-files` がバージョンを問わず同じことを
 * 見て error にするので、ここでも見ると同じ欠けが 2 件になる。1.36.0 までを名乗る archive には当てない。
 *
 * `variables` と `secrets` は WACZ Profile 1.15.0 で、`userAgent` は 1.20.0 で、`secretArchive` は 1.22.0 で、`serviceWorkers` は
 * 1.39.0 で必須になった（値の綴りは見ない。後のバージョンが値を足しうる）。
 * **archive 自身の宣言 (`conformsTo`) で分ける** —— それより前のバージョンを名乗る archive には、その member を書く決まりが無い。
 * `variables` と `secrets` は、空の object と空の配列が「1 つも渡されなかった」を述べる。だから空は通し、不在だけを落とす。
 *
 * `secretArchive` は、値を残すと頼まれたシークレットの名前 → `"keep"`。名前は要求が渡したシークレットのどれかなので、
 * 鍵が `settings.secrets` の部分集合で、値が `keep` であることも見る。文には名前だけを書き、欄の値は報告へ写さない
 * —— `keep` でない値が何なのかは分からず、シークレットの値かもしれない。
 *
 * バージョンの条件があるのは、`urlPolicies` が browserhive 8.0.0 で入ったため。
 * それ未満のアーカイブに 1.2.0 の MUST を当てて落とすのは、検証器として誤り。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.37.0/#settings
 */
import { ok } from "../../result.js";
import { isRecord, profileAtLeast, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/settings-shape";

interface Member {
  readonly name: string;
  readonly check: (v: unknown) => boolean;
}

/** どの型を期待するか。WACZ Profile 1.3.0 §settings の表がそのまま並ぶ。 */
const REQUIRED: readonly Member[] = [
  { name: "signature", check: (v) => typeof v === "string" },
  { name: "viewport", check: isRecord },
  { name: "devicePixelRatios", check: Array.isArray },
  { name: "session", check: (v) => typeof v === "string" },
  { name: "behaviors", check: Array.isArray },
  { name: "limits", check: isRecord },
  { name: "urlPolicies", check: Array.isArray },
  { name: "contentTypePolicies", check: Array.isArray },
];

/** WACZ Profile 1.15.0 で必須になった member。 */
const REQUIRED_SINCE_1_15: readonly Member[] = [
  { name: "variables", check: isRecord },
  { name: "secrets", check: Array.isArray },
];

/** WACZ Profile 1.20.0 で必須になった member。 */
const REQUIRED_SINCE_1_20: readonly Member[] = [{ name: "userAgent", check: (v) => typeof v === "string" }];

/** WACZ Profile 1.22.0 で必須になった member。 */
const REQUIRED_SINCE_1_22: readonly Member[] = [{ name: "secretArchive", check: isRecord }];

/** WACZ Profile 1.39.0 で必須になった member（ページの service worker の扱い。今の値は "bypass" だけ）。 */
const REQUIRED_SINCE_1_39: readonly Member[] = [{ name: "serviceWorkers", check: (v) => typeof v === "string" }];

/**
 * WACZ Profile 1.37.0 から `limits` が 1 以上の整数で持たなければならない member のうち、この rule が見るもの。
 * `maxWarcBytes` は `browserhive/warc-files` が見る（上の docblock）。
 */
const LIMITS_SINCE_1_37 = ["maxResponseBytes", "maxTaskBytes", "maxPendingRequests"] as const;

/** 1 以上の整数か。 */
const isPositiveInteger = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 1;

/**
 * 型か値の名。落ちたときに何が在ったかを言うため。`browserhive/warc-files` の同じ名の関数に倣うが、ここは在る値だけを
 * 受けるので `undefined`（`-`）を持たず、`null` を `object` でなく `null` と言う。
 */
const describe = (v: unknown): string =>
  typeof v === "number" ? String(v) : v === null ? "null" : Array.isArray(v) ? "array" : typeof v;

export const browserhiveSettingsShapeRule: ValidationRule = {
  name: "browserhive/settings-shape",
  descriptionKey: "browserhive/settings-shape.desc",
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §settings",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.37.0/#settings",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.37.0/ja/#settings",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
    profileVersions: { browserhive: ">=8.0.0" },
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    // BrowserHive WACZ ではない / datapackage が読めない。
    // その場合、WACZ Profile の MUST を当てる相手がそもそも居ない。
    if (capture === undefined) return ok([]);

    const settings = capture["settings"];
    if (!isRecord(settings)) {
      return ok([
        {
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.missing`,
          params: {},
        } satisfies Issue,
      ]);
    }

    const issues: Issue[] = [];
    const required = [
      ...REQUIRED,
      ...(profileAtLeast(capture["conformsTo"], 1, 15) ? REQUIRED_SINCE_1_15 : []),
      ...(profileAtLeast(capture["conformsTo"], 1, 20) ? REQUIRED_SINCE_1_20 : []),
      ...(profileAtLeast(capture["conformsTo"], 1, 22) ? REQUIRED_SINCE_1_22 : []),
      ...(profileAtLeast(capture["conformsTo"], 1, 39) ? REQUIRED_SINCE_1_39 : []),
    ];
    for (const { name, check } of required) {
      const value = settings[name];
      if (value === undefined) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.missing-member`,
          params: { member: name },
        });
      } else if (!check(value)) {
        issues.push({
          rule: RULE,
          severity: "error",
          messageKey: `${RULE}.wrong-type`,
          params: { member: name, found: Array.isArray(value) ? "array" : typeof value },
        });
      }
    }

    // バージョンは上の member の一覧と同じ線で切る。名前は要求が渡したシークレットのどれかで、値は keep だけ。
    const secretArchive = settings["secretArchive"];
    if (profileAtLeast(capture["conformsTo"], 1, 22) && isRecord(secretArchive)) {
      const secrets = settings["secrets"];
      const names: readonly unknown[] = Array.isArray(secrets) ? secrets : [];
      for (const [name, value] of Object.entries(secretArchive)) {
        if (!names.includes(name)) {
          issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.secret-archive-name`, params: { name } });
        }
        if (value !== "keep") {
          issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.secret-archive-value`, params: { name } });
        }
      }
    }
    // limits の member（WACZ Profile 1.37.0）。limits が object でなければ、上の wrong-type が言っている。
    const limits = settings["limits"];
    if (profileAtLeast(capture["conformsTo"], 1, 37) && isRecord(limits)) {
      for (const member of LIMITS_SINCE_1_37) {
        const value = limits[member];
        if (value === undefined) {
          issues.push({ rule: RULE, severity: "error", messageKey: `${RULE}.limits-missing`, params: { member } });
        } else if (!isPositiveInteger(value)) {
          issues.push({
            rule: RULE,
            severity: "error",
            messageKey: `${RULE}.limits-not-positive-integer`,
            params: { member, found: describe(value) },
          });
        }
      }
    }
    return ok(issues);
  },
};
