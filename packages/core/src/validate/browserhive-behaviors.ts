/**
 * `behaviors/` と `preload/` を読むための共有部分。
 *
 * rule ではないので `rules/` には置かない —— docs の抽出器は `rules/` 配下の
 * `.ts` をすべて rule と見なし、`name` と `conformance` を読めないファイルが
 * あると落ちる (`browserhive-axtree.ts` と同じ理由)。
 *
 * 2 つのエントリは同じ形の行を持つ。違うのは行が名乗る `profile` と、突き合わせる相手
 * (`settings.behaviors` のうち `origin` が `custom` の項目か、`settings.preload` の項目か) だけなので、
 * 行の検査と突き合わせはここに 1 つずつ置き、rule はそれを自分の名前の issue に直す。
 */
import { isRecord, profileAtLeast } from "./browserhive-storage.js";
import type { WaczReader } from "../wacz/reader.js";

/** リクエストが運んできた behavior を書くエントリ。 */
export const CUSTOM_ENTRY = "behaviors/custom.jsonl";
/** 遷移の前に走らせた preload のスクリプトを書くエントリ。 */
export const PRELOAD_ENTRY = "preload/scripts.jsonl";

/**
 * 行が `source` の代わりに `digest` を持てるバージョンか。BrowserHive WACZ Profile 1.32.0 から。
 *
 * 1.32.0 は行の `profile` を `/2` に上げ、行を「`profile`・`id` と、`source` か `digest` のちょうどどちらか 1 つ」に
 * 決めた。`settings` の項目は `archive` (`source` か `digest`) を持ち、行と項目は同じ顔ぶれで同じ順に並ぶ。
 * 名乗りが無いか読めない archive には、前のバージョンの決まりを当てる (`profileAtLeast` と同じ扱い)。
 */
export const linesMayCarryDigest = (conformsTo: unknown): boolean =>
  profileAtLeast(conformsTo, 1, 32);

/** `behaviors/custom.jsonl` の行が名乗る値。archive が名乗る WACZ Profile のバージョンで決まる。 */
export const behaviorsLineProfile = (conformsTo: unknown): string =>
  linesMayCarryDigest(conformsTo) ? "browserhive:behaviors/2" : "browserhive:behaviors/1";

/** `preload/scripts.jsonl` の行が名乗る値。 */
export const preloadLineProfile = (conformsTo: unknown): string =>
  linesMayCarryDigest(conformsTo) ? "browserhive:preload/2" : "browserhive:preload/1";

/** 行の `digest` の形。`sha256:` に小文字の 16 進数字 64 字 (WACZ Profile 1.32.0 §withheld-sources)。 */
const DIGEST_FORM = /^sha256:[0-9a-f]{64}$/;

export interface ScriptLine {
  lineNumber: number;
  /** JSON として読めなかった行は null。 */
  parsed: Record<string, unknown> | null;
}

/**
 * JSON Lines のエントリを行に分けて返す。エントリが無ければ `null` ——
 * **不在は違反ではない**ので、在るかどうかの判定を呼び出し側に残す。
 */
export const readScriptLines = async (
  wacz: WaczReader,
  entry: string,
): Promise<readonly ScriptLine[] | null> => {
  const raw = await wacz.readEntry(entry);
  if (raw === undefined) return null;

  return raw
    .toString("utf-8")
    .split("\n")
    .map((text, index) => ({ text, lineNumber: index + 1 }))
    .filter(({ text }) => text.trim() !== "")
    .map(({ text, lineNumber }) => {
      try {
        const parsed: unknown = JSON.parse(text);
        return { lineNumber, parsed: isRecord(parsed) ? parsed : null };
      } catch {
        return { lineNumber, parsed: null };
      }
    });
};

/** 行がコードについて持つ物。`source` か `digest`。 */
export type LineArchive = "source" | "digest";

/** 行の誤り。rule が自分の名前の messageKey に直す。 */
export type LineFault =
  | { key: "not-json" }
  | { key: "unknown-profile"; found: string }
  | { key: "missing-member"; members: string }
  | { key: "not-a-string"; members: string }
  | { key: "empty-source" }
  | { key: "source-and-digest" }
  | { key: "digest-form" };

