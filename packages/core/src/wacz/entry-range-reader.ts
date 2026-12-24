/**
 * 外の WACZ の 1 つの entry (無圧縮で入れた中の WACZ) を、zip として範囲で読む yauzl の `Reader` (CAPTURE-33)。
 *
 * 包んだ束 (`multi-wacz-package`) の中の WACZ を、取り出さずに今の規則で見るための物。外の読み手の `member()` が
 * STORE の entry から範囲を切るので、それを yauzl に渡すだけ —— 中の WACZ を丸ごと持たない。圧縮した entry は範囲で
 * 読めないので、作る前に断る (`WaczReader.fromEntry`)。
 */
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { Reader } from "yauzl-promise";
import type { WaczReader } from "./reader.js";

export class EntryRangeReader extends Reader {
  private readonly outer: WaczReader;
  private readonly name: string;

  constructor(outer: WaczReader, name: string) {
    super();
    this.outer = outer;
    this.name = name;
  }

  override async _read(start: number, length: number): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    return this.outer.member(this.name, start, length);
  }

  override _createReadStream(start: number, length: number): Readable {
    return Readable.from(this.streamForRange(start, length));
  }

  private async *streamForRange(start: number, length: number): AsyncGenerator<Buffer> {
    // 大きな entry を 1 度に読まないよう、8 MiB ずつ切る
    const step = 8 * 1024 * 1024;
    for (let at = start; at < start + length; at += step) {
      yield await this._read(at, Math.min(step, start + length - at));
    }
  }
}
