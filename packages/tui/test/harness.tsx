/**
 * Ink の画面を試験で動かす台。
 *
 * 画面は、鍵 1 つで何段かに分けて描き直される: 鍵 → 状態の更新 → 描く →
 * `useBoxMetrics` が高さを測る (passive effect) → 測った高さでもう 1 度描く。
 * 段の間は microtask と React の Scheduler の task でつながり、いつ終わるかは
 * 時間では決まらない。
 *
 * 前は `ink-testing-library` で描いて「60 ms 待つ」で済ませていた。機械が忙しいと
 * 待ちが先に明け、測る前の画面を読んだり、次の鍵を早く書いたりして落ちた
 * (2026-11-05・11-16 の CI、2026-12-23 の手元。CAPTURE-580)。
 *
 * この台は時間を待たない。2 つで決める:
 *
 * - **React の `act`**: 中で起きた更新を、effect と、それが起こす描き直しまで
 *   流し切ってから返る。`mount` と `press` が返った時、画面はもう落ち着いている。
 *   待つのは microtask と effect でつながる更新まで。timer や本物の I/O で解ける
 *   Promise の後の更新は待たない。そういう更新が漏れたら、試験を落とす (下の見張り)。
 * - **大きさを決めた stdout**: `rows` を持たない stdout (`ink-testing-library` の物)
 *   だと、Ink は端末の大きさを知ろうとして、大きさを読むたびに `tput` を 2 回、
 *   同期で起こす (`terminal-size`)。描きが遅くなるうえ、試験を流した端末の大きさで
 *   画面が変わる。本物の CLI は TTY でしか動かないので、この道は試験だけが通っていた。
 */
import { EventEmitter } from "node:events";
import { format } from "node:util";
import { render } from "ink";
import { act, type ReactElement } from "react";
import { afterEach, expect, onTestFinished } from "vitest";

// React に「更新は act で包む」と伝える印。無いと act が警告を出す。
// 有ると、act の外で起きた更新を React が console.error で知らせる。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 見張り: act の外の更新は、画面をいつ読むかで結果が変わる印 (= たまに落ちる試験の元)。
// 知らせは log に流れるだけで気づきにくいので、出たらその試験を落とす。
const outsideAct: string[] = [];
const consoleError = console.error;
console.error = (...args: unknown[]): void => {
  const message = format(...args);
  if (message.includes("not wrapped in act")) outsideAct.push(message);
  consoleError(...args);
};
afterEach(() => {
  expect(outsideAct.splice(0), "act の外で起きた更新").toEqual([]);
});

/**
 * 単独の ESC が鍵として渡るまでの、Ink の待ち (ink の `App.js` の
 * `pendingInputFlushDelayMilliseconds`)。ESC は矢印などの列の頭でもあるので、
 * Ink は続きの byte が来ないかをこの長さだけ待つ。公開されていない値の写しなので、
 * Ink を上げたら照らす (`press` の待ちより長くなると、ESC の試験が毎回落ちる)。
 */
const INK_ESCAPE_FLUSH_MS = 20;

const ESCAPE = "\u001B";

/** 固定の大きさを答える stdout。最後に書かれた frame だけを覚える。 */
class FakeOut extends EventEmitter {
  readonly columns: number;
  readonly rows: number;
  last = "";
  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }
  write = (frame: string): void => {
    this.last = frame;
  };
}

/** Ink が stdin に対して呼ぶが、試験では何もしなくてよいメソッド群の共有 no-op。 */
const noop = (): void => {
  /* unused stdin stub */
};

class FakeIn extends EventEmitter {
  isTTY = true;
  data: string | null = null;
  setEncoding = noop;
  setRawMode = noop;
  resume = noop;
  pause = noop;
  ref = noop;
  unref = noop;
  read = (): string | null => {
    const d = this.data;
    this.data = null;
    return d;
  };
  write = (d: string): void => {
    this.data = d;
    this.emit("readable");
    this.emit("data", d);
  };
}

export interface Screen {
  /** いま画面に出ている frame。 */
  lastFrame: () => string;
  /** 鍵を 1 つ送り、それが起こした描き直しがみな済んでから返る。 */
  press: (key: string) => Promise<void>;
}

/**
 * `el` を固定の大きさの端末に描く。返った時、最初の実測の描き直しまで済んでいる。
 * 試験が終わると unmount する (前の試験の画面を残さない)。
 *
 * 既定の 100 × 24 は、`ink-testing-library` が CI で見せていた大きさ
 * (columns は 100 に固定・rows は TTY が無い時の既定の 24)。
 */
export const mount = async (
  el: ReactElement,
  { columns = 100, rows = 24 }: { columns?: number; rows?: number } = {},
): Promise<Screen> => {
  const stdout = new FakeOut(columns, rows);
  const stdin = new FakeIn();
  // async の act: useBoxMetrics は layout の知らせを microtask で受けるので、
  // 同期の act では、その更新が act の外にこぼれる。
  const instance = await act(async () =>
    Promise.resolve(
      render(el, {
        stdout: stdout as never,
        stderr: new FakeOut(columns, rows) as never,
        stdin: stdin as never,
        debug: true,
        exitOnCtrlC: false,
        patchConsole: false,
      }),
    ),
  );
  onTestFinished(async () => {
    await act(async () => {
      instance.unmount();
      await Promise.resolve();
    });
  });
  return {
    lastFrame: (): string => stdout.last,
    press: (key: string): Promise<void> =>
      act(async () => {
        stdin.write(key);
        if (key === ESCAPE) {
          // 単独の ESC だけは、Ink の中の timer が明けてから鍵になる。その timer より
          // 後に仕掛けた、より長い timer を待つ。Node は timer を期限の順に呼ぶので、
          // 機械が忙しくて両方が遅れても、Ink の timer が必ず先に明ける
          // (長さで間に合わせる待ちではない)。
          await new Promise((resolve) => setTimeout(resolve, INK_ESCAPE_FLUSH_MS + 10));
        } else {
          await Promise.resolve();
        }
      }),
  };
};
