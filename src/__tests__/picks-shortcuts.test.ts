// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { matchesPicks, pickPaths } from "../picks";
import { SHORTCUT_GROUPS, isShortcutSheetKey } from "../shortcuts";
import { formatDuration } from "../lib/format";

describe("精选导出筛选", () => {
  it("星级下限", () => {
    expect(matchesPicks(3, { minStars: 3 })).toBe(true);
    expect(matchesPicks(5, { minStars: 3 })).toBe(true);
    expect(matchesPicks(2, { minStars: 3 })).toBe(false);
    expect(matchesPicks(0, { minStars: 1 })).toBe(false);
  });

  it("minStars=0(没设条件)时不匹配任何照片(不能把全部导出去)", () => {
    expect(matchesPicks(5, { minStars: 0 })).toBe(false);
    expect(matchesPicks(0, { minStars: 0 })).toBe(false);
  });

  it("pickPaths 保持顺序、未评分按 0 星", () => {
    const photos = [{ path: "a" }, { path: "b" }, { path: "c" }];
    expect(pickPaths(photos, { a: 5, c: 3 }, { minStars: 3 })).toEqual(["a", "c"]);
    expect(pickPaths(photos, { a: 5, c: 3 }, { minStars: 0 })).toEqual([]);
  });
});

describe("快捷键速查", () => {
  const base = { ctrlKey: false, metaKey: false, altKey: false, inField: false };

  it("? 和 F1 触发", () => {
    expect(isShortcutSheetKey({ ...base, key: "?" })).toBe(true);
    expect(isShortcutSheetKey({ ...base, key: "F1" })).toBe(true);
  });

  it("带修饰键不抢", () => {
    expect(isShortcutSheetKey({ ...base, key: "?", ctrlKey: true })).toBe(false);
    expect(isShortcutSheetKey({ ...base, key: "F1", altKey: true })).toBe(false);
  });

  it("输入框里 ? 不触发, F1 仍可查", () => {
    expect(isShortcutSheetKey({ ...base, key: "?", inField: true })).toBe(false);
    expect(isShortcutSheetKey({ ...base, key: "F1", inField: true })).toBe(true);
  });

  it("速查数据分组齐全且无重复行", () => {
    expect(SHORTCUT_GROUPS.length).toBeGreaterThanOrEqual(4);
    const rows = SHORTCUT_GROUPS.flatMap((g) => g.items.map((i) => `${g.titleKey}|${i.kbd}|${i.labelKey}`));
    expect(new Set(rows).size).toBe(rows.length);
    for (const g of SHORTCUT_GROUPS) expect(g.items.length).toBeGreaterThan(0);
  });
});

describe("formatDuration", () => {
  it("毫秒/秒/分钟三档", () => {
    expect(formatDuration(850)).toBe("850ms");
    expect(formatDuration(12300)).toBe("12.3s");
    expect(formatDuration(125000)).toBe("2m 05s");
  });
});