/** 読めた行。`archive` は、行が持つ物が決まった時だけ在る。 */
export interface ReadLine {
  lineNumber: number;
  id: string;
  archive?: LineArchive;
}

export interface CheckedLines {
  faults: { lineNumber: number; fault: LineFault }[];
  /** `id` を読めた行。書かれた順。誤りの在った行も、`id` が読めれば入る (突き合わせで 2 度言わないため)。 */
  lines: ReadLine[];
}

/**
 * 行の形を検める。`withDigest` が偽なら前のバージョンの決まり (`profile`・`id`・`source`)、真なら 1.32.0 からの決まり
 * (`profile`・`id` と、`source` か `digest` のちょうどどちらか 1 つ)。
 *
 * `profile` が違う行はそこで打ち切る —— バージョンが違えば、下の member の検査は別の規則を当てていることになる。
 */
export const checkScriptLines = (
  raw: readonly ScriptLine[],
  expectedProfile: string,
  withDigest: boolean,
): CheckedLines => {
  const faults: CheckedLines["faults"] = [];
  const lines: ReadLine[] = [];
  for (const { lineNumber, parsed } of raw) {
    if (parsed === null) {
      faults.push({ lineNumber, fault: { key: "not-json" } });
      continue;
    }
    if (parsed["profile"] !== expectedProfile) {
      faults.push({ lineNumber, fault: { key: "unknown-profile", found: String(parsed["profile"]) } });
      continue;
    }
    const id = parsed["id"];
    // 仕様は member の数で言う (「`source` と `digest` のちょうどどちらか 1 つ」)。値が文字列かでなく、member が
    // 在るかで数える —— `"source": null` と `digest` を並べた行は、member を 2 つ持つ。
    const hasSource = "source" in parsed;
    const hasDigest = withDigest && "digest" in parsed;
    const missing = [
      ...("id" in parsed ? [] : ["id"]),
      ...(hasSource || hasDigest ? [] : [withDigest ? "source / digest" : "source"]),
    ];
    if (missing.length > 0) {
      faults.push({ lineNumber, fault: { key: "missing-member", members: missing.join(", ") } });
      if (typeof id === "string") lines.push({ lineNumber, id });
      continue;
    }
    // 在る member は、どれも文字列。
    const notStrings = [
      ...(typeof id === "string" ? [] : ["id"]),
      ...(hasSource && typeof parsed["source"] !== "string" ? ["source"] : []),
      ...(hasDigest && typeof parsed["digest"] !== "string" ? ["digest"] : []),
    ];
    if (typeof id !== "string") {
      faults.push({ lineNumber, fault: { key: "not-a-string", members: notStrings.join(", ") } });
      continue;
    }
    const name = id;
    if (hasSource && hasDigest) {
      faults.push({ lineNumber, fault: { key: "source-and-digest" } });
      lines.push({ lineNumber, id: name });
      continue;
    }
    if (notStrings.length > 0) {
      faults.push({ lineNumber, fault: { key: "not-a-string", members: notStrings.join(", ") } });
      lines.push({ lineNumber, id: name });
      continue;
    }
    if (hasDigest) {
      if (!DIGEST_FORM.test(parsed["digest"] as string)) {
        faults.push({ lineNumber, fault: { key: "digest-form" } });
      }
      lines.push({ lineNumber, id: name, archive: "digest" });
      continue;
    }
    // コードは 1 字以上で届く (BrowserHive の契約)。空の source は、コードを持たない行。
    if (parsed["source"] === "") faults.push({ lineNumber, fault: { key: "empty-source" } });
    lines.push({ lineNumber, id: name, archive: "source" });
  }
  return { faults, lines };
};

/** `settings` の項目。`archive` は 1.32.0 から。 */
export interface SettingsEntry {
  id: string;
  /** 項目が持つ `archive` の値。文字列でなければ undefined。 */
  archive?: string;
}

const entriesOf = (list: unknown, keep: (b: Record<string, unknown>) => boolean): SettingsEntry[] => {
  if (!Array.isArray(list)) return [];
  return list
    .filter((b): b is Record<string, unknown> => isRecord(b))
    .filter(keep)
    .flatMap((b) =>
      typeof b["id"] === "string"
        ? [{ id: b["id"], ...(typeof b["archive"] === "string" && { archive: b["archive"] }) }]
        : [],
    );
};

