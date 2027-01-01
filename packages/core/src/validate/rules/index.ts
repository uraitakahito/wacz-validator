/**
 * Rule registry — engine が実行時に参照する唯一のリスト。
 *
 * 新しい rule を追加する = 専用ファイルから export して、`DEFAULT_RULES`
 * に append する。wacz-validator 内の他の層は新しい rule を知る必要が無い。
 * CLI の将来の `--rule` filter は `ValidationRule.name` で識別する。
 *
 * 順序は cosmetic な理由でしか効かない: renderer は rule が生成した
 * 順に issue を辿るので、意味的にまとまった rule (datapackage/*、
 * cdxj/*、warc/*) を並べておくと読みやすい。
 */
import { multiWaczMemberHashesRule } from "./multi-wacz-member-hashes.js";
import { multiWaczMembersAreWaczRule } from "./multi-wacz-members-are-wacz.js";
import { multiWaczMembersStoredRule } from "./multi-wacz-members-stored.js";
import type { Conformance, DocLink, ValidationRule } from "../domain.js";
import { browserhiveTlsChainRule } from "./browserhive-tls-chain.js";
import { browserhiveAxtreeShapeRule } from "./browserhive-axtree-shape.js";
import { browserhiveUrlPoliciesRule } from "./browserhive-url-policies.js";
import { browserhivePolicyNotTruncatedRule } from "./browserhive-policy-not-truncated.js";
import { browserhiveBehaviorsShapeRule } from "./browserhive-behaviors-shape.js";
import { browserhivePreloadShapeRule } from "./browserhive-preload-shape.js";
import { browserhiveDenyEnforcedRule } from "./browserhive-deny-enforced.js";
import { browserhiveWindowShapeRule } from "./browserhive-window-shape.js";
import { browserhiveUninterceptedListedRule } from "./browserhive-unintercepted-listed.js";
import { browserhiveInterruptedListedRule } from "./browserhive-interrupted-listed.js";
import { browserhiveEvictedListedRule } from "./browserhive-evicted-listed.js";
import { browserhiveUnrecordedListedRule } from "./browserhive-unrecorded-listed.js";
import { browserhiveServiceWorkersRule } from "./browserhive-service-workers.js";
import { browserhiveCrashedTargetsListedRule } from "./browserhive-crashed-targets-listed.js";
import { browserhivePayloadCharsetRule } from "./browserhive-payload-charset.js";
import { browserhiveWarcFilesRule } from "./browserhive-warc-files.js";
import { browserhiveWaczNameRule } from "./browserhive-wacz-name.js";
import { browserhiveExchangeInOneFileRule } from "./browserhive-exchange-in-one-file.js";
import { browserhiveWarcinfoDeclaresProfileRule } from "./browserhive-warcinfo-declares-profile.js";
import { browserhiveSnapshotsRule } from "./browserhive-snapshots.js";
import { browserhiveFrameSnapshotsRule } from "./browserhive-frame-snapshots.js";
import { browserhiveScreenshotsRule } from "./browserhive-screenshots.js";
import { browserhiveDocumentRecordedRule } from "./browserhive-document-recorded.js";
import { browserhiveRedactedRecordsRule } from "./browserhive-redacted-records.js";
import { browserhiveHttpMessageLengthRule } from "./browserhive-http-message-length.js";
import { browserhiveDigestFormRule } from "./browserhive-digest-form.js";
import { browserhiveLogsShapeRule } from "./browserhive-logs-shape.js";
import { browserhiveTraceShapeRule } from "./browserhive-trace-shape.js";
import { browserhiveRandomShapeRule } from "./browserhive-random-shape.js";
import { browserhiveRobotsOverrideShapeRule } from "./browserhive-robots-override-shape.js";
import { browserhiveUserAgentRecordedRule } from "./browserhive-user-agent-recorded.js";
import { browserhiveDocumentWithheldRule } from "./browserhive-document-withheld.js";
import { browserhiveDismissalShapeRule } from "./browserhive-dismissal-shape.js";
import { browserhiveSettingsShapeRule } from "./browserhive-settings-shape.js";
import { browserhiveSettleDeadlineRule } from "./browserhive-settle-deadline.js";
import { browserhiveSettleShapeRule } from "./browserhive-settle-shape.js";
import { browserhiveStorageInventoryRule } from "./browserhive-storage-inventory.js";
import { browserhiveStorageShapeRule } from "./browserhive-storage-shape.js";
import { browserhiveTlsSanRule } from "./browserhive-tls-san.js";
import { cdxjFilenameRule } from "./cdxj-filename.js";
import { cdxjIndexRecognisedRule } from "./cdxj-index-recognised.js";
import { cdxjIndexValidDataRule } from "./cdxj-index-valid-data.js";
import { cdxjNonGzippedRule } from "./cdxj-non-gzipped.js";
import { cdxjPagesMainpageRule } from "./cdxj-pages-mainpage.js";
import { cdxjWarcOffsetsRule } from "./cdxj-warc-offsets.js";
import { datapackageDigestRule } from "./datapackage-digest.js";
import { datapackageFrictionlessSchemaRule } from "./datapackage-frictionless-schema.js";
import { datapackageFrictionlessStructureRule } from "./datapackage-frictionless-structure.js";
import { datapackageHashesRule } from "./datapackage-hashes.js";
import { datapackageProfileRule } from "./datapackage-profile.js";
import { datapackageResourcesCompleteRule } from "./datapackage-resources-complete.js";
import { datapackageWaczVersionRule } from "./datapackage-wacz-version.js";
import { pagesPageSchemaRule } from "./pages-page-schema.js";
import { waczAuthSignatureRule } from "./wacz-auth-signature.js";
import { waczFileExtensionRule } from "./wacz-file-extension.js";
import { waczRequiredFilesRule } from "./wacz-required-files.js";
import { waczReservedDirsCleanRule } from "./wacz-reserved-dirs-clean.js";
import { warcBlockDigestRule } from "./warc-block-digest.js";
import { warcContentTypeRule } from "./warc-content-type.js";
import { warcExtensionRule } from "./warc-extension.js";
import { warcFieldValuesRule } from "./warc-field-values.js";
import { warcFieldsByTypeRule } from "./warc-fields-by-type.js";
import { warcMandatoryFieldsRule } from "./warc-mandatory-fields.js";
import { warcMembersIndependentRule } from "./warc-members-independent.js";
import { warcPayloadDigestRule } from "./warc-payload-digest.js";
import { warcRecordRelationsRule } from "./warc-record-relations.js";
import { warcRecordStructureRule } from "./warc-record-structure.js";
import { warcRecordingCompleteRule } from "./warc-recording-complete.js";
import { warcRevisitRule } from "./warc-revisit.js";
import { warcSegmentationRule } from "./warc-segmentation.js";
import { warcStorageStoreRule } from "./warc-storage-store.js";
import { warcTruncatedRule } from "./warc-truncated.js";

