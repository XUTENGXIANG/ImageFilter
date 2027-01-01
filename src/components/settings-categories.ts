// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 设置分类定义(纯数据, 可单测): 每个原设置项恰好归入一个分类,
// 重构时不丢项、不重复。items 是设置项 id 清单, 与 settings-dialog
// 里实际渲染的行一一对应 —— 测试钉住全集, 新增设置项必须先归类。

export const SETTINGS_CATEGORIES = [
  { id: "general", items: ["language", "theme", "uiScale", "reduceMotion", "highContrast", "backup"] },
  { id: "appearance", items: ["transparentBg", "transparentBgOpacity", "backgroundOpacity"] },
  { id: "browse", items: ["preload", "autoAdvance", "showCounts", "gridFit", "perfTier", "cacheUsage", "cacheLimit"] },
  { id: "import", items: ["xmpMode", "lrcMode", "importTemplate", "renameStrategy", "openLrAfterImport"] },
  { id: "companion", items: ["serverPanel"] },
  { id: "help", items: ["helpGuide", "keymap"] },
  { id: "about", items: ["version", "checkUpdate", "openLogs"] },
] as const;

export type SettingsCategoryId = (typeof SETTINGS_CATEGORIES)[number]["id"];

/** 全部设置项 id(去重前), 测试用它断言无遗漏无重复 */
export const ALL_SETTING_ITEMS: string[] = SETTINGS_CATEGORIES.flatMap((c) => [...c.items]);
