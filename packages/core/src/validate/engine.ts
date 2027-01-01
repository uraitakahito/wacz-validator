/**
 * Validation engine。
 *
 * 登録されている全 rule を与えられた WACZ に対して並列に走らせ、
 * 有効な profile の severity override を適用し、結果を 1 つの `Report`
 * に畳み込む。engine 自体は throw しない — rule の失敗は
 * `Result<Issue[], never>` として返る。
 *
 * 並列性: 各 rule は 1 〜 2 個の ZIP entry を読む。yauzl-promise は
 * 単一の ZipFile handle から並行 read stream を提供できるので、rule
 * を並列に走らせるのは安全であり、小さい WACZ では実時間も短くなる。
 * 将来 profiler ベースで予算を支配する rule を直列化することはあり
 * うる — 現状はシンプルな形が正しく速い。
 *
 * Profile dispatch (粒度が 2 つある):
 *   1. **rule 単位** — `excludeProfiles` に当たれば rule ごと実行しない
 *      (issue が 1 件も生まれない)。
 *   2. **issue 単位** — `severityByProfile[profile]` に messageKey として
 *      列挙された issue だけ severity を書き換える。列挙されていない issue
 *      は rule が push した severity のまま。
 *
 * 1 つの rule が状況に応じて別の severity を出すことがある (例:
 * `datapackage/digest` は不在なら `warning`、hash 不一致なら `error`)。
 * 列挙式なので、「lenient では不在だけ `info` に落とし、改変の疑いは
 * `error` のまま残す」が宣言だけで表現できる。
 *
 * 以前は profile ごとに severity を 1 つ書き、engine が「issue の severity
 * が rule のベースラインと一致するか」で対象を選んでいた。あれは作者の
 * 意図を値の一致で推測するもので、宣言を読んでも挙動が分からなかった。
 */
import {
  DEFAULT_PROFILE,
  DEFAULT_SELECTOR,
  formatSemVer,
  satisfies,
  type ProfileSelector,
} from "@wacz-validator/contract";
import type { Result } from "../result.js";
import { ok } from "../result.js";
import type { WaczReader } from "../wacz/reader.js";
import { buildEntries } from "./entries.js";
import { computeStats } from "./stats.js";
import { collectWarcinfo } from "../describe/warcinfo.js";
import { readCapture } from "./browserhive-storage.js";
import { isMultiWacz, memberResources } from "./multi-wacz.js";
import { WaczReader as WaczReaderClass, ZIP_COMPRESSION_STORE } from "../wacz/reader.js";
import type {
  Issue,
  MemberReport,
  Report,
  ReportSummary,
  RuleOutcome,
  RuleProfile,
  RuleResult,
  SkippedRule,
  ValidationRule,
} from "./domain.js";

export interface RunOptions {
  validatorVersion: string;
  rules: readonly ValidationRule[];
  /**
   * Profile selector。既定は `"spec"`(バージョンなし)。
   *
   * バージョンを持たない selector は、バージョンに条件を持つ rule の条件を**見ない** —
   * つまり従来どおり全部走る。既定をそちらに置いているので、バージョンを書かない
   * 呼び出しの挙動は変わらない。
   */
  profile?: ProfileSelector;
  /** 包んだ束の中の WACZ を見ている (中の中は開かない。入れ子は 1 段まで)。 */
  nested?: boolean;
}

// 定義の持ち主は @wacz-validator/contract (cf. domain.ts の ALL_PROFILES)。
export { DEFAULT_PROFILE };

