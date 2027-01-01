// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { planThumbnails, shouldMergeLoad, THUMB_PRIORITY_COUNT } from "../thumb-batch";

describe("planThumbnails", () => {
  it("已有缩略图不重发, 重开同文件夹零任务", () => {
    const paths = ["a", "b", "c"];
    const plan = planThumbnails(paths, { a: "u1", b: "u2", c: "u3" });
    expect(plan.priority).toEqual([]);
    expect(plan.rest).toEqual([]);
    expect(plan.skipped).toBe(3);
  });
  it("958 张: 前 96 可视优先, 其余后台", () => {
    const paths = Array.from({ length: 958 }, (_, i) => `p${i}`);
    const plan = planThumbnails(paths, {});
    expect(plan.priority).toHaveLength(THUMB_PRIORITY_COUNT);
    expect(plan.rest).toHaveLength(958 - THUMB_PRIORITY_COUNT);
    expect(plan.priority[0]).toBe("p0");
  });
  it("失败标记 __err__ 不算缓存, 重开要重试", () => {
    const plan = planThumbnails(["a", "b"], { a: "__err__", b: "u" });
    expect(plan.priority).toEqual(["a"]);
    expect(plan.skipped).toBe(1);
  });
  it("force 时全量重发", () => {
    const plan = planThumbnails(["a"], { a: "u" }, true);
    expect(plan.priority).toEqual(["a"]);
    expect(plan.skipped).toBe(0);
  });
});

describe("shouldMergeLoad", () => {
  it("同目录在途合并, 强制刷新/不同目录不合并", () => {
    expect(shouldMergeLoad("/x", "/x", false)).toBe(true);
    expect(shouldMergeLoad("/x", "/x", true)).toBe(false);
    expect(shouldMergeLoad("/x", "/y", false)).toBe(false);
    expect(shouldMergeLoad(null, "/x", false)).toBe(false);
  });
});
