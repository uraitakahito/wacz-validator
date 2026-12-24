/**
 * WACZ validation 用の SHA-256 helper。
 *
 * WACZ の digest は 2 つのフォーマットで現れる:
 *   - `datapackage.json` resource hash:    `sha256:<hex>`     (この module)
 *   - WARC `WARC-Payload-Digest` header:   `sha256:<base32>` か `sha256:<hex>`
 *                                          (`warc/payload-digest` rule が両方を読む。
 *                                          BrowserHive は v34.0.0 から hex)
 *
 * 後で片方を触る人に 2 つの形が見えるよう、1 モジュールにまとめている。
 *
 * WARC の `WARC-Block-Digest`・`WARC-Payload-Digest`（labelled-digest）を値と照らすのは
 * {@link checkLabelledDigest}。WARC 1.1 は algorithm を決めず、注釈（recommendation #80）が label の
 * 綴りと、Base16 と Base32 のどちらで書いてもよいことを示す。
 */
import { createHash } from "node:crypto";

/**
 * 与えた bytes に対する `sha256:<hex>`。WACZ `datapackage.json` が
 * 埋め込む Frictionless Data Package descriptor が指定するフォーマット。
 */
export const sha256Hex = (bytes: Buffer): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/**
 * 与えた bytes に対する `sha256:<base32>` (RFC 4648 base32、padding なし、
 * uppercase)。base32 で書かれた WARC-Payload-Digest (BrowserHive の v33.0.0 まで
 * など) と比べるため、`warc/payload-digest` rule が使う。hex バージョンの近くに置いて
 * 両者の encoding が同期するようにしておく。
 */
export const sha256Base32 = (bytes: Buffer): string => {
  const digest = createHash("sha256").update(bytes).digest();
  return `sha256:${toBase32(digest)}`;
};

/**
 * RFC 4648 base32 encoder (padding なし)。依存関係を取らずに inline
 * してある: 純粋なロジックで 30 行ほどなので、推移的依存を増やす
 * 価値はない。
 */
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const toBase32 = (bytes: Buffer): string => {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      // BASE32_ALPHABET はちょうど 32 文字。5-bit 値は 0..31 にしか
      // index しないので lookup は total — `!` は安全。
      const ch = BASE32_ALPHABET[(value >> bits) & 0x1f];
      if (ch !== undefined) output += ch;
    }
  }
  if (bits > 0) {
    const ch = BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
    if (ch !== undefined) output += ch;
  }
  return output;
};

/**
 * labelled-digest の label（小文字）から、Node の `crypto` の hash の名。注釈つき WARC 1.1 の
 * recommendation #80 の表のうち、Node で計算できる物。表の XXH3・XXH128・BLAKE3 は Node に無いので
 * 載せない（{@link checkLabelledDigest} は照らさずに `unverified` を返す）。
 */
const DIGEST_ALGORITHMS: Readonly<Record<string, string>> = {
  md5: "md5",
  sha1: "sha1",
  sha224: "sha224",
  sha256: "sha256",
  sha384: "sha384",
  sha512: "sha512",
  "sha512-224": "sha512-224",
  "sha512-256": "sha512-256",
  "sha3-224": "sha3-224",
  "sha3-256": "sha3-256",
  "sha3-384": "sha3-384",
  "sha3-512": "sha3-512",
  blake2s: "blake2s256",
  blake2b: "blake2b512",
};

/** recommendation #80 の互換の label（書く側は使わない・読む側は読み替える）と、その勧める label。 */
export const DIGEST_COMPAT_LABELS: Readonly<Record<string, string>> = {
  "sha-1": "sha1",
  "sha-224": "sha224",
  "sha-256": "sha256",
  "sha-384": "sha384",
  "sha-512": "sha512",
};

/** label を小文字にし、互換の綴りを勧める綴りに読み替える（#80 の読む側の勧め）。 */
export const normalizeDigestLabel = (label: string): string => {
  const lowered = label.toLowerCase();
  return DIGEST_COMPAT_LABELS[lowered] ?? lowered;
};

/** 計算できる algorithm の digest の長さ（バイト）。計算できない label は `undefined`。 */
export const digestByteLength = (label: string): number | undefined => {
  const algorithm = DIGEST_ALGORITHMS[normalizeDigestLabel(label)];
  return algorithm === undefined ? undefined : createHash(algorithm).digest().length;
};

/**
 * 照らせない labelled-digest なら、書かれた label（`algorithm:value` の形でなければ値の全体）。
 * 照らせるなら `undefined`。
 */
export const unverifiedAlgorithm = (declared: string): string | undefined => {
  const colon = declared.indexOf(":");
  if (colon <= 0) return declared;
  const written = declared.slice(0, colon);
  return DIGEST_ALGORITHMS[normalizeDigestLabel(written)] === undefined ? written : undefined;
};

export type DigestVerdict =
  | { kind: "same" }
  /** `computed` は宣言と同じ書き方（label は読み替えた物、値は Base16 か Base32）。 */
  | { kind: "different"; computed: string }
  /** 計算できない algorithm か、`algorithm:value` の形でない値。`algorithm` は書かれた label。 */
  | { kind: "unverified"; algorithm: string };

/**
 * 宣言された labelled-digest（`sha1:...` など）が、bytes の digest と同じか。
 *
 * 値は Base16 と Base32 のどちらでも読む（#80: 読む側は大小を問わず、比べる前に符号を揃える）。
 * algorithm の digest の長さの 2 倍の 16 進なら Base16、ほかは Base32（末尾の `=` を外して大文字に
 * して比べる）。MD5 は Base16 と padding つきの Base32 がどちらも 32 字だが、Base32 は `=` で
 * 終わるので 16 進の形にならない（#80 の見分け方と同じ）。
 */
export const checkLabelledDigest = (declared: string, bytes: Buffer): DigestVerdict => {
  const unverified = unverifiedAlgorithm(declared);
  if (unverified !== undefined) return { kind: "unverified", algorithm: unverified };
  const colon = declared.indexOf(":");
  const label = normalizeDigestLabel(declared.slice(0, colon));
  const algorithm = DIGEST_ALGORITHMS[label] ?? label;
  const value = declared.slice(colon + 1);
  const digest = createHash(algorithm).update(bytes).digest();
  if (/^[0-9a-f]+$/i.test(value) && value.length === digest.length * 2) {
    const hex = digest.toString("hex");
    return value.toLowerCase() === hex ? { kind: "same" } : { kind: "different", computed: `${label}:${hex}` };
  }
  const base32 = toBase32(digest);
  return value.replace(/=+$/, "").toUpperCase() === base32
    ? { kind: "same" }
    : { kind: "different", computed: `${label}:${base32}` };
};