export const runValidation = async (
  wacz: WaczReader,
  opts: RunOptions,
): Promise<Result<Report, never>> => {
  const startedAt = Date.now();
  const selector: ProfileSelector = opts.profile ?? DEFAULT_SELECTOR;
  const profile: RuleProfile = selector.name;

  // 包んだ束 (CAPTURE-33) の外には束の規則だけ、葉の WACZ には葉の規則だけ。葉の WACZ の束の規則は excluded
  // (この形には無い rule)、束の外の葉の規則は skipped (見ていない。中の WACZ は members で見る)
  const multi = await isMultiWacz(wacz);
  const eligible = opts.rules.filter(
    (rule) =>
      !rule.applicability?.excludeProfiles?.includes(profile) &&
      (multi || rule.applicability?.multiWacz !== true),
  );
  // バージョンで落とす分は「除外」ではなく「見なかった」なので、記録して report
  // に出す。excludeProfiles との違いはそこ — あちらは profile の定義上
  // 最初から対象外で、報告すべき欠落ではない。
  const skipped: SkippedRule[] = [];
  const { version } = selector;
  const activeRules =
    version === undefined
      ? eligible
      : eligible.filter((rule) => {
          const range = rule.applicability?.profileVersions?.[profile];
          if (range === undefined) return true;
          // satisfies は解せない範囲式で throw する — 宣言の書き間違いが
          // 「範囲外」に化けて rule が静かに消えるより、ここで落ちるほうがよい。
          if (satisfies(version, range)) return true;
          skipped.push({
            rule: rule.name,
            reason: "profile-version",
            range,
          });
          return false;
        });

  // BrowserHive を名乗る WACZ にだけ当てる rule は、名乗らない WACZ では走らせず、見ていないと残す
  // (passed に数えない)。名乗りを読むのは、そういう rule が 1 本でも残ったときだけ。
  const shaped = multi
    ? activeRules.filter((rule) => {
        if (rule.applicability?.multiWacz === true) return true;
        skipped.push({ rule: rule.name, reason: "multi-wacz-package" });
        return false;
      })
    : activeRules;
  const declared = shaped.some((rule) => rule.applicability?.requiresCapture === true)
    ? (await readCapture(wacz)) !== undefined
    : true;
  const runRules = declared
    ? shaped
    : shaped.filter((rule) => {
        if (rule.applicability?.requiresCapture !== true) return true;
        skipped.push({ rule: rule.name, reason: "not-declared" });
        return false;
      });

  // 1 つが投げても、ほかの読みが終わるのを待ってから投げる。待たずに投げると、読み手を閉じる所 (呼ぶ側の
  // close・包んだ束の外) が「読みの途中」で断られる (CAPTURE-33)
  const settled = await Promise.allSettled([
    allSettledOrThrow(
      runRules.map(async (rule) => {
        const result = await rule.run(wacz);
        // `Result<Issue[], never>` は ok 分岐しか取りえないが、strict
        // mode では narrowing check が必要。default 分岐は到達不能。
        if (!result.ok) return [];
        return applyProfile(result.value, rule, profile);
      }),
    ),
    computeStats(wacz),
    // 報告の warcinfo の欄。rule と同じ走査（reader ごとに 1 度）を使うので、本を読み直さない。
    collectWarcinfo(wacz),
  ]);
  for (const one of settled) if (one.status === "rejected") throw one.reason;
  const [perRule, stats, warcinfo] = settled.map((one) => (one as PromiseFulfilledResult<unknown>).value) as [
    Issue[][],
    Awaited<ReturnType<typeof computeStats>>,
    Awaited<ReturnType<typeof collectWarcinfo>>,
  ];

  // `Issue[][]`(rule ごとの箱)を 1 本の列に均す。空の箱は消え、1 つの rule が
  // 複数出したものは並んで入る。
  //
  // **並列に走らせているのに、この並びは実行ごとに変わらない。**
  // `Promise.all` が返すのは「終わった順」ではなく「**渡した配列の順**」で、
  // ここでは `activeRules` の順 = rule の登録順になる。見落としやすいが、
  // これに依存しているものが 2 つある:
  //   - JSON レポートが「構造的な check が先に来る」と約束している
  //     (rules/index.ts の並びがそのまま出力の並び)
  //   - CLI の snapshot テストは JSON 全体をバイト単位で比べている
  // 完了順に push する形へ書き換えると、両方が静かに壊れる。
  const issues = perRule.flat();
  // 中の WACZ を 1 本ずつ、同じ規則と profile で見る。開けない・圧縮した entry は外の規則 (multi-wacz/*) が言う
  const members = multi && opts.nested !== true ? await memberReports(wacz, opts) : [];
  const summary = addMembers(summarise(issues, runRules.length, Date.now() - startedAt), members);
  const rules = ruleResults(opts.rules, profile, runRules, perRule, skipped, multi);
  // ファイル一覧 + issue 紐付け(best-effort)。entryNames/getEntryMeta は
  // central directory 由来で payload を読まないので追加 I/O はほぼ無い。
  const entries = await buildEntries(wacz, issues);

  const report: Report = {
    validatorVersion: opts.validatorVersion,
    profile: {
      name: selector.name,
      // stats / skipped と同じ条件付き spread。バージョンなしなら key ごと出ない
      // ので、「バージョンを問わない」が JSON の形として表れる。
      ...(version !== undefined && { version: formatSemVer(version) }),
    },
    source: wacz.source,
    summary,
    issues,
    entries,
    // 走らせなかった rule も載せる。summary の数は単位が混ざる（passed は rule・failed は指摘）ので、
    // rule ごとに読みたい消費者はこちらを読む。
    rules,
    // 条件付き spread にすることで `stats` を "明示的に undefined" で
    // はなく「不在」として表現できる — exactOptionalPropertyTypes が
    // これを要求する。
    ...(stats !== undefined && { stats }),
    // 同上。バージョンを指定しない実行では 1 件も入らないので key ごと出ず、
    // 従来の JSON と完全に一致する。
    ...(skipped.length > 0 && { skipped }),
    // 包んだ束の外だけ (CAPTURE-33)。葉の WACZ の JSON には key ごと出ない。
    ...(multi && opts.nested !== true && { members }),
    // stats と同じく、読めなかった・1 件も無いときは key ごと出ない。
    ...(warcinfo !== undefined && warcinfo.length > 0 && { warcinfo }),
  };
  return ok(report);
};

