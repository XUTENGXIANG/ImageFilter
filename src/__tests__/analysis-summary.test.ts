// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { mergeDuplicateResults, summarizeAnalysis } from "../analysis-summary";
import type { AnalysisResult } from "../types";

/**
 * 回归(用户实机 2026-12-27): 4 张照片 AI 分析后端全部成功
 * (ok=4, 重复检测 groups=0), 但界面"不输出" —— 卡片徽标只在有问题时出现,
 * 全正常时没有任何反馈, 看起来像分析没跑。汇总必须能明确说出"全部正常"。
 *
 * 这里用后端真实 JSON 形状构造结果: 无重复组时 duplicateGroup 字段缺席
 * (skip_serializing_if), 旧后端则是 null, 两种都不能算进重复。
 */
function fromBackendJson(json: string): AnalysisResult {
  return JSON.parse(json) as AnalysisResult;
}

const cleanAbsent = (path: string) =>
  fromBackendJson(
    `{"path":"${path}","blurScore":320.5,"isBlurry":false,"isOverexposed":false,"isUnderexposed":false,"isBestInGroup":false}`,
  );
const cleanNull = (path: string) =>
  fromBackendJson(
    `{"path":"${path}","blurScore":320.5,"isBlurry":false,"isOverexposed":false,"isUnderexposed":false,"duplicateGroup":null,"isBestInGroup":false}`,
  );

describe("summarizeAnalysis", () => {
  it("4 张全正常(字段缺席 + null 混合): 汇总为全部正常, 不误报重复", () => {
    const paths = ["a.jpg", "b.jpg", "c.jpg", "d.jpg"];
    const results = {
      "a.jpg": cleanAbsent("a.jpg"),
      "b.jpg": cleanNull("b.jpg"),
      "c.jpg": cleanAbsent("c.jpg"),
      "d.jpg": cleanNull("d.jpg"),
    };
    expect(summarizeAnalysis(results, paths)).toEqual({
      requested: 4,
      received: 4,
      blurry: 0,
      overexposed: 0,
      underexposed: 0,
      duplicate: 0,
      best: 0,
      clean: 4,
    });
  });

  it("组号 0 是合法组: 重复/最佳正确计数, 最佳不算 clean", () => {
    const results = {
      "a.jpg": fromBackendJson(
        `{"path":"a.jpg","blurScore":400,"isBlurry":false,"isOverexposed":false,"isUnderexposed":false,"duplicateGroup":0,"isBestInGroup":true}`,
      ),
      "b.jpg": fromBackendJson(
        `{"path":"b.jpg","blurScore":100,"isBlurry":true,"isOverexposed":true,"isUnderexposed":false,"duplicateGroup":0,"isBestInGroup":false}`,
      ),
      "c.jpg": cleanAbsent("c.jpg"),
    };
    const s = summarizeAnalysis(results, ["a.jpg", "b.jpg", "c.jpg"]);
    expect(s).toMatchObject({ received: 3, blurry: 1, overexposed: 1, duplicate: 1, best: 1, clean: 1 });
  });

  it("只统计本次 paths, 结果缺失时 received 小于 requested", () => {
    const results = { "a.jpg": cleanAbsent("a.jpg"), "old.jpg": cleanAbsent("old.jpg") };
    const s = summarizeAnalysis(results, ["a.jpg", "missing.jpg"]);
    expect(s.requested).toBe(2);
    expect(s.received).toBe(1);
    expect(s.clean).toBe(1);
  });
});

describe("mergeDuplicateResults", () => {
  it("不在组内的占位结果不抹掉第一步的模糊标记", () => {
    const step1 = {
      "a.jpg": fromBackendJson(
        `{"path":"a.jpg","blurScore":10,"isBlurry":true,"isOverexposed":false,"isUnderexposed":false,"isBestInGroup":false}`,
      ),
    };
    const dups = [cleanAbsent("a.jpg"), cleanNull("a.jpg")];
    const merged = mergeDuplicateResults(step1, dups);
    expect(merged["a.jpg"].isBlurry).toBe(true);
  });

  it("组内结果合并进来, 且不改动原对象", () => {
    const step1 = { "a.jpg": cleanAbsent("a.jpg") };
    const dups = [
      fromBackendJson(
        `{"path":"a.jpg","blurScore":320.5,"isBlurry":false,"isOverexposed":false,"isUnderexposed":false,"duplicateGroup":0,"isBestInGroup":false}`,
      ),
    ];
    const merged = mergeDuplicateResults(step1, dups);
    expect(merged["a.jpg"].duplicateGroup).toBe(0);
    expect(step1["a.jpg"].duplicateGroup).toBeUndefined();
  });
});
