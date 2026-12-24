/**
 * 包んだ束 (`datapackage.json` の `profile` が `multi-wacz-package`) を見分け、中の WACZ を並べる (CAPTURE-33)。
 *
 * 形は wabac.js と Browsertrix の Collection の download の物: 無圧縮の zip の中に元の WACZ を entry として入れ、外の
 * `resources` に `name`・`path`・`hash`・`bytes` を書く。外には `archive/`・`indexes/`・`pages/` が無い。仕様は草案のまま
 * (webrecorder/specs #112・#129・PR #135) で、草案の名は `multi-wacz` だが、実装はみな `multi-wacz-package` を使う。
 *
 * engine はこれで束を見分け、外には束の規則 (`multi-wacz/*`) だけを当て、中の WACZ を 1 本ずつ今の規則で見る。
 */
import type { WaczReader } from "../wacz/reader.js";
import { datapackageOf } from "./datapackage-source.js";

export const MULTI_WACZ_PROFILE = "multi-wacz-package";

/** 外の `resources` の 1 行 (中の WACZ)。 */
export interface MemberResource {
  name: string;
  path: string;
  hash: string | undefined;
  bytes: number | undefined;
}

/** 包んだ束か。`datapackage.json` が読めなければ束でない (葉の規則が、読めない事を言う)。 */
export const isMultiWacz = async (wacz: WaczReader): Promise<boolean> => {
  const { parsed } = await datapackageOf(wacz);
  return parsed !== null && (parsed as Record<string, unknown>)["profile"] === MULTI_WACZ_PROFILE;
};

/** 外の `resources` を、中の WACZ として並べる。`path` が文字列でない行は落とす (`members-stored` が言う)。 */
export const memberResources = async (wacz: WaczReader): Promise<MemberResource[]> => {
  const { parsed } = await datapackageOf(wacz);
  const resources = parsed === null ? undefined : (parsed as Record<string, unknown>)["resources"];
  if (!Array.isArray(resources)) return [];
  return resources.flatMap((raw: unknown): MemberResource[] => {
    if (typeof raw !== "object" || raw === null) return [];
    const r = raw as Record<string, unknown>;
    if (typeof r["path"] !== "string") return [];
    return [
      {
        name: typeof r["name"] === "string" ? r["name"] : r["path"],
        path: r["path"],
        hash: typeof r["hash"] === "string" ? r["hash"] : undefined,
        bytes: typeof r["bytes"] === "number" ? r["bytes"] : undefined,
      },
    ];
  });
};
