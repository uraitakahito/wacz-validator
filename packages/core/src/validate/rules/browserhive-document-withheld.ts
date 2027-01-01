/**
 * Rule: browserhive/document-withheld (error · browserhive profile 限定 · >=13.0.0)
 *
 * ページから作った記録 (`pages.jsonl` の文字と題、アクセシビリティツリー) を、それを読んだ文書の
 * 扱いで決めているか。BrowserHive WACZ Profile の `browserhive:capture.document` に照らす。
 *
 * **3 つは WARC の本文ではなく描画されたページから読む**ので、方針が文書の本文を archive に
 * 入れなくても、それだけでは文字は archive から消えない。WACZ Profile はそれを `document` の節で
 * 縛る。見るのは 3 つ:
 *
 * ① `withheld` が、`document.url` に方針を照らし直した答えと一致すること (両向き)。URL の方針が
 *    最初に当たったものが `no-body` なら `"url-policy"`、`no-archive` なら `"no-archive"`、`deny`
 *    なら `"deny"`、どの URL の方針にも当たらず、文書の記録の MIME に content-type の方針が当たれば
 *    `"content-type"`。リダイレクトの中継や、遷移で去った文書にだけ当たった方針は、何も伏せない。
 *    方針が照らすのは文書の media type で、MIME は文書の URL の記録から読む。ページの中で URL だけが替わった文書
 *    (pushState) には、その URL の記録が無く MIME を言えないので、どの URL の方針にも当たらず content-type の方針が
 *    在れば、`"content-type"` と名乗っても誤りとは言わない (URL が替わっても文書も型も替わらない)。伏せるべきだった
 *    のに伏せていないことも、同じ訳で言えない。
 *
 * ② `withheld` があれば、ページ行に `text` も `title` も無く、`accessibility/axtree.jsonl` も
 *    無いこと。ページ行が `textWithheld` を持つなら、値は `withheld` と等しいこと。
 *    例外は after-load の写しの行で、その時点の文書から読む (WACZ Profile 1.17.0 から) ので、`document.url` と URL が
 *    違い、方針の当たらない文書の行は `text` と `title` を持てる —— 写した後でスクリプトが伏せる文書へ移った
 *    取り込みの形。方針は URL で照らすので、同じ文書が pushState で方針の当たる URL へ移った場合も同じ。
 *    ほかの行は見る: 文書の行と capture scripts の後の写しの行（WACZ Profile 1.30.0 から after-capture-scripts、それより前は
 *    after-behaviors。どちらの名でも同じに見る）は `document` の文書から読み、方針の当たる文書は写さない。
 *    **ページの文字と題を見る rule はここだけなので、文書の行だけに絞らない。** 絞ると、伏せた文書の文字が
 *    写しの行に残る漏れを、どの rule も言わなくなる。
 *
 * ③ `withheld` が無ければ、ツリーの各行の `url` が `document.url` と等しいこと —— 要求の URL
 *    ではなく、読んだ文書を名乗る。
 *
 * 加えて、`document.url` が索引にも `no-archive`・`deny` の記録にも写しの `document-uri` にも無ければ
 * warning にする。身元が archive の中を指していない —— 読んだ文書の記録が無い。ページの中で URL だけが替わった
 * 文書 (pushState) には、その URL の要求も応答も無いので、写しが身元を記録する。伏せた文書には写しが無いので、
 * 伏せる URL へ pushState した文書には warning が残る —— その URL の記録は本当に無い。スクリーンショットの metadata
 * (BrowserHive WARC Profile 1.3.0) も同じ `document-uri` を持つので、写しと同じに数える —— 写しを撮れず絵だけが残った時点の文書の
 * 身元は、絵の metadata が記録している。
 *
 * **`deny` の扱いは、archive が名乗る WACZ Profile のバージョン (`conformsTo`) で分ける。** 1.11.0 から、
 * `deny` の当たった文書は要求されず、`withheld: "deny"` で伏せる。1.10.0 には `deny` の理由が無く、
 * そのころの BrowserHive (v13.0.0〜v17.0.0) は主文書への `deny` で要求を止められずにページを
 * 読んでいた。1.10.0 の archive では `deny` は何も伏せず、`deny` の記録も身元の在り処にならない ——
 * 身元が archive に無いという warning が、その漏れを言う。`conformsTo` が無いか読めなければ、
 * 1.11.0 からの決まりで照らす。呼び手が名乗る producer のバージョン (`--profile browserhive@x.y.z`)
 * ではなく archive 自身の宣言で分けるのは、同じ rule の中で決まりが変わるため —— バージョンを名乗らない
 * 実行でも、古い archive を新しい決まりで落とさない。
 *
 * **値を置き換えた URL には方針を照らさない (WACZ Profile 1.22.0 の urlPolicies)。** 取り込みは置き換える前の URL に方針を
 * 照らすので、シークレットを名乗る package で `***` を持つ URL は、取り込みが当てたのと別の方針に当たるか、どれにも当たらない。
 * 置き換えで 2 つの URL が 1 つになるので、索引の MIME もどちらの URL の物か分からない。そういう `document.url` には ① を
 * 当てず、そういう after-load の行は、伏せた文書の写しかを言えないので ② で落とさない。写しの URL と `document-uri` は残す値も
 * 置き換えるので、`document.url` と同じ字とは限らない —— 値を置き換えた `document-uri` が在れば、身元の warning も出さない。
 * `***` の無い URL は今までどおり見る。
 *
 * **`datapackage.json` の `title` は見ない。** WACZ Profile は「ページから読んではならない」と言う
 * だけで、何を書くかは定めていない。伏せた題を archive は持っていないので、読んだものかどうかを
 * 照らしようがない。
 *
 * **`document` の無い archive は見ない。** WACZ Profile 1.10.0 より前の archive には身元が無く、
 * 照らしようがない。バージョンを渡さずに走らせたとき、古い archive を一斉に落とさないためでもある。
 *
 * Spec: https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.19.0/#document
 *   （`document-uri` は https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/#snapshots）
 */
