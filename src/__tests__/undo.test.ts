// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  EMPTY_HISTORY,
  UNDO_LIMIT,
  applyLabelPatch,
  applyRatingPatch,
  applySelectionPatch,
  patchPath,
  popRedo,
  popUndo,
  pushPatch,
  type History,
  type Patch,
} from "../undo";

const rating = (path: string, prev: number, next: number): Patch => ({
  kind: "rating",
  path,
  prev,
  next,
});

describe("pushPatch", () => {
  it("入栈并清空 redo(新操作后不能再重做旧的)", () => {
    const h: History = { undo: [], redo: [rating("a", 0, 1)] };
    const next = pushPatch(h, rating("b", 0, 3));
    expect(next.undo).toHaveLength(1);
    expect(next.redo).toEqual([]);
  });

  it("栈顶完全相同的补丁去重(StrictMode 双调用), 返回原对象", () => {
    const h = pushPatch(EMPTY_HISTORY, rating("a", 0, 3));
    expect(pushPatch(h, rating("a", 0, 3))).toBe(h);
  });

  it("真实连续操作不被吞: 同路径不同值照常入栈", () => {
    let h = pushPatch(EMPTY_HISTORY, rating("a", 0, 3));
    h = pushPatch(h, rating("a", 3, 5));
    h = pushPatch(h, rating("a", 5, 3));
    expect(h.undo).toHaveLength(3);
  });

  it("选择补丁按引用去重, 内容相同但新数组不去重", () => {
    const paths = ["a"];
    const p: Patch = { kind: "selection", paths, prev: [], next: ["a"] };
    const h = pushPatch(EMPTY_HISTORY, p);
    expect(pushPatch(h, p)).toBe(h);
    const sameContentNewRef: Patch = { kind: "selection", paths: ["a"], prev: [], next: ["a"] };
    expect(pushPatch(h, sameContentNewRef).undo).toHaveLength(2);
  });

  it("超过上限丢最旧的, 栈深恒为 UNDO_LIMIT", () => {
    let h = EMPTY_HISTORY;
    for (let i = 0; i < UNDO_LIMIT + 5; i++) h = pushPatch(h, rating(`p${i}`, 0, 1));
    expect(h.undo).toHaveLength(UNDO_LIMIT);
    expect(patchPath(h.undo[0])).toBe("p5");
  });
});

describe("popUndo / popRedo", () => {
  it("空栈返回 patch=null 且历史不变", () => {
    expect(popUndo(EMPTY_HISTORY)).toEqual({ patch: null, history: EMPTY_HISTORY });
    expect(popRedo(EMPTY_HISTORY)).toEqual({ patch: null, history: EMPTY_HISTORY });
  });

  it("撤销 -> 重做 -> 再撤销往返一致", () => {
    const h = pushPatch(pushPatch(EMPTY_HISTORY, rating("a", 0, 3)), rating("b", 0, 5));
    const u1 = popUndo(h);
    expect(u1.patch).toEqual(rating("b", 0, 5));
    const r1 = popRedo(u1.history);
    expect(r1.patch).toEqual(rating("b", 0, 5));
    expect(r1.history.undo).toHaveLength(2);
    expect(r1.history.redo).toHaveLength(0);
    const u2 = popUndo(r1.history);
    expect(u2.patch).toEqual(rating("b", 0, 5));
  });
});

describe("applyRatingPatch(撤销方向: 回到 prev)", () => {
  const p = rating("a", 3, 5) as Extract<Patch, { kind: "rating" }>;

  it("把评分改回 prev, 其他照片不动, 不改原对象", () => {
    const cur = { a: 5, b: 2 };
    const next = applyRatingPatch(cur, p);
    expect(next).toEqual({ a: 3, b: 2 });
    expect(cur.a).toBe(5);
  });

  it("目标已达成返回原引用(幂等, 不白触发重渲染)", () => {
    const cur = { a: 3 };
    expect(applyRatingPatch(cur, p)).toBe(cur);
  });

  it("键不存在且目标 0 星 = 已达成; 目标非 0 则补键", () => {
    const cur: Record<string, number> = {};
    const toZero = rating("a", 0, 4) as Extract<Patch, { kind: "rating" }>;
    expect(applyRatingPatch(cur, toZero)).toBe(cur);
    expect(applyRatingPatch(cur, p)).toEqual({ a: 3 });
  });

  it("当前值不在 prev/next 里也直接对齐 prev, 不静默放弃", () => {
    expect(applyRatingPatch({ a: 1 }, p)).toEqual({ a: 3 });
  });
});

describe("applyLabelPatch", () => {
  it("回到 prev 标签", () => {
    const p = { kind: "label", path: "a", prev: "red", next: "blue" } as Extract<
      Patch,
      { kind: "label" }
    >;
    expect(applyLabelPatch({ a: "blue" }, p)).toEqual({ a: "red" });
  });

  it("目标是无标签 = 删除键(不是留 null)", () => {
    const p = { kind: "label", path: "a", prev: null, next: "red" } as Extract<
      Patch,
      { kind: "label" }
    >;
    const next = applyLabelPatch({ a: "red", b: "green" }, p);
    expect(next).toEqual({ b: "green" });
    expect("a" in next).toBe(false);
  });

  it("键本就不存在且目标无标签 = 已达成, 返回原引用", () => {
    const cur = { b: "green" } as const;
    const p = { kind: "label", path: "a", prev: null, next: "red" } as Extract<
      Patch,
      { kind: "label" }
    >;
    expect(applyLabelPatch({ ...cur }, p)).not.toBe(cur); // 新对象入参
    const same = { b: "green" as const };
    expect(applyLabelPatch(same, p)).toBe(same);
  });
});

describe("applySelectionPatch / patchPath", () => {
  it("选择集整体回到 prev", () => {
    const p = { kind: "selection", paths: ["a"], prev: ["x", "y"], next: ["a"] } as Extract<
      Patch,
      { kind: "selection" }
    >;
    expect(applySelectionPatch(new Set(["a"]), p)).toEqual(new Set(["x", "y"]));
  });

  it("内容已一致返回原 Set(顺序不同也算一致)", () => {
    const cur = new Set(["y", "x"]);
    const p = { kind: "selection", paths: [], prev: ["x", "y"], next: [] } as Extract<
      Patch,
      { kind: "selection" }
    >;
    expect(applySelectionPatch(cur, p)).toBe(cur);
  });

  it("patchPath: 评分/标签给路径, 选择给 null", () => {
    expect(patchPath(rating("a", 0, 1))).toBe("a");
    expect(patchPath({ kind: "label", path: "b", prev: null, next: "red" })).toBe("b");
    expect(patchPath({ kind: "selection", paths: ["a"], prev: [], next: ["a"] })).toBeNull();
  });
});