const settingsOf = (capture: Record<string, unknown> | undefined): Record<string, unknown> => {
  const settings = capture?.["settings"];
  return isRecord(settings) ? settings : {};
};

/**
 * `settings.behaviors` のうち、リクエストが運んできたと申告されている項目。
 *
 * 1.5.0 で `string[]` から `{ id, origin }[]` になった。古い形（文字の項目）は読まずに飛ばすので、
 * 1.5.0 より前の archive は、持ち込みを何も申告していない archive と同じに読む。
 *
 * それより前の archive に rule が当たらないわけではない。`browserhive/behaviors-shape` のバージョンの条件は
 * producer のバージョン（`browserhive >=8.6.0`）で、archive のバージョンではなく、`--profile browserhive@<バージョン>` を添えた
 * 実行でしか効かない。バージョンを添えない実行では、どの archive にもこの関数が当たる。
 */
export const customEntriesFromSettings = (
  capture: Record<string, unknown> | undefined,
): SettingsEntry[] => entriesOf(settingsOf(capture)["behaviors"], (b) => b["origin"] === "custom");

/** `settings.preload` の項目。member が配列でなければ undefined (member が無い事と、空の配列は別)。 */
export const preloadEntriesFromSettings = (
  capture: Record<string, unknown> | undefined,
): SettingsEntry[] | undefined => {
  const preload = settingsOf(capture)["preload"];
  return Array.isArray(preload) ? entriesOf(preload, () => true) : undefined;
};

/** 項目と行の食い違い。rule が自分の名前の messageKey に直す。 */
export type PairingFault =
  | { key: "source-missing"; id: string }
  | { key: "line-without-entry"; id: string; lineNumber: number }
  | { key: "order" }
  | { key: "archive-missing"; id: string }
  | { key: "archive-mismatch"; id: string; lineNumber: number; archive: string; found: LineArchive };

/**
 * 1.32.0 からの突き合わせ。項目と行は同じ顔ぶれで同じ順に並び、項目の `archive` は行が持つ物と合う。
 *
 * **1 回の報告で言い切る。** 同じ名前どうしを、出てくる順に組にする (同じ名前が 2 度出る事は在りうる —— 名前に
 * 決まりは無い —— ので、数で組む)。組にならなかった項目と行を 1 つずつ言い、組になった物は、欠けや余りが
 * 在っても、`archive` の食い違いと順の違いを照らす。欠けを直すまで次の誤りが出ない、という形にしない。
 */
export const pairEntriesWithLines = (
  entries: readonly SettingsEntry[],
  lines: readonly ReadLine[],
): PairingFault[] => {
  const faults: PairingFault[] = [];
  for (const entry of entries) {
    if (entry.archive !== "source" && entry.archive !== "digest") {
      faults.push({ key: "archive-missing", id: entry.id });
    }
  }

  // 名前ごとに、まだ組になっていない行の位置を、出てくる順に持つ。
  const waiting = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const queue = waiting.get(line.id);
    if (queue === undefined) waiting.set(line.id, [index]);
    else queue.push(index);
  });

  /** 組になった行の位置。項目の順。 */
  const paired: number[] = [];
  for (const entry of entries) {
    const index = waiting.get(entry.id)?.shift();
    if (index === undefined) {
      faults.push({ key: "source-missing", id: entry.id });
      continue;
    }
    paired.push(index);
    const line = lines[index];
    if (
      line?.archive !== undefined &&
      (entry.archive === "source" || entry.archive === "digest") &&
      entry.archive !== line.archive
    ) {
      faults.push({
        key: "archive-mismatch",
        id: entry.id,
        lineNumber: line.lineNumber,
        archive: entry.archive,
        found: line.archive,
      });
    }
  }

  // 組にならなかった行。行の順で言う。
  const taken = new Set(paired);
  lines.forEach((line, index) => {
    if (!taken.has(index)) {
      faults.push({ key: "line-without-entry", id: line.id, lineNumber: line.lineNumber });
    }
  });

  // 組になった物どうしの順。項目の順に並べた行の位置が、昇順でなければ順が違う。
  if (paired.some((index, i) => i > 0 && index < (paired[i - 1] ?? index))) {
    faults.push({ key: "order" });
  }
  return faults;
};