import { ok } from "../../result.js";
import { fieldValues, parseWarcFieldsBody } from "../../wacz/named-fields.js";
import { getHeader, parseWarcRecord } from "../../wacz/warc-header.js";
import { iterateWarcMembers } from "../../wacz/warc-iter.js";
import { parsePagesJsonl, type PagesJsonlEntry } from "../../wacz/pages.js";
import type { WaczReader } from "../../wacz/reader.js";
import { AXTREE_ENTRY, readAxtree } from "../browserhive-axtree.js";
import {
  contentTypePolicyFor,
  firstUrlPolicy,
  mayHoldReplacedValue,
  mimesByUrl,
  policiesOf,
  type Policies,
} from "../browserhive-policies.js";
import { isRecord, readCapture } from "../browserhive-storage.js";
import type { Issue, ValidationRule } from "../domain.js";

const RULE = "browserhive/document-withheld";
const DATAPACKAGE = "datapackage.json";
const PAGES_ENTRY = "pages/pages.jsonl";

/** 方針の名を持つ理由 (WACZ Profile 1.10.0)。どれも `document.url` から照らし直せる。 */
const POLICY_REASONS_1_10: ReadonlySet<string> = new Set(["url-policy", "content-type", "no-archive"]);
/** WACZ Profile 1.11.0 から、要求しなかった文書を名乗る `deny` が加わる。 */
const POLICY_REASONS_1_11: ReadonlySet<string> = new Set([...POLICY_REASONS_1_10, "deny"]);
/** 読んだ文書を言えないときの理由。照らし直すものが無い。 */
const UNATTRIBUTED = "unattributed";

/** `conformsTo` の URL から読む WACZ Profile のバージョン。`/wacz-profile/1.11.0/` の形。 */
const CONFORMS_TO_VERSION = /\/wacz-profile\/(\d+)\.(\d+)\.(\d+)\//;