/**
 * 完全な validation セット。datapackage 系と cdxj の構造 check を
 * 先頭に置くことで、最も可能性の高い producer バグが report の上の方に
 * 上がる。cross-layer rule や WARC 内部 rule はその後に続く。
 *
 * library consumer が subset を渡したいときは `runValidation({ rules })`
 * に独自配列を渡せる — engine は `readonly ValidationRule[]` を受け
 * るので、ここからの cherry-pick で柔軟に組める。
 */
export const DEFAULT_RULES: readonly ValidationRule[] = [
  // §5.2 の構造的な MUST 欠落を最上段で。ファイルが欠けていれば他の
  // rule の指摘は二次的なので、最初に「そもそも揃っているか」を出す。
  waczAuthSignatureRule,
  waczRequiredFilesRule,
  // 予約ディレクトリ(archive/indexes/pages)に異物が無いか(MUST NOT)。
  waczReservedDirsCleanRule,
  // WACZ のファイルの名前が .wacz で終わるか (Zip Format File Extension の MUST)。名前は ZIP の外の事柄なので warning。
  waczFileExtensionRule,
  datapackageProfileRule,
  datapackageWaczVersionRule,
  datapackageHashesRule,
  // 補助: 汎用 descriptor の整形式を公式 Frictionless スキーマで検証 (warning)。
  datapackageFrictionlessSchemaRule,
  // Frictionless の構造 MUST (resources 必須・各 resource に name と path|data) を error で。
  datapackageFrictionlessStructureRule,
  // §5.2.5 digest(SHOULD)+ 全ファイルが resources に列挙されているか(MUST)。
  datapackageDigestRule,
  datapackageResourcesCompleteRule,
  // §5.2.3 pages.jsonl の各 page 行が url/ts を持つか(MUST)。
  pagesPageSchemaRule,
  // cdxj/index-recognised-by-wabac は他の cdxj/* rule より先に来る。
  // 「index が全く無い」状態を最優先で出して、index を読む派生 rule
  // の二次的な不満より前に置きたいため。
  cdxjIndexRecognisedRule,
  // 「index は存在し認識される」の次に「その中身が CDXJ として妥当か」
  // (§5.2.2 MUST contain CDXJ data)。中身がゴミなら以降の filename /
  // offset / mainpage check は前提を欠くので、cdxj 群の早い段で出す。
  cdxjIndexValidDataRule,
  cdxjNonGzippedRule,
  cdxjFilenameRule,
  // §5.2.1 WARC の拡張子と中身の gzip 状態の整合。
  warcExtensionRule,
  warcStorageStoreRule,
  warcMembersIndependentRule,
  // WARC 1.1 の記録の形と欄 (どの profile でも走る)。記録の形が崩れていれば欄の rule は
  // その記録を見ないので、形を先に出す。
  warcRecordStructureRule,
  warcMandatoryFieldsRule,
  warcFieldsByTypeRule,
  warcFieldValuesRule,
  warcContentTypeRule,
  warcRevisitRule,
  warcSegmentationRule,
  warcRecordRelationsRule,
  warcTruncatedRule,
  cdxjWarcOffsetsRule,
  cdxjPagesMainpageRule,
  warcPayloadDigestRule,
  warcBlockDigestRule,
  // browserhive profile 限定: BrowserHive WARC の metadata レコード(未完了/失敗)の比率を
  // 可視化する。spec/lenient では excludeProfiles で除外される。
  warcRecordingCompleteRule,
  // browserhive profile 限定: tls member の証明書チェーンを、パッケージの中だけで
  // 検証する。ルートストアは見ない —— 検査する側の環境と時刻で答えが変わるため。
  browserhiveTlsChainRule,
  browserhiveAxtreeShapeRule,
  browserhiveBehaviorsShapeRule,
  // 遷移の前に走らせた preload のスクリプトの記録 preload/scripts.jsonl と settings.preload が 1 つの主張として
  // 揃い、行が決まった member を持つか (WACZ Profile 1.8.0。1.32.0 から、行は source か digest のどちらか 1 つ)。
  browserhivePreloadShapeRule,
  browserhiveDismissalShapeRule,
  browserhiveSettingsShapeRule,
  // 読み込み後の待ちの終わり方。形は MUST、期限に当たったことは warning で見せる。
  browserhiveSettleShapeRule,
  browserhiveSettleDeadlineRule,
  browserhiveUrlPoliciesRule,
  // 方針で省いた本文が、上限で落とした本文として完全性に載っていないか (BrowserHive WACZ Profile 1.9.0 の MUST NOT)。
  browserhivePolicyNotTruncatedRule,
  // ページの文字・題・ツリーを、読んだ文書の扱いで決めているか (WACZ Profile 1.10.0 の document、
  // 1.11.0 から deny も)。
  browserhiveDocumentWithheldRule,
  // deny の当たった URL に、送った要求や届いた応答の記録が無いか (WACZ Profile 1.11.0 の policies)。
  browserhiveDenyEnforcedRule,
  // 開かせなかったウィンドウの記録の形 (WACZ Profile 1.12.0 の windows)。
  browserhiveWindowShapeRule,
  // 取り込めなかった本文の記録が完全性の一覧と一致し、response が WARC-Truncated: unspecified を持つか
  // (WACZ Profile 1.13.0 の payloads)。
  browserhiveUninterceptedListedRule,
  browserhiveInterruptedListedRule,
  browserhiveEvictedListedRule,
  browserhiveUnrecordedListedRule,
  browserhiveServiceWorkersRule,
  // completeness.crashedTargets の形・complete との食い違い・整列・伏せる URL (WACZ Profile 1.21.0)。
  browserhiveCrashedTargetsListedRule,
  // 文字の本文が、書き手が文字符号を変えた物に見えないか (WACZ Profile 1.13.0 の payloads。推測なので warning)。
  browserhivePayloadCharsetRule,
  // archive/ の WARC の名前・連番・先頭の warcinfo・最後以外の本の大きさ (WACZ Profile 1.14.0 の Archive files)。
  browserhiveWarcFilesRule,
  // WACZ の名前が .browserhive.wacz で終わるか (WACZ Profile 1.25.0 の Package name。SHOULD なので warning)。
  browserhiveWaczNameRule,
  // 1 つの交信 (response・request・metadata) が同じ本に在るか (同じく 1.14.0)。
  browserhiveExchangeInOneFileRule,
  // 各本の warcinfo が BrowserHive WARC Profile のバージョンを 1 つだけ名乗り、全部の本で同じか (WACZ Profile 1.16.0)。
  browserhiveWarcinfoDeclaresProfileRule,
  // DOM の写しが、snapshots・WARC の resource と metadata の組・ページ一覧・索引で辻褄が合い、script を持たないか
  // (WACZ Profile 1.17.0・WARC Profile 1.1.0)。
  browserhiveSnapshotsRule,
  // 子フレームの写しが、snapshots の frames・WARC の resource と metadata の組・親の写しの属性・索引で辻褄が合い、
  // ページ一覧に載らず、script を持たないか (WACZ Profile 1.27.0・WARC Profile 1.5.0)。
  browserhiveFrameSnapshotsRule,
  // 時点ごとのスクリーンショットが、screenshots・WARC の resource と metadata の組・索引で辻褄が合い、絵を持っては
  // ならない package が絵を持たず、block が WebP の静止画か (WACZ Profile 1.24.0・WARC Profile 1.3.0)。
  browserhiveScreenshotsRule,
  // 主フレームの写しとスクリーンショットの文書（http・https）に、それを届けた response の記録が在るか (WARC Profile 1.1.0・
  // 1.3.0 の document-record)。違反ではないので warning。
  browserhiveDocumentRecordedRule,
  // 値を置き換えたレコードと、値を含む本文を落としたレコードの名乗りと形 (WARC Profile 1.2.0)。値が残っていないことは見ない。
  browserhiveRedactedRecordsRule,
  // response・request のレコードの HTTP の Content-Length が持つ本文の長さを言い、Transfer-Encoding を持たないか
  // (WARC Profile 1.6.0・1.7.0)。送る本文を持たない応答や、本文を得られなかった要求に、送った長さや chunked が残っていないか。
  browserhiveHttpMessageLengthRule,
  // どの記録の WARC-Block-Digest・WARC-Payload-Digest も sha256: と小文字の 16 進 64 字か (WARC Profile 1.9.0)。
  // 値が合うかは warc/payload-digest・warc/block-digest が見る。
  browserhiveDigestFormRule,
  // 取り込みのログ logs/capture.jsonl が在り、各行が決まった member と値を持ち、settings と document に合うか
  // (WACZ Profile 1.19.0)。
  browserhiveLogsShapeRule,
  // 取り込みの trace trace/events.jsonl が在り、resources に載り、要約 (browserhive:capture.trace) と行の数が合い、
  // 各行が決まった member と値を持ち、record が archive/ の response を名指すか (WACZ Profile 1.23.0)。
  browserhiveTraceShapeRule,
  // 乱数の記録 random/values.jsonl・random/recorder.js が要約 (browserhive:capture.random) の recorded に合って在り、
  // resources に載り、各行が決まった member と値を持ち、record が archive/ の response を名指すか (WACZ Profile 1.26.0)。
  browserhiveRandomShapeRule,
  // 要求者の申告 browserhive:capture.robotsOverride が、在るなら決まった member と値を持つか (WACZ Profile 1.29.0)。
  // 任意の member なので、無ければ何も言わない。申告が本当かは見ない。
  browserhiveRobotsOverrideShapeRule,
  // settings.userAgent が、主文書の request レコードの User-Agent と同じか (WACZ Profile 1.20.0)。
  browserhiveUserAgentRecordedRule,
  browserhiveStorageInventoryRule,
  browserhiveStorageShapeRule,
  // browserhive profile 限定: 記録された tls の san を、同じパッケージに入っている証明書と突き合わせる
  // (browserhive/tls-chain と対)。san は browserhive 3.7.0 で入ったのでバージョンの条件を持つ。
  browserhiveTlsSanRule,
  // 包んだ束 (multi-wacz-package。CAPTURE-33) の外にだけ当てる。葉の WACZ では excluded。中の entry が在って無圧縮か・
  // 外の hash と bytes が中と合うか・中が WACZ で入れ子が 1 段か。中の WACZ は engine が 1 本ずつ上の規則で見る。
  multiWaczMembersStoredRule,
  multiWaczMemberHashesRule,
  multiWaczMembersAreWaczRule,
];

