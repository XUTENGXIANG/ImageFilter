// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 快捷键速查的数据源: 只列代码里真实存在的快捷键
// (App.tsx 网格/全局、viewer.tsx 查看器、handleGridKeyDown)。
// 新增快捷键时同步加一行, 速查面板与单测都会跟上。
// kbd 为字面键名(不翻译); labelKey 指向 i18n。

export interface ShortcutItem {
  kbd: string;
  labelKey: string;
}

export interface ShortcutGroup {
  titleKey: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    titleKey: "shortcuts.groupBrowse",
    items: [
      { kbd: "←→↑↓", labelKey: "shortcuts.gridNav" },
      { kbd: "Home / End", labelKey: "shortcuts.gridHomeEnd" },
      { kbd: "Space", labelKey: "shortcuts.quickLook" },
      { kbd: "Ctrl+O / Ctrl+↓", labelKey: "shortcuts.openItem" },
      { kbd: "Enter / F2", labelKey: "shortcuts.rename" },
      { kbd: "Ctrl+1/2/3/4", labelKey: "shortcuts.viewMode" },
      { kbd: "Ctrl+Click", labelKey: "help.multi" },
      { kbd: "Shift+Click", labelKey: "help.range" },
      { kbd: "Ctrl+A", labelKey: "menu.selectAll" },
      { kbd: "Ctrl+C / Ctrl+V", labelKey: "shortcuts.copyPaste" },
      { kbd: "Ctrl+↑", labelKey: "shortcuts.parentFolder" },
      { kbd: "A-Z", labelKey: "shortcuts.typeSelect" },
    ],
  },
  {
    titleKey: "shortcuts.groupMark",
    items: [
      { kbd: "J", labelKey: "help.keep" },
      { kbd: "X", labelKey: "help.trash" },
      { kbd: "1-5", labelKey: "help.star" },
      { kbd: "Ctrl+Z", labelKey: "help.undoDesc" },
      { kbd: "Ctrl+Shift+Z", labelKey: "shortcuts.redo" },
    ],
  },
  {
    titleKey: "shortcuts.groupViewer",
    items: [
      { kbd: "←→", labelKey: "help.nav" },
      { kbd: "Z", labelKey: "help.actual" },
      { kbd: "+ / -", labelKey: "shortcuts.zoom" },
      { kbd: "0", labelKey: "help.reset" },
      { kbd: "R / Shift+R", labelKey: "help.rotate" },
      { kbd: "F", labelKey: "shortcuts.peaking" },
      { kbd: "H", labelKey: "shortcuts.clipping" },
      { kbd: "J / X / 1-5", labelKey: "help.autoAdvance" },
      { kbd: "Space", labelKey: "shortcuts.select" },
      { kbd: "Esc", labelKey: "shortcuts.closeViewer" },
    ],
  },
  {
    titleKey: "shortcuts.groupGeneral",
    items: [{ kbd: "? / F1", labelKey: "shortcuts.openSheet" }],
  },
];

/**
 * 这一击是否打开/关闭速查面板: `?`(Shift+/)或 F1。
 * 带 Ctrl/Alt/Meta 的不抢(避免与系统/浏览器组合键打架);
 * 输入框里打字时不触发(F1 除外 —— 它不产生字符, 随时可查)。
 */
export function isShortcutSheetKey(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  inField: boolean;
}): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === "F1") return true;
  if (e.inField) return false;
  return e.key === "?";
}