/** after-load の写しの行の `url` の頭。後ろに、その時点の文書の URL（断片なし）が続く。 */
const AFTER_LOAD_URI = "urn:browserhive:snapshot:after-load:";

/**
 * archive が `deny` を伏せる理由として扱うバージョン (WACZ Profile 1.11.0 以降) を名乗るか。名乗りが無いか
 * 読めなければ、1.11.0 からの決まりで照らす。
 */
const denyWithholds = (conformsTo: unknown): boolean => {
  if (typeof conformsTo !== "string") return true;
  const match = CONFORMS_TO_VERSION.exec(conformsTo);
  if (match === null) return true;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 1 || (major === 1 && minor >= 11);
};

/** 型の名前。落ちたときに何が在ったかを言うため。 */
const typeName = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/**
 * 方針だけから決まる、文書の扱い。`document.url` と、その URL の記録の MIME から。
 *
 * `deny` が最初に当たった文書は要求されない。WACZ Profile 1.11.0 からは `"deny"` で伏せ、1.10.0 では
 * 何も伏せない (上の説明)。記録の無い文書 (`no-archive`・`deny`) には MIME が無いので、
 * content-type の方針は照らしようがない。
 */
const expectedFor = (
  url: string,
  mimes: readonly string[],
  policies: Policies,
  denyIsReason: boolean,
): "url-policy" | "content-type" | "no-archive" | "deny" | undefined => {
  const first = firstUrlPolicy(url, policies);
  if (first?.action === "no-body") return "url-policy";
  if (first?.action === "no-archive") return "no-archive";
  if (first?.action === "deny") return denyIsReason ? "deny" : undefined;
  if (first !== undefined) return undefined;
  return contentTypePolicyFor(mimes, policies) !== undefined ? "content-type" : undefined;
};

/**
 * content-type の方針が文書に当たったかを、archive から言えないか。どの URL の方針にも当たらず、content-type の
 * 方針が在り、文書の URL の記録が無いとき —— ページの中で URL だけが替わった文書 (pushState) の形。
 *
 * 方針が照らすのは文書の media type で、URL が替わっても文書も型も替わらない。MIME を読む記録が無いので、
 * `"content-type"` で伏せたのも、伏せなかったのも、方針と食い違うとは言えない。
 */
const contentTypeUnknown = (url: string, mimes: ReadonlyMap<string, readonly string[]>, policies: Policies): boolean =>
  !mimes.has(url) && policies.contentTypePolicies.length > 0 && firstUrlPolicy(url, policies) === undefined;

/**
 * BrowserHive WARC の metadata の記録が、文書の URL として記録しているもの。
 *
 * - `recorded`: `actions` のどれかを名乗る記録の `WARC-Target-URI`。BrowserHive は記録しなかった要求 (`no-archive`) と
 *   送らなかった要求 (`deny`) をこの形で残す
 * - `snapshots`: 写しの metadata（`snapshot` の欄を持つ）とスクリーンショットの metadata（`screenshot` の欄を持つ）の
 *   `document-uri` から断片を除いたもの。`document-uri` は `location.href` なので断片を含み、`document.url` は含まない
 */
const documentUrlsInMetadata = async (
  wacz: WaczReader,
  actions: ReadonlySet<string>,
): Promise<{ recorded: Set<string>; snapshots: Set<string> }> => {
  const recorded = new Set<string>();
  const snapshots = new Set<string>();
  for (const entry of wacz.warcEntries()) {
    const buf = await wacz.readEntry(entry);
    if (buf === undefined) continue;
    for (const member of iterateWarcMembers(buf, { loose: true })) {
      const record = parseWarcRecord(member.raw);
      if (record === null || (getHeader(record, "WARC-Type") ?? "").toLowerCase() !== "metadata") continue;
      const { fields } = parseWarcFieldsBody(record.body);
      const target = getHeader(record, "WARC-Target-URI");
      if (target !== undefined && fieldValues(fields, "action").some((action) => actions.has(action))) recorded.add(target);
      if (fieldValues(fields, "snapshot").length > 0 || fieldValues(fields, "screenshot").length > 0) {
        for (const uri of fieldValues(fields, "document-uri")) snapshots.add(uri.split("#", 1)[0] ?? uri);
      }
    }
  }
  return { recorded, snapshots };
};