/**
 * rule 名 → spec の規範レベル(RFC 2119)の対応。`DEFAULT_RULES` の宣言から
 * 導出するので二重管理は無い。renderer が issue.rule から表示用に引く
 * (`spec-sections.ts` の `specUrl` と対称な、render 時解決のパターン)。
 */
const RULE_CONFORMANCE = new Map<string, Conformance>(
  DEFAULT_RULES.map((rule) => [rule.name, rule.conformance]),
);

/** rule 名から spec 規範レベルを引く。未知の rule 名は `undefined`(badge を出さない)。 */
export const conformanceForRule = (rule: string): Conformance | undefined =>
  RULE_CONFORMANCE.get(rule);

/**
 * rule 名 → 出典リンクの対応。`RULE_CONFORMANCE` と同じく `DEFAULT_RULES` の
 * 宣言から導出する — 以前は rule-docs.ts という別表に持っていたが、rule を
 * 書く人が「出典も書く」と気づける場所ではなかった。
 */
const RULE_DOCS = new Map<string, readonly DocLink[]>(
  DEFAULT_RULES.map((rule) => [rule.name, rule.docs]),
);

/** rule 名から出典リンク群を引く。未知の rule 名は `undefined`(リンクを出さない)。 */
export const docsForRule = (rule: string): readonly DocLink[] | undefined =>
  RULE_DOCS.get(rule);