/**
 * rule が生成した各 issue に、現在 profile の severity override を適用する。
 *
 * 対象は `severityByProfile[profile]` に **messageKey として列挙された**
 * issue だけ。列挙されていない issue は rule が push した severity のまま
 * 通る。engine は何も推測しない。
 */
const applyProfile = (issues: Issue[], rule: ValidationRule, profile: RuleProfile): Issue[] => {
  const override = rule.applicability?.severityByProfile?.[profile];
  if (override === undefined) return issues;
  return issues.map((issue) => {
    const next = override[issue.messageKey];
    return next === undefined ? issue : { ...issue, severity: next };
  });
};

/**
 * 渡した rule の全部（`all` の順）を、1 本 1 行の結果に。走らせた rule は自分の箱（`perRule`。`activeRules` と同じ順）
 * の指摘を severity ごとに数え、一番重いもので結果を決める。走らせなかった rule は、profile で外したか
 * （`excluded`）、バージョンで外したか（`skipped`）。
 */
const ruleResults = (
  all: readonly ValidationRule[],
  profile: RuleProfile,
  activeRules: readonly ValidationRule[],
  perRule: readonly Issue[][],
  skipped: readonly SkippedRule[],
  multi: boolean,
): RuleResult[] => {
  const ran = new Map(activeRules.map((rule, i) => [rule, perRule[i] ?? []]));
  const whyNot = new Map(skipped.map((s) => [s.rule, s]));
  return all.map((rule) => {
    const base = { rule: rule.name, conformance: rule.conformance, descriptionKey: rule.descriptionKey, docs: rule.docs };
    const issues = ran.get(rule);
    if (issues === undefined) {
      const counts = { error: 0, warning: 0, info: 0 };
      if (rule.applicability?.excludeProfiles?.includes(profile) === true) return { ...base, outcome: "excluded", counts };
      if (!multi && rule.applicability?.multiWacz === true) return { ...base, outcome: "excluded", counts };
      const why = whyNot.get(rule.name);
      return {
        ...base,
        outcome: "skipped",
        counts,
        ...(why !== undefined && { reason: why.reason }),
        ...(why?.range !== undefined && { range: why.range }),
      };
    }
    const counts = {
      error: issues.filter((i) => i.severity === "error").length,
      warning: issues.filter((i) => i.severity === "warning").length,
      info: issues.filter((i) => i.severity === "info").length,
    };
    const outcome: RuleOutcome =
      counts.error > 0 ? "failed" : counts.warning > 0 ? "warned" : counts.info > 0 ? "noted" : "passed";
    return { ...base, outcome, counts };
  });
};