/** after-load の写しの行が名乗る、その時点の文書の URL。その形の行でなければ `undefined`。 */
const afterLoadDocumentUrl = (page: PagesJsonlEntry): string | undefined =>
  page["stage"] === "after-load" && typeof page.url === "string" && page.url.startsWith(AFTER_LOAD_URI)
    ? page.url.slice(AFTER_LOAD_URI.length)
    : undefined;

export const browserhiveDocumentWithheldRule: ValidationRule = {
  name: "browserhive/document-withheld",
  descriptionKey: `${RULE}.desc`,
  conformance: "MUST",
  docs: [
    {
      label: "BrowserHive WACZ Profile §document",
      url: {
        en: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.19.0/#document",
        ja: "https://uraitakahito.github.io/browserhive-specs/wacz-profile/1.19.0/ja/#document",
      },
    },
    {
      label: "BrowserHive WARC Profile §Snapshots",
      url: {
        en: "https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/#snapshots",
        ja: "https://uraitakahito.github.io/browserhive-warc-spec/1.1.0/ja/#snapshots",
      },
    },
  ],
  applicability: {
    excludeProfiles: ["spec", "lenient"],
    requiresCapture: true,
    profileVersions: { browserhive: ">=13.0.0" },
  },
  run: async (wacz) => {
    const capture = await readCapture(wacz);
    if (capture === undefined) return ok([]);
    const document = capture["document"];
    if (document === undefined) return ok([]);

    const issue = (
      messageKey: string,
      params: Record<string, string>,
      entry: string,
      severity: "error" | "warning" = "error",
    ): Issue => ({
      rule: RULE,
      severity,
      messageKey: `${RULE}.${messageKey}`,
      ...(Object.keys(params).length > 0 && { params }),
      location: { entry },
    });

    if (!isRecord(document)) {
      return ok([issue("not-object", { found: typeName(document) }, DATAPACKAGE)]);
    }

    const issues: Issue[] = [];
    const denyIsReason = denyWithholds(capture["conformsTo"]);
    const policyReasons = denyIsReason ? POLICY_REASONS_1_11 : POLICY_REASONS_1_10;
    const withheld = document["withheld"];
    const url = typeof document["url"] === "string" ? document["url"] : undefined;
    const declared = typeof withheld === "string" ? withheld : undefined;
    const mimes = await mimesByUrl(wacz);
    const settings = capture["settings"];
    // 方針が読めなければ照らさない。settings の不在や形は別の rule が言う。
    const policies = isRecord(settings) ? policiesOf(settings) : undefined;

    if (withheld !== undefined && (declared === undefined || (!policyReasons.has(declared) && declared !== UNATTRIBUTED))) {
      issues.push(issue("unknown-reason", { found: declared ?? typeName(withheld) }, DATAPACKAGE));
    }

    // ① 方針に照らし直す。読んだ文書を言えないなら、照らすものが無い。
    if (declared !== UNATTRIBUTED) {
      if (url === undefined) {
        issues.push(issue("missing-url", {}, DATAPACKAGE));
      } else {
        const knownReason = withheld === undefined || (declared !== undefined && policyReasons.has(declared));
        if (policies !== undefined && knownReason && !mayHoldReplacedValue(url, capture)) {
          const expected = expectedFor(url, mimes.get(url) ?? [], policies, denyIsReason);
          if (declared === undefined && expected !== undefined) {
            issues.push(issue("should-withhold", { url, expected }, DATAPACKAGE));
          } else if (declared !== undefined && expected === undefined) {
            // MIME を言えない文書の content-type は照らせない。ほかの理由は URL だけで決まるので、今までどおり言う。
            if (declared !== "content-type" || !contentTypeUnknown(url, mimes, policies)) {
              issues.push(issue("should-not-withhold", { url, declared }, DATAPACKAGE));
            }
          } else if (declared !== undefined && expected !== undefined && declared !== expected) {
            issues.push(issue("wrong-reason", { url, declared, expected }, DATAPACKAGE));
          }
        }
        // 身元は archive の中を指す。索引に無ければ、no-archive (1.11.0 からは deny も) の記録と写しの
        // document-uri を探す (WARC を読むのはこのときだけ)。
        const recordedAs: ReadonlySet<string> = new Set(denyIsReason ? ["no-archive", "deny"] : ["no-archive"]);
        if (!mimes.has(url)) {
          const { recorded, snapshots } = await documentUrlsInMetadata(wacz, recordedAs);
          // 値を置き換えた document-uri は残す値も置き換えてあるので、document.url と同じ字とは限らない (1.22.0)。
          const found =
            recorded.has(url) || snapshots.has(url) || [...snapshots].some((uri) => mayHoldReplacedValue(uri, capture));
          if (!found) issues.push(issue("not-in-archive", { url }, DATAPACKAGE, "warning"));
        }
      }
    }

    const pagesBuf = await wacz.readEntry(PAGES_ENTRY);
    const pages = pagesBuf === undefined ? [] : parsePagesJsonl(pagesBuf.toString("utf-8")).entries;
    const tree = await readAxtree(wacz);

    if (withheld !== undefined) {
      // ② 伏せたなら、その文書から読んだものは無い。方針の当たらない文書の after-load の行は別の文書から読んだ物。
      //    URL が同じなら伏せた文書そのもの。方針が読めなければ、URL で分かるものだけを分ける。値を置き換えた URL の行は、
      //    字が同じでも違っても伏せた文書の写しかを言えず、方針にも照らせない (1.22.0)。
      const readFromAnotherDocument = (page: PagesJsonlEntry): boolean => {
        const at = afterLoadDocumentUrl(page);
        if (at === undefined) return false;
        if (mayHoldReplacedValue(at, capture)) return true;
        if (at === url) return false;
        return policies === undefined || expectedFor(at, mimes.get(at) ?? [], policies, denyIsReason) === undefined;
      };
      const reason = declared ?? typeName(withheld);
      for (const page of pages) {
        if (!readFromAnotherDocument(page)) {
          if (page["text"] !== undefined) issues.push(issue("text-present", { withheld: reason }, PAGES_ENTRY));
          if (page.title !== undefined) issues.push(issue("title-present", { withheld: reason }, PAGES_ENTRY));
        }
        const textWithheld = page["textWithheld"];
        if (textWithheld !== undefined && textWithheld !== withheld) {
          issues.push(
            issue(
              "text-withheld-mismatch",
              { textWithheld: typeof textWithheld === "string" ? textWithheld : typeName(textWithheld), withheld: reason },
              PAGES_ENTRY,
            ),
          );
        }
      }
      if (tree !== null) issues.push(issue("axtree-present", { withheld: reason }, AXTREE_ENTRY));
    } else {
      // ③ 伏せていないなら、理由は無く、ツリーは読んだ文書を名乗る。
      for (const page of pages) {
        const textWithheld = page["textWithheld"];
        if (textWithheld !== undefined) {
          issues.push(
            issue(
              "text-withheld-unexpected",
              { textWithheld: typeof textWithheld === "string" ? textWithheld : typeName(textWithheld) },
              PAGES_ENTRY,
            ),
          );
        }
      }
      if (tree !== null && url !== undefined) {
        for (const { lineNumber, parsed } of tree) {
          // 読めない行や url の無い行は browserhive/axtree-shape が言う。
          const treeUrl = parsed?.["url"];
          if (typeof treeUrl === "string" && treeUrl !== url) {
            issues.push(issue("tree-url", { line: String(lineNumber), treeUrl, url }, AXTREE_ENTRY));
          }
        }
      }
    }
    return ok(issues);
  },
};
