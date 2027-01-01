// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { ALL_SETTING_ITEMS, SETTINGS_CATEGORIES } from "../components/settings-categories";
import zh from "../i18n/zh";
import en from "../i18n/en";

// 设置分类重构的防丢项钉子: 原设置页全部 16 项必须恰好各归一类。
// 新增设置项时先在这里登记全集, 再在 settings-categories.ts 归类,
// 最后才在 settings-dialog.tsx 渲染 —— 顺序反了就会重演"重构丢一行"。
const EXPECTED_BY_CATEGORY: Record<string, string[]> = {
  general: ["language", "theme"],
  appearance: ["transparentBg", "transparentBgOpacity", "backgroundOpacity"],
  browse: ["preload", "autoAdvance", "showCounts", "gridFit"],
  import: ["xmpMode", "lrcMode"],
  companion: ["serverPanel"],
  help: ["helpGuide"],
  about: ["version", "checkUpdate", "openLogs"],
};
const EXPECTED_ALL = Object.values(EXPECTED_BY_CATEGORY).flat();

describe("SETTINGS_CATEGORIES 设置分类", () => {
  it("恰好 7 类, 顺序与左导航一致", () => {
    expect(SETTINGS_CATEGORIES.map((c) => c.id)).toEqual([
      "general",
      "appearance",
      "browse",
      "import",
      "companion",
      "help",
      "about",
    ]);
  });

  it("每类归属与登记表逐项一致, 且无空分类", () => {
    for (const c of SETTINGS_CATEGORIES) {
      expect(c.items.length).toBeGreaterThan(0);
      expect([...c.items]).toEqual(EXPECTED_BY_CATEGORY[c.id]);
    }
  });

  it("全集 16 项无遗漏: 与登记表集合相等", () => {
    expect(ALL_SETTING_ITEMS).toHaveLength(16);
    expect([...ALL_SETTING_ITEMS].sort()).toEqual([...EXPECTED_ALL].sort());
  });

  it("无重复: 每项恰好归入一类", () => {
    expect(new Set(ALL_SETTING_ITEMS).size).toBe(ALL_SETTING_ITEMS.length);
    const counts = new Map<string, number>();
    for (const c of SETTINGS_CATEGORIES) {
      for (const item of c.items) counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    for (const item of EXPECTED_ALL) expect(counts.get(item)).toBe(1);
  });

  it("ALL_SETTING_ITEMS 就是各分类 items 的拼接(不另维护一份)", () => {
    expect(ALL_SETTING_ITEMS).toEqual(SETTINGS_CATEGORIES.flatMap((c) => [...c.items]));
  });

  it("除关于外每类在中英文都有非空副说明(settings.catDesc.<id>)", () => {
    for (const c of SETTINGS_CATEGORIES) {
      if (c.id === "about") continue;
      const zhDesc = (zh.settings.catDesc as Record<string, string>)[c.id];
      const enDesc = (en.settings.catDesc as Record<string, string>)[c.id];
      expect(typeof zhDesc).toBe("string");
      expect(zhDesc.length).toBeGreaterThan(0);
      expect(typeof enDesc).toBe("string");
      expect(enDesc.length).toBeGreaterThan(0);
    }
  });

  it("每类在中英文都有非空标题(settings.cat.<id>)", () => {
    for (const c of SETTINGS_CATEGORIES) {
      const zhLabel = (zh.settings.cat as Record<string, string>)[c.id];
      const enLabel = (en.settings.cat as Record<string, string>)[c.id];
      expect(typeof zhLabel).toBe("string");
      expect(zhLabel.length).toBeGreaterThan(0);
      expect(typeof enLabel).toBe("string");
      expect(enLabel.length).toBeGreaterThan(0);
    }
  });
});