const summarise = (issues: Issue[], ruleCount: number, durationMs: number): ReportSummary => {
  let failed = 0;
  let warnings = 0;
  let info = 0;
  for (const issue of issues) {
    switch (issue.severity) {
      case "error":
        failed += 1;
        break;
      case "warning":
        warnings += 1;
        break;
      case "info":
        info += 1;
        break;
    }
  }
  // `passed` は issue 単位ではなく rule 単位のカウント: rule が
  // "passed" になるのは error severity の issue を 1 件も出さなかった
  // 場合のみ。warning / info しか出さない rule も headline では
  // passed としてカウントする — fail ではないから。
  const failedRuleNames = new Set(issues.filter((i) => i.severity === "error").map((i) => i.rule));
  const passed = ruleCount - failedRuleNames.size;

  return { passed, failed, warnings, info, durationMs };
};

/** 包んだ束の中の WACZ を 1 本ずつ見る。開けない entry は飛ばす (外の `multi-wacz/members-are-wacz` が言う)。 */
const memberReports = async (wacz: WaczReader, opts: RunOptions): Promise<MemberReport[]> => {
  const out: MemberReport[] = [];
  for (const member of await memberResources(wacz)) {
    const meta = wacz.getEntryMeta(member.path);
    if (meta?.compressionMethod !== ZIP_COMPRESSION_STORE) continue;
    let inner: WaczReader;
    try {
      inner = await WaczReaderClass.fromEntry(wacz, member.path);
    } catch {
      continue;
    }
    try {
      const result = await runValidation(inner, { ...opts, nested: true });
      if (result.ok) out.push({ name: member.name, path: member.path, report: result.value });
    } catch (cause) {
      // 1 本が読めなくても、束の報告とほかの中は失わない
      out.push({ name: member.name, path: member.path, error: (cause as Error).message });
    } finally {
      await inner.close();
    }
  }
  return out;
};

/**
 * 外の数に、中の WACZ の数を足す。CLI の終了コードは `summary.failed` で決まるので、中の誤りも束の誤りに数える。
 * 読めなかった 1 本は failed に 1 と数える。`durationMs` は外の物のまま (中を見る時間も入っている)。外の `issues`・
 * `rules` には中の物は入らない (中の指摘は `members[].report.issues`)。
 */
const addMembers = (summary: ReportSummary, members: readonly MemberReport[]): ReportSummary =>
  members.reduce(
    (sum, member) =>
      "report" in member
        ? {
            ...sum,
            passed: sum.passed + member.report.summary.passed,
            failed: sum.failed + member.report.summary.failed,
            warnings: sum.warnings + member.report.summary.warnings,
            info: sum.info + member.report.summary.info,
          }
        : { ...sum, failed: sum.failed + 1 },
    summary,
  );

/** みな終わるのを待ってから、1 つでも投げていれば最初の誤りを投げる (`Promise.all` は最初の誤りで待たずに投げる)。 */
const allSettledOrThrow = async <T>(promises: readonly Promise<T>[]): Promise<T[]> => {
  const settled = await Promise.allSettled(promises);
  for (const one of settled) if (one.status === "rejected") throw one.reason;
  return settled.map((one) => (one as PromiseFulfilledResult<T>).value);
};