/** Re-export for tests / library consumers that want to compose their own list. */
export {
  cdxjFilenameRule,
  cdxjIndexRecognisedRule,
  cdxjIndexValidDataRule,
  cdxjNonGzippedRule,
  cdxjPagesMainpageRule,
  cdxjWarcOffsetsRule,
  datapackageDigestRule,
  datapackageFrictionlessSchemaRule,
  datapackageFrictionlessStructureRule,
  datapackageHashesRule,
  datapackageProfileRule,
  datapackageResourcesCompleteRule,
  datapackageWaczVersionRule,
  multiWaczMemberHashesRule,
  multiWaczMembersAreWaczRule,
  multiWaczMembersStoredRule,
  pagesPageSchemaRule,
  waczAuthSignatureRule,
  waczFileExtensionRule,
  waczRequiredFilesRule,
  waczReservedDirsCleanRule,
  warcBlockDigestRule,
  warcContentTypeRule,
  warcExtensionRule,
  warcFieldValuesRule,
  warcFieldsByTypeRule,
  warcMandatoryFieldsRule,
  warcMembersIndependentRule,
  warcPayloadDigestRule,
  warcRecordRelationsRule,
  warcRecordStructureRule,
  warcRecordingCompleteRule,
  warcRevisitRule,
  warcSegmentationRule,
  warcStorageStoreRule,
  warcTruncatedRule,
};
